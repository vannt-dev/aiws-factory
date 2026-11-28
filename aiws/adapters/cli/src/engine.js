import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import YAML from 'yaml';
import { AiwsError, log, warn, nowIso, writeText, writeYaml, readTextIfExists, runShell, osCommand, fill } from './util.js';
import * as G from './git.js';
import * as DS from './diffscope.js';
import * as Lock from './lock.js';
import { loadState, saveState, setPhase, addHistory, nextRunId, addFeedback, assertNotAbandoned, knowledgeBranch } from './state.js';
import { writeScope, orchestratorPaths, matcher } from './scope.js';
import { buildPrompt } from './prompt.js';
import { validateOutputs, loadPlan } from './validate.js';
import { designApprovalStatus, listApprovals } from './gate.js';
import { pushForGate } from './approvalsync.js';
import { loadRolesFromDisk } from './roles.js';
import { buildTrace, traceMarkdown } from './trace.js';
import { adapterName, getAdapter, preflightAdapters } from './adapters/index.js';
import { detectStacks, reportText } from './stacks.js';
import { runStats } from './stats.js';
import { checkApiContract, runContractCommand } from './apicontract.js';

// Phases that are only legal while the design approval is valid (hash unchanged).
const AFTER_APPROVAL = new Set(['planning', 'implementation', 'design_change_requested', 'review', 'pr_approval']);

// ---------------------------------------------------------------- transitions

export function gateMessage(def, req) {
  switch (def.gate) {
    case 'design':
      return `design ready for review: ${(def.artifacts ?? []).join(', ')}. Then run \`aiws approve ${req} design\` or \`aiws reject ${req} design -m "..."\``;
    case 'pr':
      return `open a PR for the branch; after it is merged run \`aiws approve ${req} pr\` (or \`aiws reject ${req} pr -m "..."\`)`;
    case 'question':
      return `developer asked questions in questions.md. Run \`aiws answer ${req} -m "..."\` or \`aiws redesign ${req} -m "..."\``;
    default:
      return `waiting for a human at ${def.id}`;
  }
}

/** Moves the REQ into phase `id`, setting the status that phase starts with. */
export function enterPhase(ws, st, id) {
  st.step_index = 0;
  if (id === 'done') {
    // the knowledge update was committed on its own branch, which the next requirement needs on the base
    const kBranch = knowledgeBranch(st);
    const reason = G.branchExists(ws.root, kBranch)
      ? `knowledge updated on ${kBranch}: push it and merge it into ${st.base_branch ?? ws.baseBranch()} ` +
        '(a pull request), so the next requirement starts from it'
      : undefined;
    setPhase(st, 'done', 'done', reason);
    return;
  }
  const def = ws.phaseDef(id);
  // a new round of a gate starts each time the requirement arrives at it (not when a run finds it still there):
  // the votes of a gate that needs several people count within one round only
  if (def.type === 'human_gate' && def.gate && st.phase !== id) {
    st.gate_round = { ...(st.gate_round ?? {}), [def.gate]: (st.gate_round?.[def.gate] ?? 0) + 1 };
  }
  if (def.type === 'human_gate') setPhase(st, id, 'waiting_human', gateMessage(def, st.req_id));
  else setPhase(st, id, 'running');
}

function commitWork(ws, st, subject, extraPaths = [], trailers = {}) {
  saveState(ws, st);
  const lines = [subject, '', `REQ-ID: ${st.req_id}`];
  for (const [k, v] of Object.entries(trailers)) if (v) lines.push(`${k}: ${v}`);
  return G.commit(ws.root, lines.join('\n') + '\n', [ws.workRel(st.req_id), ...extraPaths]);
}

// ---------------------------------------------------------------- agent execution

function cleanEnv(extra) {
  const env = { ...process.env, ...extra };
  // a nested `claude -p` must not believe it runs inside the caller's session
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  for (const k of Object.keys(env)) if (env[k] === undefined || env[k] === null) delete env[k];
  return env;
}

/**
 * One AI run: build prompt -> snapshot -> adapter -> diff-scope (revert violations) -> evidence.
 * `counter` is the object holding run_seq (the REQ state, or the discovery pseudo-state).
 */
export function executeAgent(ws, counter, { req, phase, agentId, contract, task = null, attempt = 1, failure = null, extra = null }) {
  const agent = ws.agent(agentId);
  const runId = nextRunId(counter);
  const prompt = buildPrompt(ws, counter, { phase, agentId, contract, task, failure, extra });
  const evidenceDir = path.join(ws.workDir(req), 'evidence', 'runs');
  writeText(path.join(evidenceDir, `${runId}.prompt.md`), prompt);

  const snap = DS.snapshot(ws.root);
  const env = cleanEnv({
    AIWS_REQ: req,
    AIWS_PHASE: phase,
    AIWS_TASK: task?.id,
    AIWS_ATTEMPT: String(attempt),
    AIWS_RUN: runId,
    AIWS_ROOT: ws.root,
    // a read-only contract (`aiws drift`): the guard hook denies every write of the run
    AIWS_READ_ONLY: contract.read_only ? '1' : undefined,
  });
  const name = adapterName(ws, phase);
  const startedAt = nowIso();
  const res = getAdapter(name).runAgent(ws, { prompt, env, contract, agent, task, attempt });

  const allowed = contract.read_only ? [] : writeScope(ws.policies, phase, { req, task });
  const scope = DS.enforce(ws.root, snap, {
    allowed,
    protectedPaths: ws.policies.protected_paths,
    ignore: orchestratorPaths(req),
  });

  const evidence = {
    run_id: runId,
    req,
    phase,
    agent: agentId,
    task: task?.id ?? null,
    attempt,
    adapter: name,
    command: res.command ?? null,
    allowed_tools: res.allowedTools ?? null,
    prompt_file: `${runId}.prompt.md`,
    prompt_sha256: crypto.createHash('sha256').update(prompt).digest('hex'),
    started_at: startedAt,
    duration_ms: res.durationMs ?? null,
    exit_code: res.exitCode,
    report: res.report ?? null,
    stderr_tail: (res.stderr ?? '').slice(-2000) || null,
    files_changed: scope.changed,
    scope_violations_reverted: scope.violations,
  };
  const errors = [];
  if (!res.ok) {
    errors.push({
      kind: 'invalid',
      message: `agent run failed (exit ${res.exitCode}): ${tail(res.report?.result || res.stderr || '', 800)}`,
    });
  }
  if (scope.violations.length) {
    errors.push({
      kind: 'invalid',
      message: `wrote outside the allowed scope; these changes were reverted: ${scope.violations.join(', ')}. Allowed: ${allowed.join(', ') || '(nothing: a read-only run)'}`,
    });
  }
  return { runId, res, scope, evidence, errors, usageLimit: res.usageLimit ? String(res.usageLimit) : null };
}

export function writeEvidence(ws, req, evidence) {
  writeText(path.join(ws.workDir(req), 'evidence', 'runs', `${evidence.run_id}.json`), JSON.stringify(evidence, null, 2) + '\n');
}

function tail(s, n) {
  s = String(s ?? '').trim();
  return s.length > n ? '...' + s.slice(-n) : s;
}

function formatErrors(errors) {
  return errors.map((e) => `- ${e.message}`).join('\n');
}

/**
 * Cost budget of a requirement. The limit is `st.budget_usd` (set by a human with `aiws resume --budget`)
 * or policies `limits.max_cost_usd_per_req`; no limit when neither is a positive number.
 * Runs that report no cost (scripted adapter) never count.
 */
export function budgetStatus(ws, st) {
  const configured = Number(ws.policies.limits?.max_cost_usd_per_req);
  const own = Number(st.budget_usd);
  const limit = own > 0 ? own : configured > 0 ? configured : null;
  const spent = runStats(ws, st.req_id).cost_usd;
  return {
    limit,
    spent: spent ?? 0,
    configured: configured > 0 ? configured : null,
    exceeded: limit !== null && spent !== null && spent >= limit,
  };
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

const INTERRUPTED_NOTE =
  '- The previous attempt was interrupted before it finished (no error). The files of this task may contain ' +
  'partial work: read them first, then complete or correct them.';

const STEP_INTERRUPTED_NOTE =
  '- The previous attempt was interrupted before it finished (no error). The output files of this step may contain ' +
  'partial work: read them first, then complete or correct them.';

/**
 * The AI refused the run because the usage limit of the account is reached. That says nothing about the work,
 * so it is not a failed attempt: nothing is counted and nothing is blocked. The run stops here and the next
 * `aiws run` starts the same step again; no human gate command is needed.
 */
function pauseOnUsageLimit(ws, st, r, entry) {
  const req = st.req_id;
  r.evidence.outcome = 'usage_limit';
  writeEvidence(ws, req, r.evidence);
  addHistory(st, { ...entry, result: 'usage_limit', run: r.runId });
  st.paused = 'usage_limit';
  st.reason = `paused by the AI usage limit (${r.usageLimit}). No attempt was counted; run \`aiws run ${req}\` again once the limit resets`;
  saveState(ws, st);
  log('  paused by the AI usage limit (not counted as an attempt)');
}

// ---------------------------------------------------------------- run loop

/**
 * A block for missing prerequisites (the knowledge `aiws discover` builds) is not a decision: once the files
 * exist, the run goes on by itself, with a line in the history. Every other block stays for a person.
 */
function liftPrerequisitesBlock(ws, st) {
  const mechanical = st.blocked_by === 'prerequisites' || /^missing prerequisites /.test(st.reason ?? '');
  if (st.status !== 'blocked' || !mechanical) return st;
  const missing = (ws.workflow.prerequisites ?? []).filter((p) => !fs.existsSync(ws.abs(p)));
  if (missing.length) return st;
  delete st.blocked_by;
  addHistory(st, { phase: st.phase, result: 'unblocked', reason: 'prerequisites present' });
  setPhase(st, st.phase, 'running');
  commitWork(ws, st, `chore(${st.req_id}): prerequisites present, unblocked`);
  log(`[${st.req_id}] prerequisites are present now: ${st.req_id} continues at ${st.phase}.`);
  return st;
}

/** Runs a REQ until the next human gate, a block, or done. Returns the final state. */
export function runReq(ws, req, { once = false, maxSteps = 500 } = {}) {
  let st = loadState(ws, req);
  assertNotAbandoned(st);
  assertOnBranch(ws, st);
  assertCleanEnough(ws, st);
  if (st.status === 'running') {
    preflightAdapters(
      ws,
      ws.workflow.phases.map((p) => p.id)
    );
  }
  Lock.takeStop(ws.root, req); // a stop request left over from an earlier run does not apply to this one
  st = liftPrerequisitesBlock(ws, st);
  if (st.paused) {
    // the pause of an earlier run ends with this one
    delete st.paused;
    delete st.reason;
    saveState(ws, st);
  }

  // the board shows the requirement as running from here on, before the first AI run has left any evidence
  const marked = st.status === 'running' && Lock.markRunning(ws.root, req);
  try {
    runSteps(ws, req, { once, maxSteps });
  } finally {
    if (marked) Lock.clearRunning(ws.root, req);
  }
  st = loadState(ws, req);
  const gate = st.status === 'waiting_human' ? ws.phaseDef(st.phase) : null;
  if (gate?.gate === 'pr' && gate.via === 'git_host' && ws.runtime.pull_request && !st.pr_url) {
    openDraftPr(ws, st);
  }
  // with roles on, whoever takes the decision (an approval, an answer, a resume) works from another machine:
  // every stop that waits for a person goes to the remote
  if ((st.status === 'waiting_human' || st.status === 'blocked') && loadRolesFromDisk(ws)) pushForGate(ws, st.branch);
  const knowledgePrOpen = st.history?.some((h) => h.result === 'knowledge_pr');
  if (st.status === 'done' && ws.runtime.pull_request && !knowledgePrOpen) openKnowledgePr(ws, st);
  return loadState(ws, req);
}

/** The steps of one `aiws run`, until a human gate, a block, a pause, a stop request or done. */
function runSteps(ws, req, { once, maxSteps }) {
  let st;
  for (let i = 0; i < maxSteps; i++) {
    st = loadState(ws, req);
    if (st.status !== 'running') break;
    if (Lock.takeStop(ws.root, req)) {
      log(`[${req}] stop requested: stopped before the next step. Continue with \`aiws run ${req}\`.`);
      break;
    }
    const budget = budgetStatus(ws, st);
    if (budget.exceeded && ws.phaseDef(st.phase).type !== 'human_gate') {
      st.blocked_by = 'budget';
      addHistory(st, { phase: st.phase, result: 'budget_exceeded', spent_usd: round2(budget.spent), budget_usd: budget.limit });
      setPhase(
        st,
        st.phase,
        'blocked',
        `budget exceeded: AI runs cost ${budget.spent.toFixed(2)} USD of ${budget.limit.toFixed(2)} USD (list-price equivalent). ` +
          `A human continues with \`aiws resume ${req}\` (one more budget) or \`aiws resume ${req} --budget <USD>\``
      );
      commitWork(ws, st, `chore(${req}): blocked by budget`);
      log(`[${req}] ${st.reason}`);
      break;
    }

    if (AFTER_APPROVAL.has(st.phase)) {
      const gateDef = ws.workflow.phases.find((p) => p.gate === 'design');
      const ap = designApprovalStatus(ws, req, gateDef?.artifacts, { st, cfg: loadRolesFromDisk(ws) });
      if (!ap.valid) {
        addHistory(st, { phase: st.phase, result: 'approval_invalidated', reason: ap.reason });
        enterPhase(ws, st, gateDef.id);
        st.reason = `approval no longer valid (${ap.reason}); re-approve the design`;
        commitWork(ws, st, `chore(${req}): design approval invalidated`);
        break;
      }
    }

    const def = ws.phaseDef(st.phase);
    if (def.type === 'human_gate') {
      enterPhase(ws, st, def.id);
      commitWork(ws, st, `chore(${req}): waiting at ${def.id}`);
      break;
    }
    if (def.type === 'loop') stepLoop(ws, st, def);
    else stepAgentPhase(ws, st, def);
    if (st.paused || once) break; // paused: the status stays running, so without this the same step would spin
  }
}

/**
 * `runtime.yaml -> pull_request`: at the PR gate, pushes the branch and runs the configured command, which
 * opens a draft pull request ({branch}, {base}, {title}, {body_file} are filled in). The last URL it prints is
 * kept in the state. Nothing here is required: a failure is reported and the gate stays as it was, waiting for
 * the human to open the pull request.
 */
function openDraftPr(ws, st) {
  const req = st.req_id;
  const cfg = ws.runtime.pull_request;
  const command = osCommand(cfg.command);
  if (!command) return;
  const remote = cfg.remote ?? 'origin';
  const base = st.base_branch ?? ws.baseBranch();
  const bodyRel = ws.workRel(req, 'pr-body.md');
  writeText(ws.abs(bodyRel), prBody(st));
  commitWork(ws, st, `chore(${req}): pull request description`);

  const failed = (what) => {
    warn(`draft pull request not opened: ${what}. Open it yourself; the gate is unchanged.`);
    addHistory(st, { phase: st.phase, result: 'draft_pr_failed', reason: what.slice(0, 300) });
    commitWork(ws, st, `chore(${req}): draft pull request not opened`);
  };
  const title = prTitle(st);
  // the submodules first: the workspace pull request points at their commits, which must be on their hosts
  for (const [sub, s] of Object.entries(st.submodules ?? {})) {
    const abs = path.join(ws.root, sub);
    if (s.pr_url || G.head(abs) === s.base_commit) continue; // already open, or nothing to merge there
    const subPush = G.git(abs, ['push', '-u', remote, s.branch], { allowFail: true });
    const repaired = G.repairBareSubmodule(abs)
      ? '\n(a hook of the submodule set core.bare = true in its repository - for example tests that run git with the ' +
        'GIT_DIR git gives hooks; aiws set it back to false)'
      : '';
    if (subPush.status !== 0) {
      return failed(`git push ${remote} ${s.branch} in submodule ${sub} failed:\n${commandOutput(subPush)}${repaired}`);
    }
    if (repaired) warn(repaired.trim());
    const subBodyRel = ws.workRel(req, `pr-body-${sub.replaceAll('/', '-')}.md`);
    writeText(ws.abs(subBodyRel), subPrBody(ws, st, sub, s));
    const bodyFromSub = path.relative(abs, ws.abs(subBodyRel)).replaceAll('\\', '/');
    const subLine = fill(command, { branch: s.branch, base: s.base_branch, title, body_file: bodyFromSub, req });
    const subRes = runShell(subLine, { cwd: abs, env: cleanEnv({}), timeout: 2 * 60 * 1000 });
    if (subRes.status !== 0)
      return failed(`the command exited ${subRes.status} in submodule ${sub}: ${(subRes.stderr || subRes.stdout).trim()}`);
    s.pr_url = (subRes.stdout.match(/https?:\/\/\S+/g) ?? []).at(-1) ?? null;
    addHistory(st, { phase: st.phase, result: 'draft_pr', submodule: sub, url: s.pr_url });
    saveState(ws, st);
    log(`  draft pull request opened in submodule ${sub}${s.pr_url ? `: ${s.pr_url}` : ''}`);
  }
  const push = G.git(ws.root, ['push', '-u', remote, st.branch], { allowFail: true });
  if (push.status !== 0) return failed(`git push ${remote} ${st.branch} failed:\n${commandOutput(push)}`);
  const line = fill(command, { branch: st.branch, base, title, body_file: bodyRel, req });
  const res = runShell(line, { cwd: ws.root, env: cleanEnv({}), timeout: 2 * 60 * 1000 });
  if (res.status !== 0) return failed(`the command exited ${res.status}: ${(res.stderr || res.stdout).trim()}`);
  const url = (res.stdout.match(/https?:\/\/\S+/g) ?? []).at(-1) ?? null;
  if (url) st.pr_url = url;
  st.reason = `draft pull request opened${url ? `: ${url}` : ''}; after it is merged run \`aiws approve ${req} pr\` (or \`aiws reject ${req} pr -m "..."\`)`;
  addHistory(st, { phase: st.phase, result: 'draft_pr', url });
  commitWork(ws, st, `chore(${req}): draft pull request opened`);
  // the branch on the host carries the state that records the pull request, so the merged branch is this one
  G.git(ws.root, ['push', remote, st.branch], { allowFail: true });
  log(`  draft pull request opened${url ? `: ${url}` : ''}`);
}

/**
 * `runtime.yaml -> pull_request`, once the requirement is done: the knowledge update sits on its own branch,
 * cut from the merged base, and the next requirement needs it on the base. That branch is pushed and gets a
 * pull request of its own through the same command. A failure is reported; the requirement stays done and
 * its reason says what to do by hand.
 */
function openKnowledgePr(ws, st) {
  const req = st.req_id;
  const cfg = ws.runtime.pull_request;
  const command = osCommand(cfg.command);
  const kBranch = knowledgeBranch(st);
  if (!command || G.currentBranch(ws.root) !== kBranch) return;
  const remote = cfg.remote ?? 'origin';
  const base = st.base_branch ?? ws.baseBranch();
  const bodyRel = ws.workRel(req, 'knowledge-pr-body.md');
  writeText(ws.abs(bodyRel), knowledgePrBody(st, base));
  commitWork(ws, st, `chore(${req}): knowledge pull request description`);

  const failed = (what) => {
    warn(`knowledge pull request not opened: ${what}. Push ${kBranch} and open it yourself.`);
    addHistory(st, { phase: st.phase, result: 'knowledge_pr_failed', reason: what.slice(0, 300) });
    commitWork(ws, st, `chore(${req}): knowledge pull request not opened`);
  };
  const push = G.git(ws.root, ['push', '-u', remote, kBranch], { allowFail: true });
  if (push.status !== 0) return failed(`git push ${remote} ${kBranch} failed:\n${commandOutput(push)}`);
  const title = `docs(${req}): knowledge base after the requirement`;
  const line = fill(command, { branch: kBranch, base, title, body_file: bodyRel, req });
  const res = runShell(line, { cwd: ws.root, env: cleanEnv({}), timeout: 2 * 60 * 1000 });
  if (res.status !== 0) return failed(`the command exited ${res.status}: ${(res.stderr || res.stdout).trim()}`);
  const url = (res.stdout.match(/https?:\/\/\S+/g) ?? []).at(-1) ?? null;
  if (url) st.knowledge_pr_url = url;
  st.reason = `knowledge pull request opened${url ? `: ${url}` : ''}; merge it into ${base}, so the next requirement ` + 'starts from it';
  addHistory(st, { phase: st.phase, result: 'knowledge_pr', url });
  commitWork(ws, st, `chore(${req}): knowledge pull request opened`);
  // the branch on the host carries the state that records the pull request
  G.git(ws.root, ['push', remote, kBranch], { allowFail: true });
  log(`  knowledge pull request opened${url ? `: ${url}` : ''}`);
}

function knowledgePrBody(st, base) {
  return [
    `Knowledge base update after requirement ${st.req_id}${st.title ? `: ${st.title}` : ''}.`,
    '',
    `- \`aiws/knowledge/\`: what ${st.req_id} changed in the code, written after its pull request was merged.`,
    `- \`aiws/work/${st.req_id}/\`: the state of the requirement, now done.`,
    '',
    `Merge it into \`${base}\` before the next requirement, which starts from the knowledge base.`,
    '',
  ].join('\n');
}

/**
 * The pull request title. It is filled into a shell command line, so nothing in it may be read by a shell:
 * no quotes, backticks, `$`, `%`, `!` or backslashes (cmd.exe and POSIX shells).
 */
export function prTitle(st) {
  const type = st.tasks?.length && st.tasks.every((x) => x.type === 'fix') ? 'fix' : 'feat';
  const safe = String(st.title ?? '').replace(/[`"$%!\\]+/g, '');
  return conventionalSubject(type, st.req_id, safe, '', `requirement ${st.req_id}`);
}

/** Terminal colour codes out: they mean nothing in a prompt or a log line. */
function stripAnsi(s) {
  // eslint-disable-next-line no-control-regex -- ANSI escape codes
  return s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
}

/** What git printed, both streams (hooks such as lefthook write to stdout), the end of it when long. */
function commandOutput(res) {
  const out = [res.stderr, res.stdout]
    .map((s) => stripAnsi(s ?? '').trim())
    .filter(Boolean)
    .join('\n');
  return out.length > 2000 ? `...${out.slice(-2000)}` : out;
}

/** The pull request of a submodule: its own commits, and the workspace pull request it belongs to. */
function subPrBody(ws, st, sub, s) {
  const tasks = st.tasks.filter((t) => t.commit && G.gitlinkAt(ws.root, t.commit, sub) !== G.gitlinkAt(ws.root, `${t.commit}^`, sub));
  return [
    `Part of requirement ${st.req_id}${st.title ? `: ${st.title}` : ''}. The pull request of the workspace follows; it ` +
      `points at the commits of this one.`,
    '',
    '## Tasks',
    ...tasks.map((t) => `- ${t.id} ${t.title ?? ''} (${String(G.gitlinkAt(ws.root, t.commit, sub)).slice(0, 7)})`),
    '',
    `Merge this pull request first, with a merge commit (not squash), into \`${s.base_branch}\`; then the one of the workspace.`,
    '',
  ].join('\n');
}

/** What the draft pull request says: the tasks with their commits, and where the documents are. */
function prBody(st) {
  const work = `aiws/work/${st.req_id}`;
  const subs = Object.entries(st.submodules ?? {}).filter(([, s]) => !s.done);
  return [
    `Requirement ${st.req_id}${st.title ? `: ${st.title}` : ''} (\`${st.requirement ?? ''}\`).`,
    '',
    '## Tasks',
    ...st.tasks.map((t) => `- ${t.id} ${t.title ?? ''}${t.commit ? ` (${String(t.commit).slice(0, 7)})` : ''}`),
    '',
    '## Documents',
    `- Design: \`${work}/02-design.md\`, test specification: \`${work}/03-test-spec.md\``,
    `- Design review: \`${work}/02-design-review.md\``,
    `- Review: \`${work}/05-review.md\`, trace: \`${work}/trace.md\``,
    `- \`aiws report ${st.req_id}\` gathers everything into one page.`,
    '',
    ...(subs.length
      ? [
          '## Submodules',
          ...subs.map(([sub, s]) => `- \`${sub}\`: branch \`${s.branch}\` into \`${s.base_branch}\``),
          '',
          'Merge the pull request of each submodule first, with a merge commit (not squash), so the commits this ' +
            'workspace points at stay on the base branch. Then merge this one.',
          '',
        ]
      : []),
    `After the merge, run \`aiws approve ${st.req_id} pr\`.`,
    '',
  ].join('\n');
}

function assertOnBranch(ws, st) {
  const cur = G.currentBranch(ws.root);
  if (st.branch && cur !== st.branch) {
    throw new AiwsError(
      `${st.req_id} runs on branch ${st.branch} but you are on ${cur}. Run \`git switch ${st.branch}\` (or use its worktree).`
    );
  }
  for (const [sub, s] of Object.entries(st.submodules ?? {})) {
    if (s.done) continue; // after the PR gate the submodule is back on what the workspace records
    const abs = path.join(ws.root, sub);
    const at = fs.existsSync(path.join(abs, '.git')) ? G.currentBranch(abs) : null;
    if (at !== s.branch) {
      throw new AiwsError(
        `${st.req_id} works in submodule ${sub} on its branch ${s.branch}, but ${sub} is ${at ? `on ${at}` : 'not on a branch'}. ` +
          `Run \`git -C ${sub} switch ${s.branch}\`.`
      );
    }
  }
}

function assertCleanEnough(ws, st) {
  const allowed = [`${ws.workRel(st.req_id)}/**`];
  if (st.phase === 'implementation') {
    const t = st.tasks.find((x) => x.status === 'running' || x.status === 'blocked');
    if (t) allowed.push(...(t.allowed_files ?? []));
  }
  // a step paused by the usage limit keeps its partial output, which may live outside the work directory
  if (st.interrupted?.startsWith(`${st.phase}:`)) allowed.push(...writeScope(ws.policies, st.phase, { req: st.req_id }));
  const ok = matcher(allowed);
  const stray = G.dirtyFiles(ws.root).filter((f) => !ok(f));
  if (stray.length) {
    throw new AiwsError(
      `Working tree has uncommitted changes outside ${st.req_id}'s scope:\n  ${stray.join('\n  ')}\nCommit or stash them first.`
    );
  }
}

// ---------------------------------------------------------------- agent phases

function stepAgentPhase(ws, st, def) {
  const req = st.req_id;
  if (def.id === ws.workflow.phases[0].id) {
    const missing = (ws.workflow.prerequisites ?? []).filter((p) => !fs.existsSync(ws.abs(p)));
    if (missing.length) {
      st.blocked_by = 'prerequisites'; // mechanical: the next run lifts it once the files exist
      setPhase(st, def.id, 'blocked', `missing prerequisites ${missing.join(', ')}; run \`aiws discover\` first`);
      commitWork(ws, st, `chore(${req}): blocked on prerequisites`);
      return;
    }
  }
  if (def.require_trace) {
    const tr = buildTrace(ws, st);
    writeText(path.join(ws.workDir(req), 'trace.md'), traceMarkdown(req, tr));
    if (tr.problems.length) {
      setPhase(st, def.id, 'blocked', `traceability gaps: ${tr.problems.join('; ')}`);
      commitWork(ws, st, `chore(${req}): ${def.id} blocked by trace`);
      return;
    }
  }

  const steps = def.steps ?? [{ agent: def.agent, contract: def.contract }];
  const idx = st.step_index ?? 0;
  const step = steps[idx];
  const contract = ws.contract(step.contract);
  const key = `${def.id}:${step.agent}`;
  const attempt = (st.attempts[key] ?? 0) + 1;
  const maxAttempts = contract.max_attempts ?? 3;
  const interrupted = st.interrupted === key;

  log(`[${req}] ${def.id} / ${step.agent} (attempt ${attempt}/${maxAttempts})${interrupted ? ' - resuming an interrupted attempt' : ''}`);
  const r = executeAgent(ws, st, {
    req,
    phase: def.id,
    agentId: step.agent,
    contract,
    attempt,
    failure: interrupted ? [STEP_INTERRUPTED_NOTE, st.last_failure[key]].filter(Boolean).join('\n') : st.last_failure[key],
    extra: phaseExtra(ws, st, def),
  });
  if (r.usageLimit) {
    // output written before the limit stays in the work directory; the next run tells the agent to review it
    if (interrupted || r.scope.allowed.length) st.interrupted = key;
    pauseOnUsageLimit(ws, st, r, { phase: def.id, agent: step.agent });
    return;
  }
  delete st.interrupted;
  let errors = r.errors;
  if (!errors.length) errors = validateOutputs(ws, contract, { req }).errors;
  if (!errors.length && def.checks)
    errors = runNamedChecks(ws, def.checks, null, req).map((m) => ({ kind: def.checks_severity ?? 'critical', message: m }));

  r.evidence.validation = errors;
  const invalid = errors.filter((e) => e.kind === 'invalid');
  const human = errors.filter((e) => e.kind === 'needs_human');
  const critical = errors.filter((e) => e.kind === 'critical');
  st.attempts[key] = attempt;

  if (invalid.length) {
    r.evidence.outcome = 'failed';
    writeEvidence(ws, req, r.evidence);
    st.last_failure[key] = formatErrors(invalid);
    addHistory(st, { phase: def.id, agent: step.agent, result: 'fail', run: r.runId, attempt });
    log(`  failed:\n${indent(st.last_failure[key])}`);
    if (attempt >= maxAttempts) {
      setPhase(st, def.id, 'blocked', `${step.agent} failed ${attempt} attempts: ${invalid[0].message}`);
      commitWork(ws, st, `chore(${req}): ${def.id} blocked`, [], { 'AIWS-Run': r.runId });
    } else {
      saveState(ws, st);
    }
    return;
  }

  const outputs = r.scope.allowed.filter((f) => !f.startsWith(ws.workRel(req) + '/'));
  delete st.attempts[key];
  delete st.last_failure[key];
  // what this review covered, so that a later round can limit itself to what changed since (see phaseExtra)
  if (def.id === 'review') st.last_review = { run: r.runId, head: G.head(ws.root), approval: latestDesignApproval(ws, req) };

  if (human.length) {
    r.evidence.outcome = 'needs_human';
    writeEvidence(ws, req, r.evidence);
    addHistory(st, { phase: def.id, agent: step.agent, result: 'questions', run: r.runId });
    setPhase(
      st,
      def.id,
      'waiting_human',
      `blocking questions - answer with \`aiws answer ${req} -m "..."\`: ${human.map((h) => h.message).join(' | ')}`
    );
    commitWork(ws, st, `chore(${req}): ${def.id} has blocking questions`, outputs, { 'AIWS-Run': r.runId });
    return;
  }

  if (critical.length) {
    r.evidence.outcome = 'critical_findings';
    writeEvidence(ws, req, r.evidence);
    const target = def.on_critical ?? 'planning';
    const listed = critical.map((c) => c.message).join(' | ');
    // `max_rounds`: after that many rounds with blocking findings the work moves on, and the human at the
    // next gate decides, with the open findings in front of them, instead of the loop running on
    st.rounds ??= {};
    const round = (st.rounds[def.id] ?? 0) + 1;
    if (def.max_rounds && round >= def.max_rounds) {
      delete st.rounds[def.id];
      addHistory(st, { phase: def.id, agent: step.agent, result: 'critical_rounds_exhausted', run: r.runId, findings: critical.length });
      enterPhase(ws, st, def.next);
      st.reason =
        `${def.id} still has ${critical.length} blocking finding(s) after ${round} rounds: ${listed}. ` +
        `Read them before you decide. ${st.reason ?? ''}`.trim();
      commitWork(ws, st, `chore(${req}): ${def.id} left ${critical.length} finding(s) for a human`, outputs, { 'AIWS-Run': r.runId });
      log(`  ${critical.length} critical finding(s) after ${round} rounds -> ${st.phase} (a human decides)`);
      return;
    }
    st.rounds[def.id] = round;
    const ask = target === 'planning' ? 'Add fix tasks for' : `Fix what the ${def.id} found`;
    addFeedback(st, target, `${def.id} critical findings`, `${ask}: ${listed}`);
    addHistory(st, { phase: def.id, agent: step.agent, result: 'critical', run: r.runId, findings: critical.length });
    enterPhase(ws, st, target);
    commitWork(ws, st, `chore(${req}): ${def.id} found ${critical.length} critical issue(s)`, outputs, { 'AIWS-Run': r.runId });
    log(`  ${critical.length} critical finding(s) -> ${target}`);
    return;
  }

  r.evidence.outcome = 'ok';
  writeEvidence(ws, req, r.evidence);
  addHistory(st, { phase: def.id, agent: step.agent, result: 'ok', run: r.runId });
  if (st.rounds) delete st.rounds[def.id];
  if (def.id === 'planning' || contract.produces_plan) mergePlan(ws, st);

  if (idx + 1 < steps.length) {
    st.step_index = idx + 1;
  } else {
    if (!def.keep_feedback) st.feedback = st.feedback.filter((f) => f.phase !== def.id);
    enterPhase(ws, st, def.next);
  }
  commitWork(ws, st, `chore(${req}): ${def.id} / ${step.agent} ok`, outputs, { 'AIWS-Run': r.runId });
  log(`  ok -> ${st.phase}${st.status !== 'running' ? ` (${st.status})` : ''}`);
}

function indent(s) {
  return s
    .split('\n')
    .map((l) => '    ' + l)
    .join('\n');
}

/** Phase-specific context appended to the prompt. */
function phaseExtra(ws, st, def) {
  if (def.id === 'planning' && st.tasks.length) {
    return [
      '## Existing tasks (re-plan)',
      'A plan already exists. Keep the id, allowed_files and tests of every DONE task that is unaffected, so it stays done.',
      'Change or add tasks (new ids) only for what the new design / feedback requires.',
      ...(st.tasks.some((t) => t.before_revision)
        ? [
            'A task with `before_revision` was done for an earlier text of the requirement: keep it only when the new design leaves it as it is.',
          ]
        : []),
      '```yaml',
      YAML.stringify(
        st.tasks.map((t) => ({
          id: t.id,
          status: t.status,
          allowed_files: t.allowed_files,
          tests: t.tests,
          ...(t.before_revision ? { before_revision: t.before_revision } : {}),
        }))
      ).trim(),
      '```',
    ].join('\n');
  }
  if (def.id === 'review') {
    const isSource = matcher(ws.policies.source_paths ?? ['**']);
    const files = G.diffNames(ws.root, st.base_commit, 'HEAD').filter((f) => isSource(f));
    const logOut = G.git(ws.root, ['log', '--format=%h %s', `--grep=REQ-ID: ${st.req_id}`, '-F', `${st.base_commit}..HEAD`], {
      allowFail: true,
    }).stdout.trim();
    const followUp = reviewFollowUp(ws, st, isSource);
    return [
      '## Diff under review',
      `Source files changed on ${st.branch} since ${String(st.base_commit).slice(0, 7)} ` +
        (followUp ? '(the whole requirement, for reference):' : '(read them all):'),
      '```',
      files.join('\n') || '(none)',
      '```',
      'Commits:',
      '```',
      logOut || '(none)',
      '```',
      ...(followUp ? ['', followUp] : []),
    ].join('\n');
  }
  if (def.mode === 'incremental') {
    const from = st.base_commit;
    const to = st.code_head ?? 'HEAD';
    const files = G.diffNames(ws.root, from, to).join('\n');
    const logOut = G.git(ws.root, ['log', '--oneline', `${from}..${to}`], { allowFail: true }).stdout.trim();
    return [
      '## Incremental mode',
      `Update aiws/knowledge/ ONLY for what changed in ${st.req_id} (${from.slice(0, 7)}..${String(to).slice(0, 7)}).`,
      'Changed files:',
      '```',
      files || '(none)',
      '```',
      'Commits:',
      '```',
      logOut || '(none)',
      '```',
    ].join('\n');
  }
  return null;
}

function latestDesignApproval(ws, req) {
  return listApprovals(ws, req, 'design').at(-1)?.name ?? null;
}

/**
 * Scope of a review that follows an earlier one of the same design (the usual case: fix tasks added after a
 * critical finding). The reviewer checks the earlier findings and reads in full only what changed since;
 * unchanged files were read in the earlier round. Null for a first review, or when the design was approved
 * again in between: then everything is reviewed afresh.
 */
function reviewFollowUp(ws, st, isSource) {
  const prev = st.last_review;
  if (!prev?.head || prev.approval !== latestDesignApproval(ws, st.req_id)) return null;
  if (!G.isAncestor(ws.root, prev.head, 'HEAD')) return null;
  const files = G.diffNames(ws.root, prev.head, 'HEAD').filter((f) => isSource(f));
  const logOut = G.git(ws.root, ['log', '--format=%h %s', `--grep=REQ-ID: ${st.req_id}`, '-F', `${prev.head}..HEAD`], {
    allowFail: true,
  }).stdout.trim();
  const review = ws.workRel(st.req_id, '05-review.md');
  return [
    '## Follow-up review',
    `An earlier review (${prev.run}) covered this branch up to ${String(prev.head).slice(0, 7)}. ` +
      `Its findings are still in ${review}: read that file before you overwrite it.`,
    'Source files changed since that review:',
    '```',
    files.join('\n') || '(none)',
    '```',
    'Commits since that review:',
    '```',
    logOut || '(none)',
    '```',
    'Scope of this round:',
    '- Check that every [critical] finding of the earlier review is fixed, in the code and not only in a report.',
    '- Read in full the files changed since that review, and any code that depends on those changes.',
    '- Do not read the unchanged files again unless a change above affects them; carry over the findings of the earlier review that are still open.',
    `- ${review} still gives the verdict on the whole requirement, with all required headings.`,
  ].join('\n');
}

/** Loads 04-plan.yaml into state.tasks, keeping done tasks whose definition did not change. */
export function mergePlan(ws, st) {
  const planned = loadPlan(readTextIfExists(path.join(ws.workDir(st.req_id), '04-plan.yaml')));
  const old = new Map(st.tasks.map((t) => [t.id, t]));
  const sig = (t) => JSON.stringify({ f: [...(t.allowed_files ?? [])].sort(), t: [...(t.tests ?? [])].sort() });
  const next = planned.map((p) => {
    const task = {
      id: p.id,
      title: p.title ?? p.description ?? p.id,
      type: p.type ?? 'feat', // Conventional Commits type of the task commit
      allowed_files: p.allowed_files ?? [],
      tests: p.tests ?? [],
      depends_on: p.depends_on ?? [],
      status: 'pending',
    };
    const prev = old.get(p.id);
    if (prev && prev.status === 'done' && sig(prev) === sig(task)) {
      Object.assign(task, { status: 'done', commit: prev.commit, test_result: prev.test_result });
      // done for the text of an earlier revision of the requirement (`aiws revise`): kept, and still shown as such
      if (prev.before_revision) task.before_revision = prev.before_revision;
    }
    return task;
  });
  // done work that the new plan dropped keeps its record for traceability
  for (const prev of st.tasks) {
    if (prev.status === 'done' && !next.some((t) => t.id === prev.id)) next.push({ ...prev, dropped_from_plan: true });
  }
  st.tasks = next;
}

// ---------------------------------------------------------------- implementation loop

function pickTask(tasks) {
  const done = new Set(tasks.filter((t) => t.status === 'done').map((t) => t.id));
  const inFlight = tasks.find((t) => t.status === 'running');
  if (inFlight) return inFlight;
  return tasks.find((t) => t.status === 'pending' && (t.depends_on ?? []).every((d) => done.has(d))) ?? null;
}

function sidesOf(ws, task) {
  const sides = ws.policies.sides ?? {};
  return Object.keys(sides).filter((side) => (task.allowed_files ?? []).some((f) => matcher([sides[side]])(f)));
}

function whenMatches(ws, when, task) {
  if (!when) return true;
  const m = /^touches_(\w+)$/.exec(when);
  if (m) return task ? sidesOf(ws, task).includes(m[1]) : false;
  return true;
}

/** `{side}_build` -> one check per side the task touches (every side when there is no task). */
function expandChecks(ws, checks, task) {
  const out = [];
  for (const c of checks ?? []) {
    const entry = typeof c === 'string' ? { command: c } : c;
    if (!entry.command) continue; // a builtin check
    if (!entry.command.includes('{side}')) {
      out.push(entry);
      continue;
    }
    const sides = task ? sidesOf(ws, task) : Object.keys(ws.policies.sides ?? {});
    for (const side of sides) out.push({ ...entry, command: entry.command.replace('{side}', side), when: undefined });
  }
  return out;
}

const BUILTIN_CHECKS = {
  api_contract: (ws, req) => checkApiContract(ws, req).problems,
};

/**
 * Runs configured checks. Each entry: {command: <policies.commands key or literal>, when, optional}, or
 * {builtin: api_contract}. Returns failure messages.
 */
function runNamedChecks(ws, checks, task, req = null) {
  const failures = [];
  for (const entry of (checks ?? []).filter((c) => c && typeof c === 'object' && c.builtin)) {
    const check = BUILTIN_CHECKS[entry.builtin];
    if (!check) failures.push(`unknown builtin check '${entry.builtin}'`);
    else failures.push(...check(ws, req));
  }
  for (const entry of expandChecks(ws, checks, task)) {
    if (!whenMatches(ws, entry.when, task)) continue;
    const configured = ws.policies.commands?.[entry.command];
    const cmd = osCommand(configured) ?? (configured === undefined && entry.optional ? null : entry.command);
    if (!cmd) continue;
    if (req && configured !== undefined && /^api_contract_/.test(entry.command)) {
      // compares the requirement's contract with the code; an openapi-drift report gives one finding per drift
      const r = runContractCommand(ws, req, entry.command, { env: cleanEnv({}) });
      for (const n of r?.notes ?? []) log(`  ${n}`);
      failures.push(...(r?.failures ?? []));
      continue;
    }
    const res = runShell(fill(cmd, { task: task?.id, req }), { cwd: ws.root, env: cleanEnv({}) });
    if (res.status !== 0)
      failures.push(`check '${entry.command}' failed (exit ${res.status}):\n${tail(res.stdout + '\n' + res.stderr, 3000)}`);
  }
  return failures;
}

function stepLoop(ws, st, def) {
  const req = st.req_id;
  if (def.requires_lock) Lock.acquire(ws.root, req);
  if (!st.tasks.length) {
    setPhase(st, def.id, 'blocked', 'plan has no tasks');
    saveState(ws, st);
    return;
  }
  const task = pickTask(st.tasks);
  if (!task) {
    if (st.tasks.every((t) => t.status === 'done')) {
      addHistory(st, { phase: def.id, result: 'all_tasks_done' });
      enterPhase(ws, st, def.next);
      commitWork(ws, st, `chore(${req}): all tasks done`);
    } else {
      setPhase(st, def.id, 'blocked', 'no runnable task (blocked tasks or unmet dependencies)');
      saveState(ws, st);
    }
    return;
  }

  const devStep = def.steps.find((s) => s.agent);
  const testStep = def.steps.find((s) => s.builtin === 'unit_test');
  const contract = ws.contract(devStep.contract);
  const maxAttempts = def.on_fail?.retry ?? contract.max_attempts ?? 3;
  // The task is saved as running BEFORE the agent starts. If this process is killed mid-task, the next
  // `aiws run` finds it, accepts the partly written files of the task and tells the developer about them.
  const interrupted = task.status === 'running' && task.in_progress === true;
  task.status = 'running';
  task.base ??= G.head(ws.root);
  task.in_progress = true;
  saveState(ws, st);
  const attempt = (task.attempts ?? 0) + 1;
  log(`[${req}] implementation / ${task.id} (attempt ${attempt}/${maxAttempts})${interrupted ? ' - resuming an interrupted attempt' : ''}`);

  const qRel = ws.workRel(req, 'questions.md');
  const qBefore = readTextIfExists(ws.abs(qRel));
  const failure = interrupted ? [INTERRUPTED_NOTE, task.last_failure].filter(Boolean).join('\n') : task.last_failure;
  const r = executeAgent(ws, st, { req, phase: def.id, agentId: devStep.agent, contract, task, attempt, failure });
  if (r.usageLimit) {
    // in_progress stays set: the next run resumes this attempt and tells the developer about partial files
    pauseOnUsageLimit(ws, st, r, { phase: def.id, task: task.id });
    return;
  }
  delete task.in_progress;
  const errors = [...r.errors];

  const qAfter = readTextIfExists(ws.abs(qRel));
  if (!errors.length && qAfter && qAfter.trim() && qAfter !== qBefore) {
    r.evidence.outcome = 'question';
    writeEvidence(ws, req, r.evidence);
    addHistory(st, { phase: def.id, task: task.id, result: 'question', run: r.runId });
    enterPhase(ws, st, def.on_question ?? 'design_change_requested');
    commitWork(ws, st, `chore(${req}): ${task.id} raised a design question`, [], { 'AIWS-Run': r.runId });
    log(`  developer raised a question -> ${st.phase}`);
    return;
  }

  let testsRan = false;
  if (!errors.length) {
    errors.push(...runNamedChecks(ws, contract.checks, task).map((m) => ({ kind: 'invalid', message: m })));
  }
  if (!errors.length && testStep) {
    testsRan = true;
    const runs = testStep.runs ?? 1;
    errors.push(...runUnitTests(ws, st, task, attempt, r.runId, runs).map((m) => ({ kind: 'invalid', message: m })));
  }

  r.evidence.validation = errors;
  task.attempts = attempt;
  if (errors.length) {
    r.evidence.outcome = 'failed';
    writeEvidence(ws, req, r.evidence);
    task.last_failure = formatErrors(errors);
    if (testsRan) task.test_result = 'fail';
    addHistory(st, { phase: def.id, task: task.id, result: 'fail', run: r.runId, attempt });
    log(`  failed:\n${indent(task.last_failure)}`);
    if (attempt >= maxAttempts) {
      task.status = 'blocked';
      setPhase(st, def.id, 'blocked', `${task.id} failed ${attempt} attempts; fix it by hand then \`aiws resume ${req}\``);
    }
    saveState(ws, st);
    return;
  }

  const inTask = matcher(task.allowed_files);
  const codeFiles = G.changedSince(ws.root, task.base).filter((f) => inTask(f));
  if (!codeFiles.length) {
    task.last_failure = '- the task produced no changes in its allowed_files';
    addHistory(st, { phase: def.id, task: task.id, result: 'fail', run: r.runId, attempt });
    r.evidence.outcome = 'failed';
    writeEvidence(ws, req, r.evidence);
    if (attempt >= maxAttempts) {
      task.status = 'blocked';
      setPhase(st, def.id, 'blocked', `${task.id} produced no changes`);
    }
    saveState(ws, st);
    return;
  }

  r.evidence.outcome = 'ok';
  writeEvidence(ws, req, r.evidence);
  task.test_result = 'pass';
  delete task.last_failure;
  saveState(ws, st);
  const message = [
    taskSubject(req, task),
    '',
    `REQ-ID: ${req}`,
    `Task: ${task.id}`,
    `Tests: ${(task.tests ?? []).join(', ') || '-'}`,
    `AIWS-Run: ${r.runId}`,
  ].join('\n');
  let sha;
  try {
    sha = G.commit(ws.root, message + '\n', [...codeFiles, ws.workRel(req)]);
  } catch (e) {
    if (!(e instanceof G.CommitRejected)) throw e;
    // a hook of the repository (lint, format, commit message rules) refused the commit: the code stays
    // as it is and the next attempt gets what the hook said, like a failing test
    const where = e.repo ? `submodule ${e.repo}` : 'the workspace';
    const plain = stripAnsi(e.output);
    const said = plain.length > 3000 ? `...${plain.slice(-3000)}` : plain;
    task.last_failure = [
      `- a git hook of ${where} refused the commit of this task. Fix what it reports:\n${indent(said)}`,
      '- if the hook refuses the commit message rather than the code, the task cannot fix that: a person' +
        ` changes the hook or commits by hand, then runs \`aiws resume ${req}\``,
    ].join('\n');
    r.evidence.outcome = 'failed';
    r.evidence.validation = [{ kind: 'invalid', message: `commit refused by a git hook of ${where}` }];
    writeEvidence(ws, req, r.evidence);
    addHistory(st, { phase: def.id, task: task.id, result: 'fail', run: r.runId, attempt, reason: 'commit refused' });
    log(`  failed:\n${indent(task.last_failure)}`);
    if (attempt >= maxAttempts) {
      task.status = 'blocked';
      setPhase(
        st,
        def.id,
        'blocked',
        `${task.id}: a git hook refused the commit ${attempt} times; fix it by hand then \`aiws resume ${req}\``
      );
    }
    saveState(ws, st);
    return;
  }
  task.status = 'done';
  task.commit = sha;
  delete task.base;
  addHistory(st, { phase: def.id, task: task.id, result: 'done', run: r.runId, commit: sha?.slice(0, 7) });
  commitWork(ws, st, `chore(${req}): ${task.id} done`);
  log(`  ${task.id} done (${sha?.slice(0, 7)})`);
}

/**
 * The subject of a task commit, in the shape of the common Conventional Commits lint rules
 * (@commitlint/config-conventional): `feat(REQ-001): be - add the nickname (T1)`. It does not start with
 * a capital letter, ends without a full stop and stays within 100 characters; the task id goes last.
 */
export function taskSubject(req, task) {
  return conventionalSubject(task.type ?? 'feat', req, task.title, ` (${task.id})`, 'task');
}

/** type(scope): title + tail, within 100 characters, no capital first word, no full stop. */
function conventionalSubject(type, scope, rawTitle, tail = '', fallback = '') {
  const head = `${type}(${scope}): `;
  let title = String(rawTitle ?? '')
    .replace(/\s+/g, ' ')
    .replace(/[.\s]+$/, '')
    .trim();
  // "Add ..." -> "add ...", but an acronym such as "API" is left as written
  title = title.replace(/^(\p{Lu})(\p{Ll}*)(?=[\s,:;.!?-]|$)/u, (_, a, b) => a.toLowerCase() + b);
  if (!title) title = fallback;
  const room = 100 - head.length - tail.length;
  if (title.length > room) title = `${title.slice(0, room - 1).trimEnd()}…`;
  return head + title + tail;
}

/**
 * Matches a TC id however a test framework carries it: `"TC-3"` in a display name / tag / trait / marker,
 * `test_tc_3` (snake_case), `TestTC3` (camel/Pascal case), `// TC-3` comments. Never `TC-30` for `TC-3`.
 */
export function tcPattern(tc) {
  const n = /^TC-(\d+)$/i.exec(tc)?.[1];
  if (!n) return new RegExp(`\\b${tc}\\b`);
  const standalone = new RegExp(`(?<![A-Za-z0-9])tc[-_ ]?${n}(?![0-9])`, 'i');
  const camel = new RegExp(`(?<=[a-z_])TC[-_]?${n}(?![0-9])`); // TestTC3_..., shouldPassTC3
  return { test: (s) => standalone.test(s) || camel.test(s) };
}

/**
 * Runs the full test suite of every side the task touches `runs` times, records evidence, checks TC ids are
 * referenced. A suite that passes on one run and fails on another is reported as flaky: a test that depends on
 * timing or order would otherwise pass by luck.
 */
function runUnitTests(ws, st, task, attempt, runId, runs = 1) {
  const req = st.req_id;
  const failures = [];
  const results = [];
  const sides = sidesOf(ws, task);
  for (const side of sides) {
    const cmd = osCommand(ws.policies.commands?.[`${side}_test`]);
    if (!cmd) {
      failures.push(
        `no '${side}_test' command configured in aiws/config/policies.yaml (a human runs \`aiws detect --write\` or fills it in)`
      );
      continue;
    }
    const outcomes = [];
    for (let run = 1; run <= runs; run++) {
      const started = Date.now();
      const res = runShell(cmd, { cwd: ws.root, env: cleanEnv({}), timeout: 30 * 60 * 1000 });
      const output = res.stdout + '\n' + res.stderr;
      results.push({
        side,
        ...(runs > 1 ? { run } : {}),
        command: cmd,
        exit_code: res.status,
        duration_ms: Date.now() - started,
        output_tail: tail(output, 4000),
      });
      outcomes.push({ run, ok: res.status === 0, output });
    }
    const failed = outcomes.filter((o) => !o.ok);
    if (!failed.length) continue;
    const passed = outcomes.filter((o) => o.ok);
    if (passed.length) {
      failures.push(
        `${side} tests are flaky: passed run ${passed.map((o) => o.run).join(', ')}, failed run ${failed.map((o) => o.run).join(', ')} ` +
          `(${cmd}). Make them independent of timing and order:\n${tail(failed[0].output, 3000)}`
      );
    } else {
      failures.push(`${side} tests failed (${cmd}):\n${tail(failed[0].output, 3000)}`);
    }
  }

  // every test case of the task must be referenced (by id) in a file the task changed
  const inTask = matcher(task.allowed_files);
  const files = G.changedSince(ws.root, task.base).filter((f) => inTask(f));
  const text = files.map((f) => readTextIfExists(ws.abs(f)) ?? '').join('\n');
  for (const tc of task.tests ?? []) {
    if (!tcPattern(tc).test(text))
      failures.push(`${tc} is not referenced in any test changed by ${task.id} (put the TC id in the test name or an adjacent comment)`);
  }

  writeYaml(path.join(ws.workDir(req), 'evidence', 'test-results', `${task.id}-attempt-${attempt}.yaml`), {
    req,
    task: task.id,
    attempt,
    run: runId,
    at: nowIso(),
    tests: task.tests ?? [],
    result: failures.length ? 'fail' : 'pass',
    suites: results,
    problems: failures,
  });
  return failures;
}

// ---------------------------------------------------------------- discovery

/**
 * What changed in the source directories since a revision, for `aiws discover --since`. `true` means since the
 * last commit that touched aiws/knowledge/, which is what the previous discovery (or knowledge update) left.
 */
export function changesSince(ws, since) {
  let rev;
  if (since === true) {
    rev = G.git(ws.root, ['log', '-1', '--format=%H', '--', 'aiws/knowledge'], { allowFail: true }).stdout.trim();
    if (!rev)
      throw new AiwsError('aiws/knowledge/ has no commit yet, so there is nothing to update since. Run `aiws discover` without --since.');
  } else {
    rev = G.revParse(ws.root, String(since));
    if (!rev) throw new AiwsError(`--since: unknown revision '${since}'.`);
  }
  const files = G.diffNames(ws.root, rev, 'HEAD').filter((f) => /^source-[^/]+\//.test(f));
  const logOut = G.git(ws.root, ['log', '--format=%h %s', `${rev}..HEAD`, '--', 'source-fe', 'source-be', 'source-legacy'], {
    allowFail: true,
  }).stdout.trim();
  return { rev, files, log: logOut };
}

/**
 * `aiws discover`: builds (or incrementally refreshes) aiws/knowledge/ outside any REQ. With `since`, the agent is
 * given the source files changed since that revision and told to update only what they affect; when nothing
 * changed there is no AI run at all.
 */
export function runDiscover(ws, { maxAttempts, since } = {}) {
  const req = '_discover';
  const incremental = since === undefined || since === null || since === false ? null : changesSince(ws, since);
  if (incremental && !incremental.files.length) {
    log(`[discover] nothing changed in source-* since ${incremental.rev.slice(0, 7)}; aiws/knowledge/ is up to date, no AI run.`);
    return { ok: true, unchanged: true, rev: incremental.rev };
  }
  preflightAdapters(ws, ['discover']);
  const contract = ws.contract('contracts/discover.yaml');
  const max = maxAttempts ?? contract.max_attempts ?? 2;
  const seqFile = path.join(ws.workDir(req), 'seq.yaml');
  const counter = {
    req_id: req,
    requirement: '(none - repository discovery)',
    feedback: [],
    ...(YAML.parse(readTextIfExists(seqFile) ?? '') ?? {}),
  };
  const { report } = detectStacks(ws.root);
  const extra = [
    '## Detected stacks (heuristic - verify against the code)',
    reportText(report),
    'The workspace may use any language. Describe each source-* directory in its own terms (framework, build tool, test framework).',
    ...(incremental
      ? [
          '',
          '## Incremental mode',
          `aiws/knowledge/ already describes the code as of ${incremental.rev.slice(0, 7)}. Update it ONLY for what the files below changed; ` +
            'keep every other section as it is. Read the current knowledge files first.',
          'Source files changed since then:',
          '```',
          incremental.files.join('\n'),
          '```',
          'Commits:',
          '```',
          incremental.log || '(none)',
          '```',
        ]
      : []),
  ].join('\n');
  // a discovery paused by the usage limit left partial knowledge files in the working tree
  let failure = counter.interrupted ? STEP_INTERRUPTED_NOTE : null;
  for (let attempt = 1; attempt <= max; attempt++) {
    log(`[discover] attempt ${attempt}/${max}${attempt === 1 && failure ? ' - resuming an interrupted attempt' : ''}`);
    const r = executeAgent(ws, counter, {
      req,
      phase: 'discover',
      agentId: contract.agent ?? 'discovery',
      contract,
      attempt,
      failure,
      extra,
    });
    if (r.usageLimit) {
      const interrupted = Boolean(counter.interrupted || r.scope.allowed.length);
      writeYaml(seqFile, { run_seq: counter.run_seq, ...(interrupted ? { interrupted } : {}) });
      r.evidence.outcome = 'usage_limit';
      writeEvidence(ws, req, r.evidence);
      return { ok: false, paused: r.usageLimit };
    }
    writeYaml(seqFile, { run_seq: counter.run_seq });
    let errors = r.errors;
    if (!errors.length) errors = validateOutputs(ws, contract, { req }).errors;
    r.evidence.validation = errors;
    r.evidence.outcome = errors.length ? 'failed' : 'ok';
    writeEvidence(ws, req, r.evidence);
    if (!errors.length) {
      const subject = incremental
        ? `docs(knowledge): update knowledge base since ${incremental.rev.slice(0, 7)}`
        : 'docs(knowledge): discover knowledge base';
      const sha = G.commit(ws.root, `${subject}\n\nAIWS-Run: ${r.runId}\n`, ['aiws/knowledge', ws.workRel(req)]);
      log(
        `  knowledge ${incremental ? 'updated' : 'written'}${sha ? ` (${sha.slice(0, 7)})` : ''}. Review aiws/knowledge/ and correct it` +
          (incremental ? '.' : ' before the first REQ.')
      );
      return { ok: true };
    }
    failure = formatErrors(errors);
    log(`  failed:\n${indent(failure)}`);
  }
  return { ok: false, failure };
}
