import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  AiwsError,
  EXIT_TEMPFAIL,
  log,
  warn,
  writeText,
  readTextIfExists,
  copyDir,
  nowIso,
  replaceYamlBlock,
  runShell,
  osCommand,
} from './util.js';
import { Workspace, KIT_DIR, KIT_AGENTS_MD, cliVersion, assertReqId, findRoot } from './workspace.js';
import * as G from './git.js';
import * as Lock from './lock.js';
import {
  loadState,
  saveState,
  setPhase,
  addHistory,
  addFeedback,
  listReqs,
  statePath,
  assertNotAbandoned,
  knowledgeBranch,
} from './state.js';
import { enterPhase, runReq, runDiscover, changesSince, budgetStatus } from './engine.js';
import YAML from 'yaml';
import { detectStacks, reportText } from './stacks.js';
import { loadRolesFromDisk, loadRolesAtRev, rolesOf, hasFinalSay, can, teamRolesOf } from './roles.js';
import { gateNeeds, gateProgress, waitingFor, missingRoles, gateWaiting } from './gate.js';
import { remoteFor, pullBranch, pushVote, fetchBranch } from './approvalsync.js';
import {
  requireHuman,
  requirePermission,
  requireMember,
  currentEmail,
  teamOf,
  inAiSession,
  currentUser,
  recordApproval,
  hashArtifacts,
  listApprovals,
  designApprovalStatus,
} from './gate.js';
import { recordJoined } from './joined.js';
import { waitingOn, whoamiLines, noRightsWarning, remoteWaitingLines } from './whoami.js';
import { buildPrompt } from './prompt.js';
import { buildTrace, traceMarkdown } from './trace.js';
import { runStats, statsLine, workspaceStats, statsText, estimateFromHistory, estimateText } from './stats.js';
import { getAdapter, preflightAdapters } from './adapters/index.js';
import * as DS from './diffscope.js';
import { writeScope, orchestratorPaths, classify, matcher } from './scope.js';
import { notify, stopEvent, hasChannel } from './notify.js';
import { overdue, reminderLine, reminderMessage, DEFAULT_HOURS } from './remind.js';
import { issueViewArgs, fetchIssue, requirementFromIssue, issueLabel, slug } from './issue.js';
import { readDocument, requirementFromDoc } from './docreq.js';
import { checkReviewGate, syncReviewproofSkip } from './reviewgate.js';
import { buildReport, renderHtml } from './report.js';
import { buildBoard, renderBoard, boardServer, listenBoard, DEFAULT_PORT } from './board.js';
import { pipelineSteps, pipelineText } from './pipeline.js';
import { gateMenu, interactive } from './gatemenu.js';
import { checkApiContract, runContractCommand } from './apicontract.js';
import { pullRequestFeedback } from './prfeedback.js';
import { runDrift, EXIT_DRIFT_ERROR } from './drift.js';
import {
  MANIFEST_REL,
  NEW_SUFFIX,
  applyUpgrade,
  bundledManifest,
  pendingMerges,
  planUpgrade,
  readManifest,
  writeKitRecord,
} from './kit.js';

// ---------------------------------------------------------------- init / sync

const SKELETON_DIRS = ['requirements', 'source-fe', 'source-be', 'source-legacy', 'aiws/knowledge', 'aiws/work'];
const KIT_PARTS = ['config', 'agents', 'skills', 'templates', 'docs'];

/**
 * `aiws init [dir]`: prepares a workspace. In a new project it copies the reference aiws/ kit
 * (config, agents, skills, templates, docs); existing files are never overwritten.
 */
export function init(dir = process.cwd()) {
  const root = path.resolve(dir);
  const created = [];
  const kitIsHere = path.resolve(KIT_DIR) === path.join(root, 'aiws');
  if (!kitIsHere) {
    for (const part of KIT_PARTS) {
      const src = path.join(KIT_DIR, part);
      if (fs.existsSync(src)) created.push(...copyDir(src, path.join(root, 'aiws', part)));
    }
    if (fs.existsSync(KIT_AGENTS_MD) && !fs.existsSync(path.join(root, 'AGENTS.md'))) {
      fs.copyFileSync(KIT_AGENTS_MD, path.join(root, 'AGENTS.md'));
      created.push(path.join(root, 'AGENTS.md'));
    }
    // which release the kit came from and how each file was installed, so a later CLI can tell when they
    // drift apart and `aiws upgrade` can tell the project's own changes from the previous release's files
    const versionFile = path.join(root, 'aiws', 'config', 'kit-version');
    if (!fs.existsSync(versionFile)) {
      writeKitRecord(root);
      created.push(versionFile, path.join(root, MANIFEST_REL));
    }
  }
  for (const d of SKELETON_DIRS) {
    const abs = path.join(root, d);
    if (!fs.existsSync(abs)) {
      fs.mkdirSync(abs, { recursive: true });
      writeText(path.join(abs, '.gitkeep'), '');
      created.push(abs);
    }
  }
  if (!G.isRepo(root)) log('Note: this folder is not a git repository yet. Run `git init` - AIWS keeps all state in git.');
  log(created.length ? `Created ${created.length} file(s)/folder(s).` : 'Workspace already initialised; nothing to create.');
  log('Next: `aiws sync claude`, then `aiws discover`.');
}

const UPGRADE_GROUPS = [
  ['add', 'Added'],
  ['update', 'Updated'],
  ['remove', 'Removed, no longer in the kit'],
  ['overwrite', "Replaced by the kit's, because of --force"],
  ['conflict', 'Changed here and in the kit'],
  ['keep', 'Yours, kept as they are'],
  ['orphan', 'No longer in the kit, changed here, kept'],
  ['deleted', 'Removed here earlier, left out'],
];

/**
 * `aiws upgrade [--dry-run] [--force]`: brings the kit of a workspace (config, agents, skills, templates,
 * docs, AGENTS.md) to the one this CLI carries. A file the project left as it was installed is replaced; a
 * file the project changed is kept, and when the kit changed it too the kit's version is written beside it
 * as `<file>.aiws-new`, to merge by hand. Nothing is committed: the result is a diff to review.
 */
export function upgrade({ dryRun = false, force = false } = {}) {
  const ws = Workspace.open();
  if (!dryRun) requireMember(ws, 'upgrade');
  if (path.resolve(KIT_DIR) === ws.abs('aiws')) {
    throw new AiwsError(
      'This workspace is the kit itself (the aiws-factory repository): update it with git, there is nothing to upgrade from.'
    );
  }
  if (!dryRun) {
    if (!G.isRepo(ws.root)) throw new AiwsError('The workspace must be a git repository: an upgrade is reviewed as a diff.');
    const dirty = G.dirtyFiles(ws.root);
    if (dirty.length)
      throw new AiwsError(`Working tree is not clean (commit or stash first, or look with --dry-run):\n  ${dirty.join('\n  ')}`);
  }
  const from = ws.kitVersion;
  const to = cliVersion();
  const recorded = readManifest(ws.root);
  const base = recorded ?? bundledManifest(from);
  const plan = planUpgrade(ws.root, base).map((step) => (force && step.action === 'conflict' ? { ...step, action: 'overwrite' } : step));
  const pending = () => {
    const left = pendingMerges(ws.root);
    if (left.length)
      log(`Still to merge by hand (${left.length}):\n  ${left.join('\n  ')}\nMerge what you want from each into its file, then delete it.`);
  };

  const changes = plan.filter((step) => ['add', 'update', 'remove', 'overwrite', 'conflict'].includes(step.action));
  if (!changes.length && from === to && recorded) {
    log(`The kit is already that of this CLI (${to}).`);
    pending();
    return;
  }

  log(`Kit ${from ?? '(no version recorded)'} -> ${to}${dryRun ? ' (dry run: nothing is written)' : ''}`);
  if (!base) {
    log(
      'No record of how this kit was installed, so a file that differs from the kit cannot be told from one you changed:\n' +
        "every such file is kept, with the kit's version beside it (--force replaces them instead)."
    );
  }
  for (const [action, title] of UPGRADE_GROUPS) {
    const paths = plan.filter((step) => step.action === action).map((step) => step.path);
    if (!paths.length) continue;
    const note = action === 'conflict' ? `: yours is kept, the kit's is beside it as *${NEW_SUFFIX}` : ':';
    log(`${title} (${paths.length})${note}\n  ${paths.join('\n  ')}`);
  }
  if (!changes.length) log('No file differs from the kit; only the record of the release is brought up to date.');
  if (dryRun) return;

  applyUpgrade(
    ws.root,
    plan.map((step) => (step.action === 'overwrite' ? { ...step, action: 'conflict' } : step)),
    { force }
  );
  log(
    `Kit is now ${to}. Review it with \`git diff\` (and \`git status\` for new files), then commit.` +
      (plan.some((step) => step.action === 'conflict') ? `\nMerge each *${NEW_SUFFIX} file into the file beside it, then delete it.` : '') +
      '\nThen run `aiws sync claude` to regenerate CLAUDE.md and .claude/ from the new agents and skills.'
  );
}

export function sync(target = 'claude') {
  const ws = Workspace.open();
  requireMember(ws, `sync ${target}`);
  const written = getAdapter(target).sync(ws);
  log(`Generated for ${target}:`);
  for (const f of written) log(`  ${f}`);
  const rp = syncReviewproofSkip(ws);
  if (rp) log(`  ${rp.file} (${rp.note})`);
  if (target === 'codex') {
    log(
      ws.runtime.codex?.guard_hook
        ? 'Codex runs the aiws guard hook (.codex/hooks.json) on every shell command and apply_patch.'
        : 'Codex has no guard hook: its sandbox and `aiws check diff-scope` are what checks a run.'
    );
  }
}

// ---------------------------------------------------------------- REQ lifecycle

function findRequirement(ws, req) {
  const dir = ws.abs('requirements');
  const hit = fs.existsSync(dir) ? fs.readdirSync(dir).find((f) => f === `${req}.md` || f.startsWith(`${req}-`)) : null;
  return hit ? `requirements/${hit}` : null;
}

function titleOf(ws, rel, req) {
  const text = readTextIfExists(ws.abs(rel)) ?? '';
  const h = /^#\s+(.+)$/m.exec(text)?.[1]?.trim();
  return h ? h.replace(new RegExp(`^${req}\\s*[-:—]?\\s*`), '') : req;
}

/**
 * The branch the requirement's pull request will go into. --base names it. Otherwise the current branch,
 * unless it is a local branch that tracks nothing while the workspace has a remote: that is a task branch
 * (a worktree tool such as lane checks one out per slot), and a pull request into it would never reach the
 * remote, so the workflow's base branch is taken instead. A workspace without a remote keeps the current
 * branch, as before.
 */
function chooseBase(ws, base) {
  const remote = ws.runtime.pull_request?.remote ?? 'origin';
  if (base !== undefined) {
    const name = String(base);
    if (base === true || !name) throw new AiwsError('--base needs a branch name.');
    if (!G.branchKnown(ws.root, name, remote)) {
      throw new AiwsError(`--base ${name}: no branch ${name} here or on ${remote}. Fetch it first, or pick another.`);
    }
    return name;
  }
  const current = G.currentBranch(ws.root);
  const fallback = ws.baseBranch();
  if (!current || current === fallback || !G.remotes(ws.root).length || G.upstreamOf(ws.root, current)) return current;
  if (!G.branchKnown(ws.root, fallback, remote)) {
    throw new AiwsError(
      `${current} has no upstream, so it is not taken as the base of the pull request, and ${fallback} ` +
        `(base_branch of workflow.yaml) does not exist here either: pass --base BRANCH.`
    );
  }
  log(
    `${current} has no upstream (a local task branch, e.g. a worktree slot): the base is ${fallback}. ` +
      `Pass --base BRANCH to choose another.`
  );
  return fallback;
}

export function newReq(req, { worktree, profile, fromIssue, fromDoc, base, team } = {}) {
  assertReqId(req);
  if (fromIssue !== undefined && fromDoc !== undefined) throw new AiwsError('Use --from-doc or --from-issue, not both.');
  const from = fromIssue !== undefined ? '--from-issue' : fromDoc !== undefined ? '--from-doc' : null;
  if (from && inAiSession()) {
    // requirements/ is written by people only; the same session check as the human-only gate commands
    throw new AiwsError(`${from} writes requirements/, which only a person may do: run it yourself.`, 3);
  }
  let ws = Workspace.open();
  if (team !== undefined) assertTeam(ws, team);
  const roles = requirePermission(ws, fromIssue !== undefined ? 'new.from-issue' : fromDoc !== undefined ? 'new.from-doc' : 'new', {
    team: team ?? null,
  });
  if (profile) ws.useProfile(String(profile)); // fails here, before any branch exists, when the profile is unknown
  if (!G.isRepo(ws.root) || !G.hasCommits(ws.root)) throw new AiwsError('The workspace must be a git repository with at least one commit.');
  let requirement = findRequirement(ws, req);
  if (from) {
    if (requirement) {
      throw new AiwsError(`${requirement} already exists: drop ${from} to start ${req} from it, or pick another id.`);
    }
    if (fromIssue !== undefined) issueViewArgs(fromIssue); // refuses a bad reference before gh runs
  } else if (!requirement) {
    throw new AiwsError(`No requirement file requirements/${req}-*.md found. Write the requirement first, or use --from-issue.`);
  }
  const branch = `aiws/${req}`;
  if (G.branchExists(ws.root, branch)) throw new AiwsError(`Branch ${branch} already exists.`);
  const dirty = G.dirtyFiles(ws.root);
  if (dirty.length) throw new AiwsError(`Working tree is not clean:\n  ${dirty.join('\n  ')}`);
  if (fs.existsSync(statePath(ws, req))) throw new AiwsError(`${req} already exists.`);

  const issue = fromIssue !== undefined ? fetchIssue(fromIssue, { gh: ws.runtime.pull_request?.gh ?? 'gh', cwd: ws.root }) : null;
  const document = fromDoc !== undefined ? readDocument(ws, String(fromDoc)) : null;
  const subs = submodulesToBranch(ws, branch, { worktree });
  if (issue) {
    // committed on the current branch, like a requirement written by hand, before the requirement branch starts
    const { file, text } = requirementFromIssue(req, issue);
    fs.mkdirSync(path.dirname(ws.abs(file)), { recursive: true });
    fs.writeFileSync(ws.abs(file), text);
    G.commit(ws.root, `docs(${req}): requirement from issue ${issueLabel(issue)}\n\nREQ-ID: ${req}\n`, [file]);
    requirement = file;
    log(`${file} written from ${issue.url} and committed on ${G.currentBranch(ws.root)}.`);
  }
  if (document) {
    const { file, text } = requirementFromDoc(req, document, { slugOf: slug });
    fs.mkdirSync(path.dirname(ws.abs(file)), { recursive: true });
    fs.writeFileSync(ws.abs(file), text);
    G.commit(
      ws.root,
      `docs(${req}): requirement from ${document.name}

REQ-ID: ${req}
`,
      [file]
    );
    requirement = file;
    log(`${file} written from ${document.name} and committed on ${G.currentBranch(ws.root)}.`);
  }

  const baseBranch = chooseBase(ws, base);
  const baseCommit = G.head(ws.root);
  if (worktree) {
    const wt = path.resolve(worktree);
    G.git(ws.root, ['worktree', 'add', '-q', '-b', branch, wt]);
    ws = new Workspace(wt);
    if (profile) ws.useProfile(String(profile));
    log(`Worktree created at ${wt}. Run further commands for ${req} from there.`);
    installWorktreeCli(wt);
  } else {
    G.git(ws.root, ['switch', '-q', '-c', branch]);
  }
  for (const [sub, s] of Object.entries(subs)) G.git(path.join(ws.root, sub), ['switch', '-q', '-c', s.branch]);
  const st = {
    req_id: req,
    title: titleOf(ws, requirement, req),
    requirement,
    ...(issue ? { issue: issue.url } : {}),
    ...(document ? { source_doc: { file: document.name, sha256: document.sha256 } } : {}),
    branch,
    base_branch: baseBranch,
    base_commit: baseCommit,
    ...(Object.keys(subs).length ? { submodules: subs } : {}),
    ...(profile ? { profile: String(profile) } : {}),
    ...(team !== undefined ? { team: String(team) } : {}),
    phase: null,
    status: 'running',
    history: [],
    tasks: [],
    feedback: [],
    attempts: {},
    last_failure: {},
  };
  enterPhase(ws, st, ws.workflow.phases[0].id);
  addHistory(st, { phase: 'new', result: 'created', by: currentUser(ws.root) });
  saveState(ws, st);
  G.commit(ws.root, `chore(${req}): start ${st.title}\n\nREQ-ID: ${req}\n`, [ws.workRel(req)]);
  log(
    `${req} created on branch ${branch} (base ${baseBranch} @ ${baseCommit.slice(0, 7)})${profile ? ` on profile ${profile}` : ''}. Next: aiws run ${req}`
  );
  if (roles && team === undefined && Object.keys(roles.cfg.teams).length) {
    warn(`${req} belongs to no team: only project-wide roles apply to it (\`aiws assign ${req} --team <team>\` sets one).`);
  }
  // said now, not at the first run: the run would only stop at its first phase
  for (const p of (ws.workflow.prerequisites ?? []).filter((f) => !fs.existsSync(ws.abs(f)))) {
    warn(`${p} is missing: run \`aiws discover\` before \`aiws run ${req}\`, or the run stops at ${ws.workflow.phases[0].id}.`);
  }
}

/**
 * The submodules a requirement may write in (every checked-out one that is not protected, so not
 * source-legacy/), each with the branch it gets: {path: {branch, base_branch, base_commit}}. Checks
 * everything before anything is created. Not supported: a worktree (its submodules are not checked out)
 * and a submodule that has submodules of its own.
 */
function submodulesToBranch(ws, branch, { worktree }) {
  const isProtected = matcher(ws.policies.protected_paths ?? []);
  const missing = G.gitlinks(ws.root).filter((p) => !fs.existsSync(path.join(ws.root, p, '.git')));
  const subs = G.submodules(ws.root).filter((p) => !isProtected(`${p}/x`));
  if (!subs.length) return {};
  for (const p of missing) warn(`submodule ${p} is not checked out, so ${p}/ is left out (git submodule update --init ${p}).`);
  if (worktree) {
    throw new AiwsError(
      `--worktree does not work with submodules (${subs.join(', ')}): a new worktree has none of them checked out. ` +
        'Run the requirement without --worktree.'
    );
  }
  const out = {};
  for (const sub of subs) {
    const abs = path.join(ws.root, sub);
    const nested = G.gitlinks(abs);
    if (nested.length) {
      throw new AiwsError(`submodule ${sub} has submodules of its own (${nested.join(', ')}); aiws supports one level only.`);
    }
    if (G.branchExists(abs, branch)) throw new AiwsError(`Branch ${branch} already exists in submodule ${sub}.`);
    // the branch it is on, unless an earlier requirement left it there; then the branch .gitmodules
    // names; then the default branch of its origin
    const current = G.currentBranch(abs);
    out[sub] = {
      branch,
      base_branch:
        (current && !current.startsWith('aiws/') ? current : null) ??
        G.gitmodulesBranch(ws.root, sub) ??
        G.remoteDefaultBranch(abs) ??
        'main',
      base_commit: G.head(abs),
    };
  }
  return out;
}

/**
 * A worktree gets its own copy of aiws/adapters/cli but not its node_modules (git-ignored). The guard hook of
 * agents running there starts from that copy, so its dependencies are installed right away.
 */
function installWorktreeCli(wt) {
  const cli = path.join(wt, 'aiws', 'adapters', 'cli');
  if (!fs.existsSync(path.join(cli, 'package.json')) || fs.existsSync(path.join(cli, 'node_modules', 'yaml'))) return;
  const res = runShell('npm ci --omit=dev --no-audit --no-fund', { cwd: cli, timeout: 5 * 60 * 1000 });
  if (res.status === 0) log('Installed the CLI dependencies of the worktree (needed by the guard hook).');
  else log(`Could not install the CLI dependencies of the worktree. Run \`npm ci --omit=dev\` in ${cli} before \`aiws run\`.`);
}

/**
 * `aiws run REQ [--once] [--wait[=MINUTES]]`. With --wait, a run paused by the AI usage limit is started again
 * every MINUTES (default `runtime.yaml -> wait.minutes`, else 15) until it stops for another reason, or until
 * `wait.max_hours` (default 12) have passed; `aiws stop REQ` ends the wait too.
 */
export async function run(req, opts) {
  assertReqId(req);
  const ws = Workspace.open();
  pullBeforeRun(ws, req);
  permit(ws, req, 'run', teamOf(ws, req));
  ws.warnKitVersion();
  const waiting = opts.wait !== undefined && opts.wait !== false;
  const interval = waitInterval(ws, opts.wait);
  const deadline = Date.now() + (Number(ws.runtime.wait?.max_hours) > 0 ? Number(ws.runtime.wait.max_hours) : 12) * 3600 * 1000;
  let st = runReq(ws, req, opts);
  while (st.paused && waiting && Date.now() + interval <= deadline) {
    log(`  waiting ${describeInterval(interval)} for the usage limit to reset (\`aiws stop ${req}\` ends the wait)`);
    await sleep(interval);
    if (Lock.takeStop(ws.root, req)) {
      log(`[${req}] stop requested: the wait ends here. Continue with \`aiws run ${req}\`.`);
      break;
    }
    st = runReq(ws, req, opts);
  }
  printStop(ws, st);
  await notifyStop(ws, st);
  if (st.paused)
    process.exitCode = EXIT_TEMPFAIL; // lets a script tell "retry later" from "waits for a human"
  // a person at the terminal can decide right away, without typing the command
  else if (st.status === 'waiting_human' && opts.menu !== false && interactive()) await gate(req);
}

/** `aiws gate REQ`: the decision that waits, as a menu (approve, reject, answer, open the report, later). */
export async function gate(req) {
  assertReqId(req);
  const ws = Workspace.open();
  return gateMenu(ws, loadState(ws, req), { approve, reject, answer, redesign, report });
}

function waitInterval(ws, flag) {
  const fromEnv = Number(process.env.AIWS_WAIT_SECONDS); // tests
  if (fromEnv > 0) return fromEnv * 1000;
  const minutes = Number(flag) > 0 ? Number(flag) : Number(ws.runtime.wait?.minutes) > 0 ? Number(ws.runtime.wait.minutes) : 15;
  return minutes * 60 * 1000;
}

function describeInterval(ms) {
  return ms >= 60 * 1000 ? `${Math.round(ms / 60000)} min` : `${Math.round(ms / 1000)} s`;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The person is told why the run stopped, through `runtime.yaml -> notify`, when it is configured. */
async function notifyStop(ws, st) {
  const budget = budgetStatus(ws, st);
  const budgetWarning = budget.limit !== null && budget.spent >= BUDGET_WARN_RATIO * budget.limit;
  const event = stopEvent(st, { budgetWarning });
  if (!event) return;
  const message = [`${st.phase} / ${st.status}`, st.reason, budgetWarning ? budgetLine(budget) : null].filter(Boolean).join(' - ');
  const sent = await notify(ws, { event, req: st.req_id, phase: st.phase, status: st.status, message });
  if (sent.length) log(`  notified (${sent.join(', ')})`);
}

function printStop(ws, st) {
  log('');
  log(`${st.req_id}: phase=${st.phase} status=${st.status}`);
  if (st.reason) log(`  ${st.reason}`);
  // a gate is the moment a human can still raise the budget before the next steps reach it
  const budget = budgetStatus(ws, st);
  if (st.status === 'waiting_human' && budget.limit !== null && budget.spent >= BUDGET_WARN_RATIO * budget.limit) {
    const how = atPrGate(ws, st)
      ? `if a later step reaches it, the requirement is blocked until \`aiws resume ${st.req_id} --budget <USD>\`.`
      : `raise it now with \`aiws resume ${st.req_id} --budget <USD>\`, or the requirement is blocked when it is reached.`;
    log(`  ${budgetLine(budget)}. The budget is checked before each step; ${how}`);
  }
}

function atPrGate(ws, st) {
  return ws.phaseDef(st.phase)?.gate === 'pr';
}

const BUDGET_WARN_RATIO = 0.8;

/** "budget: 15.72 of 20.00 USD used (79%)", or null when the requirement has no budget. */
function budgetLine(budget) {
  if (budget.limit === null) return null;
  const percent = Math.round((budget.spent / budget.limit) * 100);
  return `budget: ${budget.spent.toFixed(2)} of ${budget.limit.toFixed(2)} USD used (${percent}%)`;
}

/**
 * `aiws discover [--branch[=NAME]]`: builds aiws/knowledge/. By default the result is committed on the
 * current branch. With --branch it goes to a new branch (default aiws/discover-YYYYMMDD), to be merged
 * through a pull request: the way to use discovery when the base branch is protected.
 */
export function discover({ branch, since } = {}) {
  const ws = Workspace.open();
  requireMember(ws, 'discover');
  let target = null;
  if (branch) {
    preflightAdapters(ws, ['discover']); // fail before creating a branch nobody will use
    if (since) changesSince(ws, since); // and before a revision that does not exist
    const from = G.currentBranch(ws.root);
    target = branch === true ? `aiws/discover-${nowIso().slice(0, 10).replace(/-/g, '')}` : String(branch);
    if (G.branchExists(ws.root, target)) throw new AiwsError(`Branch ${target} already exists. Pass another name: --branch=NAME.`);
    G.git(ws.root, ['switch', '-q', '-c', target]);
    log(`Discovery runs on the new branch ${target} (from ${from}).`);
  }
  const r = runDiscover(ws, { since });
  if (r.unchanged) return;
  if (r.paused) {
    log(
      `Discovery paused by the AI usage limit (${r.paused}). Run \`aiws discover\` again once the limit resets` +
        (target ? `; you are already on ${target}, so without --branch.` : '.')
    );
    process.exitCode = EXIT_TEMPFAIL;
    return;
  }
  if (!r.ok) throw new AiwsError('Discovery failed; see aiws/work/_discover/evidence/runs/.');
  if (target) {
    log(
      `Next: review aiws/knowledge/, push ${target} and open a pull request. Merge it before \`aiws new\`, which needs the knowledge base.`
    );
  }
}

// ---------------------------------------------------------------- status

export function status(req) {
  const ws = Workspace.open();
  ws.warnKitVersion();
  warnNoRights(ws);
  const reqs = req ? [assertReqId(req)] : listReqs(ws);
  const lock = G.isRepo(ws.root) ? Lock.readLock(ws.root) : null;
  if (!reqs.length) {
    log('No REQs on this branch. Create one with `aiws new REQ-001`.');
    const branches = G.git(ws.root, ['branch', '--list', 'aiws/*', '--format=%(refname:short)'], { allowFail: true }).stdout.trim();
    if (branches) log(`AIWS branches:\n  ${branches.split('\n').join('\n  ')}`);
  }
  for (const r of reqs) {
    const st = loadState(ws, r);
    log(`${st.req_id}  ${st.title}`);
    log(`  branch: ${st.branch}   phase: ${st.phase}   status: ${st.status}${st.profile ? `   profile: ${st.profile}` : ''}`);
    const revised = st.revision ? st.history.findLast((h) => h.result === 'revised') : null;
    if (revised) log(`  revision: ${st.revision} (opened by ${revised.by} at ${revised.at}: ${revised.reason}; record ${revised.record})`);
    if (st.reason) log(`  reason: ${st.reason}`);
    const waiting = gateWaiting(ws, st);
    if (waiting) log(`  ${waiting}`);
    if (st.pr_url) log(`  pull request: ${st.pr_url}`);
    for (const [sub, s] of Object.entries(st.submodules ?? {})) {
      if (!s.done) log(`  submodule ${sub}: branch ${s.branch}${s.pr_url ? `, pull request: ${s.pr_url}` : ''}`);
    }
    const stats = runStats(ws, r);
    const usage = statsLine(stats);
    if (usage) log(`  ${usage}`);
    log('  pipeline:');
    for (const line of pipelineText(pipelineSteps(ws.workflow, st, stats))) log(`    ${line}`);
    const budget = budgetLine(budgetStatus(ws, st));
    if (budget) log(`  ${budget}`);
    if (st.tasks.length) {
      log('  tasks:');
      for (const t of st.tasks) {
        const extra = [
          t.commit && `commit ${t.commit.slice(0, 7)}`,
          t.attempts && `attempts ${t.attempts}`,
          t.test_result && `tests ${t.test_result}`,
          t.before_revision && `done before revision ${t.before_revision}, re-check`,
        ]
          .filter(Boolean)
          .join(', ');
        log(`    ${t.id.padEnd(6)} ${t.status.padEnd(8)} ${t.title ?? ''}${extra ? `  (${extra})` : ''}`);
        if (t.last_failure && t.status !== 'done') log(`           last failure: ${t.last_failure.split('\n')[0].slice(0, 160)}`);
      }
    }
    const last = st.history.slice(-3);
    if (last.length) {
      log('  recent:');
      for (const h of last)
        log(
          `    ${h.at} ${h.phase}${h.agent ? '/' + h.agent : ''}${h.task ? '/' + h.task : ''} -> ${h.result}${h.run ? ` (${h.run})` : ''}`
        );
    }
  }
  if (lock) log(`source lock: held by ${lock.req} since ${lock.at}`);
}

/** `aiws stats`: every requirement of aiws/work/ with its runs, time and cost, and the cost of each phase across them. */
export function stats() {
  const ws = Workspace.open();
  warnNoRights(ws);
  log(statsText(workspaceStats(ws)));
}

/** `aiws estimate`: what the finished requirements of this workspace took, as an order of magnitude for the next one. */
export function estimate() {
  const ws = Workspace.open();
  log(estimateText(estimateFromHistory(ws)));
}

/**
 * `aiws drift [REQ...] [--dry-run]`: compares the design of finished requirements with today's code in a
 * read-only agent run (see drift.js). Returns the exit code: 1 when drift is found, 2 when a check failed.
 */
export function drift(reqs, { dryRun = false } = {}) {
  try {
    const ws = Workspace.open();
    ws.warnKitVersion();
    return runDrift(ws, reqs, { dryRun });
  } catch (err) {
    // exit 1 says "drift found" to CI; a check that could not run says 2
    if (err instanceof AiwsError && err.exitCode === 1) err.exitCode = EXIT_DRIFT_ERROR;
    throw err;
  }
}

// ---------------------------------------------------------------- human gates

function gateDef(ws, gate) {
  const def = ws.workflow.phases.find((p) => p.type === 'human_gate' && p.gate === gate);
  if (!def) throw new AiwsError(`No human gate '${gate}' in workflow.yaml`);
  return def;
}

/** roles.yaml: refuses `action` on `req` (null: no requirement) when the person's roles do not allow it. */
function guard(req, action) {
  const ws = Workspace.open();
  return permit(ws, req, action, req ? teamOf(ws, req) : null);
}

/**
 * requirePermission, plus a hint when the refusal comes from a requirement that belongs to no team while the
 * person holds roles in a team: `aiws assign` gives it one.
 */
function permit(ws, req, action, team) {
  try {
    return requirePermission(ws, action, { team });
  } catch (e) {
    if (e instanceof AiwsError && e.exitCode === 3 && req && !team) {
      const cfg = loadRolesFromDisk(ws);
      const email = currentEmail(ws.root);
      if (cfg && email && Object.keys(teamRolesOf(cfg, email)).length) {
        e.message += ` ${req} belongs to no team: \`aiws assign ${req} --team <team>\` gives it one.`;
      }
    }
    throw e;
  }
}

/** The branch of `req` a machine without its state works on: aiws/REQ-x on the remote, or its latest revision. */
function remoteReqBranch(ws, req, remote) {
  const out = G.git(ws.root, ['ls-remote', '--heads', remote, `refs/heads/aiws/${req}`, `refs/heads/aiws/${req}-r*`], {
    allowFail: true,
  }).stdout;
  let best = `aiws/${req}`;
  let bestN = 0;
  for (const line of out.split('\n')) {
    const name = (line.split('\t')[1] ?? '').trim().replace(/^refs\/heads\//, '');
    const m = new RegExp(`^aiws/${req}(?:-r(\\d+))?$`).exec(name);
    const n = m ? (m[1] ? Number(m[1]) : 1) : 0;
    if (n > bestN) [best, bestN] = [name, n];
  }
  return best;
}

/** The team a branch on the remote records for `req` (fetched first); null when it has none or no such branch. */
function remoteTeam(ws, req, remote, branch) {
  if (!fetchBranch(ws, branch, remote)) return null;
  const r = G.git(ws.root, ['show', `${remote}/${branch}:${ws.workRel(req, 'state.yaml')}`], { allowFail: true });
  try {
    return r.status === 0 ? (YAML.parse(r.stdout)?.team ?? null) : null;
  } catch {
    return null;
  }
}

/** Refuses a team that roles.yaml (or a team file) does not declare. */
function assertTeam(ws, team) {
  const cfg = loadRolesFromDisk(ws);
  if (!cfg) throw new AiwsError('--team needs aiws/config/roles.yaml (teams are declared there or in aiws/config/teams/).');
  const known = Object.keys(cfg.teams);
  if (!known.includes(String(team))) {
    throw new AiwsError(`unknown team '${team}': known teams are ${known.join(', ') || '(none)'}.`);
  }
}

/** `aiws assign REQ --team T`: moves a requirement to another team (human-only, permission `assign`). */
export async function assign(req, opts = {}) {
  if (!opts.team || opts.team === true) throw new AiwsError('assign needs the team: --team <team>');
  await requireHuman('assign', req, opts);
  guard(req, 'assign');
  const { ws, st } = openForHuman(req);
  assertTeam(ws, opts.team);
  const from = st.team ?? null;
  const to = String(opts.team);
  if (from === to) return log(`${req} already belongs to team ${to}.`);
  const by = currentUser(ws.root);
  st.team = to;
  addHistory(st, { phase: st.phase, result: 'team_assigned', by, from, to });
  saveState(ws, st);
  G.commit(ws.root, `chore(${req}): team ${from ?? '(none)'} -> ${to}\n\nREQ-ID: ${req}\n`, [ws.workRel(req)], { sign: opts.sign });
  log(`${req} now belongs to team ${to}.`);
}

function openForHuman(req) {
  assertReqId(req);
  const ws = Workspace.open();
  const st = loadState(ws, req);
  assertNotAbandoned(st);
  return { ws, st };
}

function assertAt(st, def) {
  if (st.phase !== def.id) throw new AiwsError(`${st.req_id} is in phase '${st.phase}', not '${def.id}'.`);
}

/**
 * At a gate that needs several people, with a remote: switches to the branch that holds the votes of this gate
 * and brings it up to the remote (the requirement branch at the design gate, the knowledge branch at the PR
 * gate once a first vote created it). Returns the remote to push the vote to, or null.
 */
function syncBeforeVote(req, gate, action) {
  if (gate !== 'design' && gate !== 'pr' && gate !== 'question') return null;
  const ws = Workspace.open();
  let cfg;
  try {
    cfg = loadRolesFromDisk(ws);
  } catch {
    return null; // the permission check reports a broken roles.yaml
  }
  if (!cfg) return null; // roles off: decisions stay local commits, as before
  const remote = remoteFor(ws);
  if (!remote) return null;
  const local = YAML.parse(readTextIfExists(path.join(ws.workDir(req), 'state.yaml')) ?? 'null');
  const reqBranch = local?.branch && !local.branch.endsWith('-knowledge') ? local.branch : remoteReqBranch(ws, req, remote);
  const kBranch = knowledgeBranch(local ?? { req_id: req, branch: reqBranch });
  // the permission first, with the team the requirement records: someone who may not decide stays where they are
  if (action) {
    const team = local
      ? (local.team ?? null)
      : ((gate === 'pr' ? remoteTeam(ws, req, remote, kBranch) : null) ?? remoteTeam(ws, req, remote, reqBranch));
    permit(ws, req, action, team);
  }
  if (gate !== 'pr') pullBranch(ws, reqBranch, remote);
  else if (!pullBranch(ws, kBranch, remote) && !local) pullBranch(ws, reqBranch, remote);
  return remote;
}

/**
 * With roles on and a remote, a decision taken on another machine reaches this one through the remote: before a
 * run, the requirement's branch comes down (fast-forward; switched to when this checkout is elsewhere).
 */
function pullBeforeRun(ws, req) {
  let cfg;
  try {
    cfg = loadRolesFromDisk(ws);
  } catch {
    return; // the permission check reports a broken roles.yaml
  }
  const remote = cfg ? remoteFor(ws) : null;
  if (!remote) return;
  const local = YAML.parse(readTextIfExists(path.join(ws.workDir(req), 'state.yaml')) ?? 'null');
  const branch = local?.branch ?? remoteReqBranch(ws, req, remote);
  // someone who may not run it is not switched to its branch
  permit(ws, req, 'run', local ? (local.team ?? null) : remoteTeam(ws, req, remote, branch));
  const before = G.revParse(ws.root, 'HEAD');
  if (pullBranch(ws, branch, remote) && G.revParse(ws.root, 'HEAD') !== before) log(`  pulled ${remote}/${branch}`);
}

/** Pushes the decision just committed on the current branch to `remote` (rebased once if the remote moved). */
function pushDecision(remote, opts) {
  const ws = Workspace.open();
  pushVote(ws, G.currentBranch(ws.root), remote, { sign: opts.sign });
}

export async function approve(req, gate, opts = {}) {
  await requireHuman(`approve ${gate}`, req, opts);
  // the votes of other machines first: the requirement (and its team) may only be on the remote
  const remote = syncBeforeVote(req, gate, gate === 'design' || gate === 'pr' ? `approve.${gate}` : null);
  if (gate === 'design' || gate === 'pr') guard(req, `approve.${gate}`);
  const once = () => (gate === 'design' ? approveDesign(req, opts) : approvePr(req, opts));
  if (gate !== 'design' && gate !== 'pr') throw new AiwsError(`Unknown gate '${gate}'. Use: design | pr`);
  once();
  if (remote) {
    const ws = Workspace.open();
    pushVote(ws, G.currentBranch(ws.root), remote, { sign: opts.sign });
    // the rebase brought in a vote that, with this one, completes the gate: finish it now
    if (readyToFinish(req, gate)) {
      log('The votes on the remote and yours complete the gate: finishing it.');
      once();
      pushVote(Workspace.open(), G.currentBranch(ws.root), remote, { sign: opts.sign });
    }
  }
}

/** True when the requirement waits at `gate` and every vote it needs is in (votes that arrived through a rebase). */
function readyToFinish(req, gate) {
  const ws = Workspace.open();
  const st = loadState(ws, req);
  const cfg = loadRolesFromDisk(ws);
  const atGate = st.status === 'waiting_human' && ws.workflow.phases.find((p) => p.id === st.phase)?.gate === gate;
  return atGate && gateNeeds(cfg, gate).length > 0 && gateProgress(ws, st, gate, cfg).complete;
}

/**
 * At a gate whose roles.yaml entry needs several roles: checks that the person may cast this vote now and
 * returns it ({ cfg, email, round, role, finalSay, progress, completes }). Null when one approval settles the
 * gate (roles off, or no `gates.<gate>.needs`).
 */
function prepareVote(ws, st, gate, opts) {
  const cfg = loadRolesFromDisk(ws);
  if (opts.final && !cfg) throw new AiwsError('--final needs aiws/config/roles.yaml (a role with final_say).');
  if (!gateNeeds(cfg, gate).length) {
    if (opts.as) throw new AiwsError(`--as needs gates.${gate}.needs in aiws/config/roles.yaml.`);
    return null;
  }
  const email = currentEmail(ws.root);
  const team = st.team ?? null;
  const p = gateProgress(ws, st, gate, cfg);
  // every vote is in but the requirement still waits (two votes completed it together, through a rebase):
  // this approval finishes the gate without a vote of its own
  if (p.complete) return { cfg, email, round: p.round, role: null, finalSay: false, progress: p, completes: true, finish: true };
  const prior = p.votes.find((v) => v.email === email);
  if (prior) {
    throw new AiwsError(
      `${email} already approved this round (as ${prior.role ?? 'final say'}); waiting for: ${missingRoles(ws, st, gate, cfg, p)}.`
    );
  }
  if (opts.final) {
    if (!opts.message || opts.message === true) throw new AiwsError('--final needs the reason: -m "why one approval is enough here"');
    if (!hasFinalSay(cfg, email, team)) {
      throw new AiwsError(
        `'${email}' has no role with the final say for ${team ? `team '${team}'` : 'this workspace'}: drop --final to vote.`,
        3
      );
    }
    return { cfg, email, round: p.round, role: null, finalSay: true, progress: p, completes: true };
  }
  const mine = rolesOf(cfg, email, team);
  let role;
  if (opts.as) {
    if (!p.needs.includes(opts.as)) throw new AiwsError(`'${opts.as}' is not needed at this gate (needs: ${p.needs.join(', ')}).`);
    if (!p.missing.includes(opts.as)) {
      throw new AiwsError(`'${opts.as}' was already approved this round by ${p.votes.find((v) => v.role === opts.as)?.email}.`);
    }
    if (!mine.has(opts.as)) throw new AiwsError(`'${email}' cannot stand for '${opts.as}' (roles: ${[...mine].join(', ') || 'none'}).`, 3);
    role = opts.as;
  } else {
    role = p.missing.find((r) => mine.has(r));
    if (!role) throw new AiwsError(`'${email}' holds none of the roles still missing here: ${missingRoles(ws, st, gate, cfg, p)}.`, 3);
  }
  return { cfg, email, round: p.round, role, finalSay: false, progress: p, completes: p.missing.every((r) => r === role) };
}

/**
 * Commits a decision; when the commit is refused (a hook, signing), puts the requirement back as it was: the
 * new record goes and state.yaml comes back from HEAD, so the same decision can simply be taken again.
 */
function commitOrUndo(ws, req, record, message, paths, opts) {
  try {
    return G.commit(ws.root, message, paths, opts);
  } catch (e) {
    // unstaged first: the refused commit left the new record in the index
    G.git(ws.root, ['reset', '-q', '--', ws.workRel(req)], { allowFail: true });
    if (record && !G.isTracked(ws.root, record)) fs.rmSync(ws.abs(record), { force: true });
    G.git(ws.root, ['checkout', '-q', 'HEAD', '--', ws.workRel(req, 'state.yaml')], { allowFail: true });
    throw e;
  }
}

/** The people whose votes settled a gate: the round's votes, plus this one unless it only finishes the gate. */
function votersOf(vote) {
  return [...vote.progress.votes.map((v) => v.email), ...(vote.finish ? [] : [vote.email])];
}

/** Commits a vote that does not complete its gate yet: only the record, the state stays at the gate. */
function commitPartialVote(ws, st, gate, vote, file, by, opts) {
  commitOrUndo(
    ws,
    st.req_id,
    file,
    `chore(${st.req_id}): ${gate} vote by ${by} as ${vote.role}\n\nREQ-ID: ${st.req_id}\nAIWS-Approval: ${file}\n`,
    [file],
    {
      sign: opts.sign,
    }
  );
  log(`Vote recorded as ${vote.role} (${file}). ${waitingFor(ws, st, gate, vote.cfg)}`);
}

function approveDesign(req, opts) {
  const { ws, st } = openForHuman(req);
  const def = gateDef(ws, 'design');
  assertAt(st, def);
  const vote = prepareVote(ws, st, 'design', opts);
  const by = currentUser(ws.root);
  const artifacts = hashArtifacts(ws, req, def.artifacts);
  const file = vote?.finish
    ? ws.workRel(req, `approvals/${vote.progress.votes.at(-1).name}`)
    : recordApproval(ws, req, {
        gate: 'design',
        decision: 'approved',
        by,
        email: currentEmail(ws.root),
        notes: opts.message,
        artifacts,
        ...(vote ? { round: vote.round, role: vote.role, finalSay: vote.finalSay } : {}),
      });
  if (vote && !vote.completes) return commitPartialVote(ws, st, 'design', vote, file, by, opts);
  const voters = vote ? votersOf(vote) : undefined;
  addHistory(st, { phase: def.id, result: 'approved', by, record: path.basename(file), ...(voters ? { voters } : {}) });
  // a condition of the approval binds the phases that build on the design, not only the record; at a gate with
  // several people each vote's note is one
  const notes = vote
    ? [
        ...vote.progress.votes.filter((v) => v.notes).map((v) => [v.email, v.notes]),
        ...(opts.message && !vote.finish ? [[vote.email, opts.message]] : []),
      ]
    : opts.message
      ? [[by, opts.message]]
      : [];
  for (const [who, note] of notes) {
    const text = `Condition of the design approval, on top of the approved design: ${note}`;
    for (const id of ['planning', 'implementation', 'review']) {
      if (ws.workflow.phases.some((p) => p.id === id)) addFeedback(st, id, `design approval by ${who}`, text);
    }
  }
  enterPhase(ws, st, def.on_approve);
  saveState(ws, st);
  commitOrUndo(ws, req, file, `chore(${req}): design approved by ${by}\n\nREQ-ID: ${req}\nAIWS-Approval: ${file}\n`, [ws.workRel(req)], {
    sign: opts.sign,
  });
  log(`Design approved (${file}). Next: aiws run ${req}`);
}

function approvePr(req, opts) {
  let { ws, st } = openForHuman(req);
  const def = gateDef(ws, 'pr');
  assertAt(st, def);
  const remoteHead = G.revParse(ws.root, `${ws.runtime.pull_request?.remote ?? 'origin'}/${st.branch}`);
  // another approver's machine may know the requirement branch only from the remote
  const branchHead = G.revParse(ws.root, st.branch) ?? remoteHead;
  const base = st.base_branch ?? ws.baseBranch();
  if (!branchHead) throw new AiwsError(`Branch ${st.branch} not found.`);
  // the outside review of the head, before anything is fetched or recorded
  const review = checkReviewGate(ws, st, { branch: st.branch, heads: [branchHead, remoteHead].filter(Boolean) });
  if (review) log(`reviewproof: ${review.detail}`);
  // the ref the merge is checked on and the knowledge branch starts from: the local base, or its remote copy
  let baseRef = base;
  let notUpdated = null;
  if (opts.mergeCheck !== false) {
    // the pull request was merged on the host: bring the local base up to it when that is a fast-forward
    // (a base with local commits of its own is left alone, as are submodules, which are fetched below)
    const remote = ws.runtime.pull_request?.remote ?? 'origin';
    if (G.git(ws.root, ['remote', 'get-url', remote], { allowFail: true }).status === 0) {
      const fetched = G.git(ws.root, ['fetch', '-q', remote, `${base}:${base}`], { allowFail: true });
      if (fetched.status !== 0) {
        // git refuses to fetch into a branch another worktree has checked out (the main clone, when this
        // runs in a worktree slot), and into one with commits of its own. The remote copy still says whether
        // the pull request was merged.
        notUpdated = (fetched.stderr || fetched.stdout).trim().split('\n')[0] || `git fetch exited ${fetched.status}`;
        G.git(ws.root, ['fetch', '-q', remote, base], { allowFail: true });
        const remoteBase = `${remote}/${base}`;
        if (
          G.revParse(ws.root, remoteBase) &&
          !mergedInto(ws.root, branchHead, base, st.base_commit) &&
          mergedInto(ws.root, branchHead, remoteBase, st.base_commit)
        ) {
          baseRef = remoteBase;
          warn(
            `could not update the local ${base} (${notUpdated}): checked the merge against ${remoteBase} instead, ` +
              `and the knowledge branch starts from it. Update ${base} where it is checked out (git pull --ff-only).`
          );
        }
      }
    }
  }
  const merged = opts.mergeCheck === false ? 'not checked' : mergedInto(ws.root, branchHead, baseRef, st.base_commit);
  if (!merged) {
    throw new AiwsError(
      `${st.branch} is not merged into ${base} yet: it is not an ancestor of ${base}, and the files it changed differ on ${base}. ` +
        `Merge the PR first (or pass --no-merge-check); a local ${base} with commits of its own is not updated.` +
        (notUpdated ? ` The local ${base} could not be updated: ${notUpdated}` : '')
    );
  }
  const subMerges = opts.mergeCheck === false ? {} : submodulesMerged(ws, st);
  const dirty = G.dirtyFiles(ws.root);
  if (dirty.length) throw new AiwsError(`Working tree is not clean:\n  ${dirty.join('\n  ')}`);
  for (const sub of Object.keys(st.submodules ?? {})) ensureGitlinkCommit(ws, sub, baseRef);

  // The knowledge update happens on its own branch cut from the merged base. The base itself is never
  // checked out here, so this also works when it is checked out in another worktree.
  // At a PR gate with several people the first vote creates it and the later ones add theirs to it.
  const kBranch = knowledgeBranch(st);
  if (G.currentBranch(ws.root) !== kBranch) {
    if (!G.branchExists(ws.root, kBranch)) G.git(ws.root, ['switch', '-q', '-c', kBranch, baseRef]);
    // only a PR gate with several people adds to an existing knowledge branch (its earlier votes are there)
    else if (gateNeeds(loadRolesFromDisk(ws), 'pr').length) G.git(ws.root, ['switch', '-q', kBranch]);
    else {
      throw new AiwsError(
        `${kBranch} already exists (left from an earlier knowledge update?): merge it or delete it ` +
          `(git branch -D ${kBranch}), then approve again.`
      );
    }
  }
  // `git switch` moves the gitlinks but not the submodules: check out what the merged base records
  for (const sub of Object.keys(st.submodules ?? {})) checkoutGitlink(ws, sub);
  ({ ws, st } = openForHuman(req));
  assertAt(st, def);
  // read on the knowledge branch, where the earlier votes of this round are
  const vote = prepareVote(ws, st, 'pr', opts);
  const by = currentUser(ws.root);
  const file = vote?.finish
    ? ws.workRel(req, `approvals/${vote.progress.votes.at(-1).name}`)
    : recordApproval(ws, req, {
        gate: 'pr',
        decision: 'merged',
        by,
        email: currentEmail(ws.root),
        notes: opts.message,
        ...(vote ? { round: vote.round, role: vote.role, finalSay: vote.finalSay } : {}),
      });
  if (vote && !vote.completes) return commitPartialVote(ws, st, 'pr', vote, file, by, opts);
  for (const [sub, s] of Object.entries(st.submodules ?? {})) {
    s.done = true;
    if (subMerges[sub]) s.merge = subMerges[sub];
  }
  st.code_head = branchHead;
  st.branch = kBranch;
  addHistory(st, {
    phase: def.id,
    result: 'merged',
    by,
    record: path.basename(file),
    head: branchHead.slice(0, 7),
    merge: merged,
    ...(review ? { review: review.line } : {}),
    ...(vote ? { voters: votersOf(vote) } : {}),
  });
  if (def.release_lock) Lock.release(ws.root, req, { force: true });
  enterPhase(ws, st, def.on_approve);
  saveState(ws, st);
  commitOrUndo(
    ws,
    req,
    file,
    `chore(${req}): PR merged, approved by ${by}\n\nREQ-ID: ${req}\nAIWS-Approval: ${file}\n`,
    [ws.workRel(req)],
    {
      sign: opts.sign,
    }
  );
  log(`PR approval recorded (merge: ${merged}). Switched to ${kBranch} for the knowledge update. Next: aiws run ${req}`);
}

/**
 * How a requirement branch reached its base, or null when it has not:
 *  - 'merge commit': the branch head is an ancestor of the base (merge commit or fast-forward);
 *  - 'squash or rebase': the commit ids differ, but every file the requirement changed has the same
 *    content on the base as on the branch head.
 */
export function mergedInto(root, branchHead, base, baseCommit) {
  if (G.isAncestor(root, branchHead, base)) return 'merge commit';
  if (!baseCommit) return null;
  // a gitlink is compared in its submodule (submodulesMerged): its pull request may be merged on its own
  const links = new Set(G.gitlinks(root));
  const files = G.git(root, ['diff', '--name-only', '--no-renames', '-z', baseCommit, branchHead], { allowFail: true })
    .stdout.split('\0')
    .filter((f) => f && !links.has(f));
  if (!files.length) return null;
  const same = G.git(root, ['diff', '--quiet', base, branchHead, '--', ...files], { allowFail: true }).status === 0;
  return same ? 'squash or rebase' : null;
}

/**
 * For each submodule the requirement committed in: how its branch reached its base, checked against the
 * local base branch and against the remote's copy after a fetch. Throws when one is not merged yet.
 */
function submodulesMerged(ws, st) {
  const remote = ws.runtime.pull_request?.remote ?? 'origin';
  const out = {};
  for (const [sub, s] of Object.entries(st.submodules ?? {})) {
    if (s.done) continue;
    const abs = path.join(ws.root, sub);
    const head = G.revParse(abs, s.branch);
    if (!head) throw new AiwsError(`Branch ${s.branch} not found in submodule ${sub}.`);
    if (head === s.base_commit) continue; // the requirement changed nothing there
    G.git(abs, ['fetch', '-q', remote], { allowFail: true });
    const how = [s.base_branch, `${remote}/${s.base_branch}`]
      .filter((b) => G.revParse(abs, b))
      .map((b) => mergedInto(abs, head, b, s.base_commit))
      .find(Boolean);
    if (!how) {
      throw new AiwsError(
        `submodule ${sub}: ${s.branch} is not merged into ${s.base_branch} yet. Merge its pull request first ` +
          `(with a merge commit), then the workspace one (or pass --no-merge-check).`
      );
    }
    out[sub] = how;
  }
  return out;
}

/**
 * Makes sure submodule `sub` has the commit that workspace revision `rev` records (fetching it when needed),
 * so the switch to the merged base can check it out. Throws before anything changed when it cannot.
 */
function ensureGitlinkCommit(ws, sub, rev) {
  const abs = path.join(ws.root, sub);
  const want = G.gitlinkAt(ws.root, rev, sub);
  if (!want || !fs.existsSync(path.join(abs, '.git')) || G.revParse(abs, `${want}^{commit}`)) return;
  G.git(abs, ['fetch', '-q', ws.runtime.pull_request?.remote ?? 'origin'], { allowFail: true });
  if (!G.revParse(abs, `${want}^{commit}`)) {
    throw new AiwsError(
      `submodule ${sub}: ${rev} records commit ${want.slice(0, 7)}, which ${sub} does not have even after a fetch. ` +
        `Push it to the submodule's remote (or fetch it into ${sub}), then approve again.`
    );
  }
}

/** Checks out in submodule `sub` the commit the workspace HEAD records (detached, like `git submodule update`). */
function checkoutGitlink(ws, sub) {
  const abs = path.join(ws.root, sub);
  const want = G.gitlinkAt(ws.root, 'HEAD', sub);
  if (!want || !fs.existsSync(path.join(abs, '.git'))) return;
  if (G.head(abs) === want && !G.currentBranch(abs)) return;
  // detached, as `git submodule update` leaves it: the next requirement must not start on aiws/REQ-xxx
  G.git(abs, ['checkout', '-q', '--detach', want]);
}

/** `aiws stop REQ`: asks a running `aiws run` to stop after its current step. Changes no state. */
export function stop(req) {
  assertReqId(req);
  const ws = Workspace.open();
  requirePermission(ws, 'stop', { team: teamOf(ws, req) });
  Lock.requestStop(ws.root, req);
  log(`Stop requested: ${req} stops after its current step. Continue later with \`aiws run ${req}\`.`);
}

/**
 * Sends a gate back with feedback. At the PR gate `--from-pr` (opts.fromPr: true, or the pull request's URL)
 * adds the review comments of the pull request, after the -m message when both are given.
 */
export async function reject(req, gate, opts = {}) {
  if (opts.fromPr && gate !== 'pr')
    throw new AiwsError(`--from-pr reads the review comments of the pull request: use it with \`aiws reject ${req} pr\`.`);
  if (!opts.message && !opts.fromPr) throw new AiwsError('reject needs feedback: -m "what must change" (at the PR gate also --from-pr)');
  await requireHuman(`reject ${gate}`, req, opts);
  const remote = syncBeforeVote(req, gate, gate === 'design' || gate === 'pr' ? `reject.${gate}` : null);
  if (gate === 'design' || gate === 'pr') guard(req, `reject.${gate}`);
  rejectHere(req, gate, opts);
  if (remote) {
    const ws = Workspace.open();
    pushVote(ws, G.currentBranch(ws.root), remote, { sign: opts.sign });
  }
}

function rejectHere(req, gate, opts) {
  const { ws, st } = openForHuman(req);
  const def = gateDef(ws, gate);
  assertAt(st, def);
  // read before anything is recorded: a pull request without comments stops here
  const fromPr = opts.fromPr ? pullRequestFeedback(ws, st, { url: typeof opts.fromPr === 'string' ? opts.fromPr : null }) : null;
  const feedback = [opts.message, fromPr].filter(Boolean).join('\n\n');
  const by = currentUser(ws.root);
  const target = gate === 'pr' ? def.on_changes_requested : def.on_reject;
  const decision = gate === 'pr' ? 'changes_requested' : 'rejected';
  const artifacts = gate === 'design' ? hashArtifacts(ws, req, def.artifacts) : undefined;
  // at a gate with several people the rejection is named like a vote of the round it ends
  const round = gateNeeds(loadRolesFromDisk(ws), gate).length ? (st.gate_round?.[gate] ?? 0) : undefined;
  const file = recordApproval(ws, req, { gate, decision, by, email: currentEmail(ws.root), notes: feedback, artifacts, round });
  addFeedback(st, target, `${gate} ${decision} by ${by}`, feedback);
  addHistory(st, { phase: def.id, result: decision, by, record: path.basename(file) });
  enterPhase(ws, st, target);
  saveState(ws, st);
  commitOrUndo(
    ws,
    req,
    file,
    `chore(${req}): ${gate} ${decision} by ${by}\n\nREQ-ID: ${req}\nAIWS-Approval: ${file}\n`,
    [ws.workRel(req)],
    {
      sign: opts.sign,
    }
  );
  log(`${gate} ${decision}; feedback recorded for phase '${target}'. Next: aiws run ${req}`);
}

/** Answers blocking questions (analysis) or a developer's design question (keeps the design). */
export async function answer(req, opts = {}) {
  if (!opts.message) throw new AiwsError('answer needs text: -m "..."');
  await requireHuman('answer', req, opts);
  // with roles on and a remote the question came through it, and the answer goes back the same way
  const remote = syncBeforeVote(req, 'question', 'answer');
  guard(req, 'answer');
  answerHere(req, opts);
  if (remote) pushDecision(remote, opts);
}

function answerHere(req, opts) {
  const { ws, st } = openForHuman(req);
  const by = currentUser(ws.root);
  const def = ws.phaseDef(st.phase);
  if (def.type === 'human_gate' && def.gate === 'question') {
    const q = ws.abs(ws.workRel(req, 'questions.md'));
    const heading = ws.language === 'en' ? 'Answer' : 'Trả lời';
    fs.appendFileSync(q, `\n\n## ${heading} (${by}, ${nowIso()})\n\n${opts.message}\n`);
    addFeedback(st, def.on_answer, `answer by ${by}`, opts.message);
    addHistory(st, { phase: def.id, result: 'answered', by });
    enterPhase(ws, st, def.on_answer);
  } else if (st.status === 'waiting_human' && def.type !== 'human_gate') {
    addFeedback(st, st.phase, `answer by ${by}`, opts.message);
    addHistory(st, { phase: st.phase, result: 'answered', by });
    setPhase(st, st.phase, 'running');
  } else {
    throw new AiwsError(`${req} is not waiting for an answer (phase ${st.phase}, status ${st.status}).`);
  }
  saveState(ws, st);
  G.commit(ws.root, `chore(${req}): answered by ${by}\n\nREQ-ID: ${req}\n`, [ws.workRel(req)]);
  log(`Answer recorded. Next: aiws run ${req}`);
}

/** The developer's question shows the design must change: back to design (re-approval required). */
export async function redesign(req, opts = {}) {
  if (!opts.message) throw new AiwsError('redesign needs the reason: -m "..."');
  await requireHuman('redesign', req, opts);
  const remote = syncBeforeVote(req, 'question', 'redesign');
  guard(req, 'redesign');
  redesignHere(req, opts);
  if (remote) pushDecision(remote, opts);
}

function redesignHere(req, opts) {
  const { ws, st } = openForHuman(req);
  const def = ws.phaseDef(st.phase);
  if (!(def.type === 'human_gate' && def.gate === 'question'))
    throw new AiwsError(`${req} is not at a design question (phase ${st.phase}).`);
  const by = currentUser(ws.root);
  addFeedback(st, def.on_design_change, `design change requested by ${by}`, opts.message);
  for (const t of st.tasks) if (t.status === 'running') t.status = 'pending';
  addHistory(st, { phase: def.id, result: 'redesign', by });
  enterPhase(ws, st, def.on_design_change);
  saveState(ws, st);
  G.commit(ws.root, `chore(${req}): design change requested by ${by}\n\nREQ-ID: ${req}\n`, [ws.workRel(req)]);
  log(`Back to ${st.phase}; the new design must be approved again. Next: aiws run ${req}`);
}

// Documents of a requirement that are derived from its text, in the order they are written.
const DERIVED_DOCUMENTS = [
  '01-analysis.md',
  '02-design.md',
  '03-test-spec.md',
  'api-contract.yaml',
  '02-design-review.md',
  '04-plan.yaml',
  '05-review.md',
  'trace.md',
];
const REVISION_DIFF_MAX = 4000;

/**
 * What was derived from the text of the requirement and exists now: the documents of its work folder, the
 * tasks that are done and the pull request. Coarse on purpose: nothing links a line of the requirement to an
 * acceptance criterion (and AC ids are renumbered by a new analysis), so which of them a change touches
 * cannot be told from the data; all of them are listed for a re-check.
 */
function derivedFromRequirement(ws, st) {
  const req = st.req_id;
  return {
    documents: DERIVED_DOCUMENTS.filter((d) => fs.existsSync(ws.abs(ws.workRel(req, d)))),
    tasks: st.tasks.filter((t) => t.status === 'done'),
    pullRequest: st.pr_url ?? null,
  };
}

/**
 * `aiws revise REQ -m REASON`: the text of a requirement whose design was approved (work under way or
 * finished) has changed. A human edits requirements/REQ-*.md first, then runs this. It
 *  - records revision N: who, when, why, and the commit that holds the text the approval covered;
 *  - writes approvals/design-NN.yaml with decision `revised`, so the earlier approval no longer counts
 *    (the same check that catches a design changed after approval) and the design gate applies again;
 *  - sends the requirement back to the first phase with the diff of the text as feedback;
 *  - lists what was derived from the earlier text and needs a re-check.
 * A finished requirement is reopened on a new branch aiws/REQ-rN cut from the base branch.
 */
export async function revise(req, opts = {}) {
  if (!opts.message) throw new AiwsError('revise needs the reason: -m "what changed and why"');
  await requireHuman('revise', req, opts);
  guard(req, 'revise');
  const { ws, st } = openForHuman(req);
  const file = st.requirement;
  const approved = listApprovals(ws, req, 'design').findLast((a) => a.decision === 'approved');
  if (!approved) {
    throw new AiwsError(
      `${req} is still a draft: its design has not been approved, so there is no approval to reopen. ` +
        `Edit ${file} and commit it; \`aiws revise\` is for a requirement that was approved or is finished.`
    );
  }
  const finished = st.status === 'done';
  if (!finished && (st.branch ?? '').endsWith('-knowledge')) {
    throw new AiwsError(`${req} is in its knowledge update. Finish it first (\`aiws run ${req}\`), then revise.`);
  }
  const current = G.currentBranch(ws.root);
  const base = st.base_branch ?? ws.baseBranch();
  const n = (st.revision ?? 1) + 1;
  const branch = finished ? `aiws/${req}-r${n}` : st.branch;
  if (finished) {
    if (current !== base) {
      throw new AiwsError(
        `${req} is finished. Revise it from its base branch ${base}, with its pull requests merged ` +
          `(you are on ${current}): \`git switch ${base}\`.`
      );
    }
    if (Object.keys(st.submodules ?? {}).length) {
      throw new AiwsError(
        `${req} is finished and worked in submodules (${Object.keys(st.submodules).join(', ')}); reopening those is not supported. ` +
          'Write the change as a new requirement.'
      );
    }
    if (G.branchExists(ws.root, branch)) throw new AiwsError(`Branch ${branch} already exists.`);
  } else if (current !== st.branch) {
    throw new AiwsError(`${req} runs on branch ${st.branch} but you are on ${current}. Run \`git switch ${st.branch}\`.`);
  }
  if (!fs.existsSync(ws.abs(file))) throw new AiwsError(`Requirement file ${file} not found.`);
  const isOwn = matcher([file, `${ws.workRel(req)}/**`]);
  const stray = G.dirtyFiles(ws.root).filter((f) => !isOwn(f));
  if (stray.length) {
    throw new AiwsError(`Working tree has changes other than ${file}:\n  ${stray.join('\n  ')}\nCommit, stash or discard them first.`);
  }
  const document = opts.fromDoc !== undefined ? readDocument(ws, String(opts.fromDoc)) : null;
  if (document) {
    // the edited document is the new text; the rest of the revision is the same as for a file edited by hand
    fs.writeFileSync(ws.abs(file), requirementFromDoc(req, document, { file }).text);
    log(`${file} written from ${document.name}.`);
  }

  // the text the approval covered: the requirement file as of the commit that added the approval record
  const recordRel = ws.workRel(req, `approvals/${approved.name}`);
  const approvedIn = G.git(ws.root, ['log', '-1', '--diff-filter=A', '--format=%H', '--', recordRel], { allowFail: true }).stdout.trim();
  if (!approvedIn) throw new AiwsError(`Cannot find the commit of ${recordRel}, so the approved text of ${file} is unknown.`);
  if (G.git(ws.root, ['diff', '--quiet', approvedIn, '--', file], { allowFail: true }).status === 0) {
    throw new AiwsError(
      `${file} is the text that ${approved.name} approved (commit ${approvedIn.slice(0, 7)}). ` +
        `Edit the file first, then run \`aiws revise ${req} -m "..."\`.`
    );
  }
  const diff = G.git(ws.root, ['diff', approvedIn, '--', file], { allowFail: true }).stdout.trim();
  const derived = derivedFromRequirement(ws, st);

  const by = currentUser(ws.root);
  const from = st.phase;
  if (finished) {
    G.git(ws.root, ['switch', '-q', '-c', branch]);
    st.branch = branch;
    st.base_branch = base;
    st.base_commit = G.head(ws.root);
    delete st.pr_url;
    delete st.code_head;
  }
  const record = recordApproval(ws, req, {
    gate: 'design',
    decision: 'revised',
    by,
    notes: opts.message,
    extra: { revision: n, supersedes: approved.name, requirement: { file, approved_in: approvedIn } },
  });
  st.revision = n;
  if (document) st.source_doc = { file: document.name, sha256: document.sha256 };
  for (const t of st.tasks) {
    if (t.status === 'running') t.status = 'pending';
    else if (t.status === 'done') t.before_revision = n;
  }
  st.attempts = {};
  st.last_failure = {};
  for (const k of ['blocked_by', 'paused', 'interrupted', 'rounds', 'last_review']) delete st[k];

  const shown = diff.length > REVISION_DIFF_MAX ? `${diff.slice(0, REVISION_DIFF_MAX)}\n... (cut; read ${file} in full)` : diff;
  const what = [
    `Revision ${n} of the requirement, opened by ${by}: ${opts.message}`,
    `${file} changed after the design approval ${approved.name}. The change, against the approved text:`,
    '```diff',
    shown,
    '```',
  ].join('\n');
  const first = ws.workflow.phases[0].id;
  const ask = {
    [first]: 'Bring the analysis in line with the new text; keep what the change does not touch.',
    design:
      'Bring the design, the API contract and the test spec in line with the revised requirement and its analysis; ' +
      'keep what the change does not touch.',
    planning:
      'Tasks done before this revision were built for the earlier text: keep those the new design leaves as they are, ' +
      'and add tasks (new ids) for what changed.',
  };
  for (const [phase, text] of Object.entries(ask)) {
    if (ws.workflow.phases.some((p) => p.id === phase)) addFeedback(st, phase, `requirement revised by ${by}`, `${what}\n${text}`);
  }
  addHistory(st, {
    phase: from,
    result: 'revised',
    by,
    revision: n,
    reason: opts.message,
    record: path.basename(record),
    supersedes: approved.name,
    approved_text: `${approvedIn}:${file}`,
    recheck: {
      documents: derived.documents,
      tasks: derived.tasks.map((t) => t.id),
      ...(derived.pullRequest ? { pull_request: derived.pullRequest } : {}),
    },
    ...(finished ? { branch } : {}),
  });
  enterPhase(ws, st, first);
  saveState(ws, st);
  G.commit(
    ws.root,
    `chore(${req}): requirement revised by ${by} (revision ${n})\n\nREQ-ID: ${req}\nAIWS-Approval: ${record}\n`,
    [ws.workRel(req), file],
    { sign: opts.sign }
  );

  const short = approvedIn.slice(0, 7);
  log(`${req} revision ${n} opened by ${by} (${record}). The approval ${approved.name} covered the earlier text and no longer counts.`);
  log(`  earlier text: git show ${short}:${file}`);
  log(`  what changed: git diff ${short} HEAD -- ${file}`);
  if (finished) log(`  reopened on the new branch ${branch} (from ${base} @ ${st.base_commit.slice(0, 7)})`);
  log('Derived from the earlier text, to re-check. aiws keeps no link from a line of the requirement to an');
  log('acceptance criterion, so it cannot tell which of these the change touches; all of them are listed:');
  if (derived.documents.length) log(`  documents: ${derived.documents.join(', ')}`);
  for (const t of derived.tasks) {
    const extra = [t.commit && `commit ${t.commit.slice(0, 7)}`, t.tests?.length && `tests ${t.tests.join(', ')}`]
      .filter(Boolean)
      .join(', ');
    log(`  task ${t.id} (done) ${t.title ?? ''}${extra ? `  (${extra})` : ''}`);
  }
  if (derived.pullRequest) log(`  pull request: ${derived.pullRequest}`);
  if (finished) log('  the code merged for the earlier text');
  log(`Next: aiws run ${req} (analysis and design run again; the new design needs \`aiws approve ${req} design\`)`);
}

/**
 * A human drops a requirement that will not be finished (stuck, or no longer wanted). The decision and its
 * reason are recorded and committed, the source lock it holds is released so the next requirement can
 * write, and its branch and work folder are kept for the record. Nothing runs it again.
 */
export async function abandon(req, opts = {}) {
  if (!opts.message) throw new AiwsError('abandon needs the reason: -m "..."');
  await requireHuman('abandon', req, opts);
  guard(req, 'abandon');
  const { ws, st } = openForHuman(req);
  if (st.status === 'done') throw new AiwsError(`${req} is done; there is nothing to abandon.`);
  const by = currentUser(ws.root);
  const phase = st.phase;
  for (const t of st.tasks) if (t.status === 'running') t.status = 'pending';
  delete st.blocked_by;
  delete st.paused;
  addHistory(st, { phase, result: 'abandoned', by, reason: opts.message });
  setPhase(st, phase, 'abandoned', `abandoned by ${by}: ${opts.message}`);
  saveState(ws, st);
  if (Lock.readLock(ws.root)?.req === req) Lock.release(ws.root, req);
  G.commit(ws.root, `chore(${req}): abandoned by ${by}\n\nREQ-ID: ${req}\n`, [ws.workRel(req)]);
  log(`${req} abandoned in phase ${phase}. Its branch and aiws/work/${req} are kept; nothing will run it again.`);
}

export async function resume(req, opts = {}) {
  await requireHuman('resume', req, opts);
  guard(req, 'resume');
  const { ws, st } = openForHuman(req);
  const by = currentUser(ws.root);
  if (st.status !== 'blocked') {
    // Not blocked: at a human gate no run is active, so the budget can be raised ahead of time. Nothing else changes.
    if (st.status !== 'waiting_human') throw new AiwsError(`${req} is not blocked (status ${st.status}).`);
    if (opts.budget === undefined) {
      throw new AiwsError(`${req} is not blocked (status ${st.status}). To raise its budget now, pass --budget <USD>.`);
    }
    if (atPrGate(ws, st)) {
      // the change is a commit on the requirement branch, and that branch must stay exactly what the pull request merged
      throw new AiwsError(
        `${req} waits for its pull request, so its branch cannot take a budget commit now. Approve the PR first; ` +
          `if a later step reaches the budget, \`aiws resume ${req} --budget <USD>\` raises it then.`
      );
    }
    const spent = raiseBudget(ws, st, opts.budget);
    addHistory(st, { phase: st.phase, result: 'budget_set', by, budget_usd: st.budget_usd });
    saveState(ws, st);
    G.commit(ws.root, `chore(${req}): budget set to ${st.budget_usd.toFixed(2)} USD by ${by}\n\nREQ-ID: ${req}\n`, [ws.workRel(req)]);
    log(`Budget of ${req} is now ${st.budget_usd.toFixed(2)} USD (spent ${spent.toFixed(2)}). It still waits at ${st.phase}.`);
    return;
  }
  for (const k of Object.keys(st.attempts)) if (k.startsWith(`${st.phase}:`)) delete st.attempts[k];
  for (const t of st.tasks) {
    if (t.status === 'blocked') {
      t.status = 'running';
      t.attempts = 0;
    }
  }
  // Only a human raises the budget: explicitly with --budget, or by one more configured budget
  // (counted from what is already spent) when the block was a budget block.
  let budgetNote = '';
  if (opts.budget !== undefined || st.blocked_by === 'budget') {
    const spent = raiseBudget(ws, st, opts.budget);
    budgetNote = ` Budget is now ${st.budget_usd.toFixed(2)} USD (spent ${spent.toFixed(2)}).`;
  }
  delete st.blocked_by;
  if (opts.message) addFeedback(st, st.phase, `resume note by ${by}`, opts.message);
  addHistory(st, { phase: st.phase, result: 'resumed', by, ...(st.budget_usd ? { budget_usd: st.budget_usd } : {}) });
  setPhase(st, st.phase, 'running');
  saveState(ws, st);
  log(`${req} resumed at ${st.phase}.${budgetNote} Next: aiws run ${req}`);
}

/**
 * Sets `st.budget_usd` to `value` USD, or without a value to one more configured budget on top of what is
 * spent. The new limit must be above what is already spent. Returns the amount spent.
 */
function raiseBudget(ws, st, value) {
  const b = budgetStatus(ws, st);
  const limit = value !== undefined ? Number(value) : b.spent + (b.configured ?? b.limit ?? 0);
  if (!(limit > b.spent)) {
    throw new AiwsError(`--budget must be a number of USD above what is already spent (${b.spent.toFixed(2)}).`);
  }
  st.budget_usd = Math.round(limit * 100) / 100;
  return b.spent;
}

export async function unlock(opts = {}) {
  await requireHuman('unlock', 'UNLOCK', opts);
  guard(null, 'unlock');
  const ws = Workspace.open();
  const cur = Lock.readLock(ws.root);
  if (!cur) return log('No source lock held.');
  Lock.release(ws.root, cur.req, { force: true });
  log(`Released source lock held by ${cur.req}.`);
}

// ---------------------------------------------------------------- inspection / checks

export function prompt(req, phase, { task } = {}) {
  assertReqId(req);
  const ws = Workspace.open();
  const st = loadState(ws, req);
  const def = ws.phaseDef(phase);
  const steps = def.steps ?? [{ agent: def.agent, contract: def.contract }];
  const step = steps.find((s) => s.agent) ?? steps[0];
  const t = task ? st.tasks.find((x) => x.id === task) : null;
  if (task && !t) throw new AiwsError(`Task ${task} not found in ${req}.`);
  process.stdout.write(buildPrompt(ws, st, { phase, agentId: step.agent, contract: ws.contract(step.contract), task: t }));
}

/** `aiws report REQ [--out FILE]`: one HTML page of the requirement (status, trace, tasks, approvals, runs, cost, documents). */
export function report(req, { out } = {}) {
  assertReqId(req);
  const ws = Workspace.open();
  warnNoRights(ws);
  const st = loadState(ws, req);
  const html = renderHtml(buildReport(ws, st));
  const file = out ? path.resolve(out) : path.join(ws.workDir(req), 'report.html');
  // a generated view: kept out of commits and of the clean-tree checks of the gates
  if (!out) G.excludeLocally(ws.root, '/aiws/work/*/report.html');
  writeText(file, html);
  log(`Report written: ${file}`);
  return file;
}

/**
 * `aiws board [--out FILE]`: one read-only HTML page over every requirement of aiws/work/ (default
 * aiws/work/board.html), with each requirement's report written fresh beside it so the links work.
 * `aiws board --serve [--port N]`: the same page served on 127.0.0.1, rendered again on every request.
 */
export async function board({ out, serve, port, thisCheckout = false, mine = false } = {}) {
  const otherWorktrees = !thisCheckout;
  const ws = Workspace.open();
  ws.warnKitVersion();
  warnNoRights(ws);
  const only = mine ? mineFilter(ws) : null;
  if (serve) {
    if (out !== undefined) throw new AiwsError('--out writes the board to a file; --serve serves it instead. Use one of them.');
    const n = port === undefined ? DEFAULT_PORT : Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) throw new AiwsError(`Invalid port '${port}': pass a number from 1 to 65535.`);
    const server = boardServer(ws.root, { otherWorktrees, only });
    try {
      await listenBoard(server, n);
    } catch (e) {
      if (e?.code === 'EADDRINUSE') {
        throw new AiwsError(
          `Port ${n} is in use (another \`aiws board --serve\`?). Pass another one: --port ${n === 65535 ? n - 1 : n + 1}.`
        );
      }
      throw new AiwsError(`Cannot listen on 127.0.0.1:${n}: ${e?.message ?? e}`);
    }
    log(`Board at http://127.0.0.1:${n}/ (this computer only, read-only, refreshes every 10 s). Ctrl+C stops it.`);
    return server;
  }
  if (port !== undefined) throw new AiwsError('--port goes with --serve.');
  const file = out ? path.resolve(out) : path.join(ws.aiwsDir, 'work', 'board.html');
  const data = buildBoard(ws, { otherWorktrees, only });
  // generated views: kept out of commits and of the clean-tree checks of the gates, like `aiws report`
  if (G.isRepo(ws.root)) {
    if (!out) G.excludeLocally(ws.root, '/aiws/work/board.html');
    G.excludeLocally(ws.root, '/aiws/work/*/report.html');
  }
  const links = {};
  const linkTo = (target) => {
    const rel = path.relative(path.dirname(file), target);
    return path.isAbsolute(rel) ? pathToFileURL(target).href : encodeURI(rel.split(path.sep).join('/'));
  };
  for (const r of data.rows.filter((x) => x.state !== 'error')) {
    if (!r.worktree.here) {
      // another worktree is only read: its report is linked when it has one, never written
      const theirs = path.join(r.worktree.root, 'aiws', 'work', r.req, 'report.html');
      if (fs.existsSync(theirs)) links[r.req] = linkTo(theirs);
      continue;
    }
    const target = path.join(ws.workDir(r.req), 'report.html');
    try {
      writeText(target, renderHtml(buildReport(ws, loadState(ws, r.req))));
    } catch {
      continue; // the board still lists it, without a link
    }
    links[r.req] = linkTo(target);
  }
  writeText(file, renderBoard(data, { reportHref: (req) => links[req] ?? null }));
  for (const note of data.notes) log(`  ${note}`);
  const others = data.worktrees ? `, ${data.worktrees} other worktree(s) read` : '';
  log(`Board written: ${file} (${data.rows.length} requirement(s)${others}; reports refreshed beside them)`);
  if (only) {
    // requirements this machine knows only from the remote (another person ran them up to a gate)
    const remote = remoteWaitingLines(ws, loadRolesFromDisk(ws), currentEmail(ws.root), { otherWorktrees });
    if (!data.rows.length && !remote.length) log('Nothing waits on you.');
    for (const r of data.rows) log(`  ${r.req}  ${r.kept}  -> aiws gate ${r.req}`);
    for (const line of remote) log(line);
  }
  return file;
}

/** `aiws board --mine`: keeps the requirements waiting on the current git email (any waiting one, roles off). */
function mineFilter(ws) {
  const cfg = loadRolesFromDisk(ws);
  const email = currentEmail(ws.root);
  return (rws, st) => waitingOn(rws, st, cfg, email);
}

/** Read-only commands still run for a person without rights, with a one-line warning (roles.yaml on). */
function warnNoRights(ws) {
  const w = noRightsWarning(ws);
  if (w) warn(w);
}

/**
 * `aiws join [--email E]`: a new member's first command. Sets the git email of this repository when given,
 * records the email as joined on this machine (the git common dir, shared by every worktree) and shows
 * what `aiws whoami` shows. Until then, roles.yaml refuses every command that changes something.
 */
export function join({ email } = {}) {
  if (inAiSession()) throw new AiwsError("'join' is a human-only command and refuses to run inside an AI session.", 3);
  const ws = Workspace.open();
  const given = email === undefined ? null : String(email).trim();
  if (given !== null && !/^[^\s@<>]+@[^\s@<>]+$/.test(given)) {
    throw new AiwsError(`'${given}' is not an email address: aiws join --email you@company.com`);
  }
  if (given) {
    G.git(ws.root, ['config', 'user.email', given]);
    log(`git email of this repository set to ${given}.`);
  }
  const cfg = loadRolesFromDisk(ws);
  if (!cfg) return log('Roles are off (no aiws/config/roles.yaml): nothing to join, every command is open to everyone.');
  const who = given ? given.toLowerCase() : currentEmail(ws.root);
  if (!who) throw new AiwsError('git has no email for you: run `aiws join --email you@company.com`.');
  if (!G.isRepo(ws.root)) throw new AiwsError('aiws join records who joined in the git repository: run it inside one.');
  recordJoined(ws.root, who);
  log(`Joined as ${who}.`);
  for (const line of whoamiLines(ws, who)) log(line);
}

/** `aiws whoami`: the git email, whether it joined, its roles per team, what it may run and what waits on it. */
export function whoami() {
  const ws = Workspace.open();
  for (const line of whoamiLines(ws)) log(line);
}

/**
 * `aiws remind [--older-than HOURS] [--dry-run]`: lists the requirements that have waited for a person (a gate,
 * a question, a block) longer than HOURS and sends each through `runtime.yaml -> notify` as the event
 * `reminder`. Writes nothing in the workspace. Returns the exit code: 1 when something waited that long.
 */
export async function remind({ olderThan, dryRun = false, thisCheckout = false } = {}) {
  const given = olderThan === undefined ? String(DEFAULT_HOURS) : olderThan === true ? '' : String(olderThan).trim();
  const hours = given === '' ? NaN : Number(given);
  if (!Number.isFinite(hours) || hours < 0) {
    throw new AiwsError(`--older-than takes a number of hours (0 or more), not '${given}'.`);
  }
  const ws = Workspace.open();
  ws.warnKitVersion();
  const { rows, younger, notes } = overdue(ws, { hours, otherWorktrees: !thisCheckout });
  for (const note of notes) log(`  ${note}`);
  if (!rows.length) {
    const less = younger ? ` (${younger} ${younger === 1 ? 'waits' : 'wait'} for less)` : '';
    log(`Nothing waits for a person longer than ${hours} h${less}.`);
    return 0;
  }
  log(`${rows.length} requirement(s) wait for a person longer than ${hours} h:`);
  for (const r of rows) log(reminderLine(r));
  if (dryRun) log('--dry-run: nothing sent.');
  else if (!hasChannel(ws)) log('nothing sent: runtime.yaml has no notify command or webhook.');
  else {
    for (const r of rows) {
      const message = reminderMessage(r);
      const sent = await notify(ws, { event: 'reminder', req: r.req, phase: r.phase, status: r.status, message, always: true });
      log(`  ${r.req}: ${sent.length ? `reminded (${sent.join(', ')})` : 'not sent'}`);
    }
  }
  return 1;
}

export function trace(req, { write = true } = {}) {
  assertReqId(req);
  const ws = Workspace.open();
  warnNoRights(ws);
  const st = loadState(ws, req);
  const tr = buildTrace(ws, st);
  const md = traceMarkdown(req, tr);
  if (write) writeText(path.join(ws.workDir(req), 'trace.md'), md);
  process.stdout.write(md);
  if (tr.problems.length) process.exitCode = 1;
}

/** `aiws check diff-scope --req R [--phase P] [--task T] [--base REV]`: CI-friendly scope verification. */
export function checkDiffScope({ req, phase, task, base }) {
  const ws = Workspace.open();
  assertReqId(req);
  const st = loadState(ws, req);
  const ph = phase ?? st.phase;
  const t = task ? st.tasks.find((x) => x.id === task) : null;
  const rev = base ?? t?.base ?? 'HEAD';
  const snap = { head: G.revParse(ws.root, rev) ?? rev, dirty: {} };
  const files = DS.changedByRun(ws.root, snap);
  const allowed = [...writeScope(ws.policies, ph, { req, task: t }), ...orchestratorPaths(req)];
  const { violations } = classify(files, { allowed, protectedPaths: ws.policies.protected_paths });
  if (violations.length) {
    log(`diff-scope FAILED for ${req} ${ph}${t ? ' ' + t.id : ''}:`);
    for (const v of violations) log(`  ${v}`);
    process.exitCode = 1;
  } else log(`diff-scope ok (${files.length} changed file(s) within scope)`);
}

/** `aiws check commit-trailer --req R [--range A..B]`: every non-orchestrator commit touching source must carry trailers. */
export function checkCommitTrailers({ req, range }) {
  const ws = Workspace.open();
  assertReqId(req);
  const st = loadState(ws, req);
  const r = range ?? `${st.base_commit}..HEAD`;
  const commits = G.commitsWithTrailers(ws.root, r, null);
  const isSource = matcher(ws.policies.source_paths ?? []);
  const bad = [];
  for (const c of commits) {
    const touchesSource = G.filesInCommit(ws.root, c.sha).some((f) => isSource(f));
    if (!touchesSource) continue;
    if (c.trailers['REQ-ID'] !== req || !c.trailers.Task) bad.push(`${c.sha.slice(0, 7)} ${c.body.split('\n')[0]}`);
  }
  if (bad.length) {
    log('Commits touching source without REQ-ID/Task trailers:');
    bad.forEach((b) => log(`  ${b}`));
    process.exitCode = 1;
  } else log(`commit trailers ok (${commits.length} commit(s) checked)`);
}

/** `aiws check approvals --req R`: approval files must be added by signed commits (when policy requires). */
export function checkApprovals({ req, base }) {
  const ws = Workspace.open();
  assertReqId(req);
  const requireSigned = ws.policies.approvals?.require_signed ?? false;
  const out = G.git(ws.root, ['log', '--format=%H %G? %an', '--', ws.workRel(req, 'approvals')], { allowFail: true }).stdout.trim();
  const bad = [];
  for (const line of out ? out.split('\n') : []) {
    const [sha, sig, ...who] = line.split(' ');
    if (requireSigned && !['G', 'U'].includes(sig)) bad.push(`${sha.slice(0, 7)} by ${who.join(' ')} is not signed (status ${sig})`);
  }
  const st = loadState(ws, req);
  // roles come from the base branch: a branch under review cannot grant itself a role. CI names the base of the
  // pull request (--base); one that does not resolve fails rather than turning the role checks off.
  let baseRev = null;
  if (base && base !== true) {
    if (G.revParse(ws.root, base)) baseRev = base;
    else bad.push(`the base '${base}' does not resolve: fetch it (actions/checkout with fetch-depth: 0) or pass another --base`);
  } else {
    baseRev = checkBaseRev(ws, st);
    const target = process.env.GITHUB_BASE_REF || process.env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME;
    if (target && !baseRev) {
      bad.push(`the target of the pull request '${target}' does not resolve: fetch it (actions/checkout with fetch-depth: 0)`);
    }
  }
  const cfg = baseRev ? loadRolesAtRev(ws.root, baseRev) : null;
  const def = ws.workflow.phases.find((p) => p.gate === 'design');
  if (def && gatePassed(ws, st, 'design')) {
    const ap = designApprovalStatus(ws, req, def.artifacts, cfg ? { st, cfg } : {});
    if (!ap.valid) {
      const p = cfg && gateNeeds(cfg, 'design').length ? gateProgress(ws, st, 'design', cfg) : null;
      bad.push(
        p && !p.complete
          ? `design gate: round ${p.round} is missing ${p.missing.join(', ')} (needed on ${baseRev})`
          : `design approval invalid: ${ap.reason}`
      );
    }
  }
  if (cfg) bad.push(...checkVoteRoles(ws, st, cfg, baseRev));
  if (bad.length) {
    bad.forEach((b) => log(b));
    process.exitCode = 1;
  } else {
    log(`approvals ok (${listApprovals(ws, req, 'design').length} design record(s))${cfg ? `; roles checked against ${baseRev}` : ''}`);
  }
}

/** The base the roles are read from without --base: <remote>/<base branch> when known, else the local base branch. */
function checkBaseRev(ws, st) {
  // on CI the target of the pull request comes from the host, never from the state.yaml the branch carries
  // (a workflow written before --base existed still checks against the real base)
  const target = process.env.GITHUB_BASE_REF || process.env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME;
  const branch = target || st.base_branch || ws.baseBranch();
  const remote = `${ws.runtime.pull_request?.remote ?? 'origin'}/${branch}`;
  if (G.revParse(ws.root, remote)) return remote;
  return G.revParse(ws.root, branch) ? branch : null;
}

/** True when the requirement went past the phase of `gate` (or is done). */
function gatePassed(ws, st, gate) {
  if (st.status === 'done') return true;
  const phases = ws.workflow.phases.map((p) => p.id);
  const at = phases.indexOf(ws.workflow.phases.find((p) => p.gate === gate)?.id);
  const now = phases.indexOf(st.phase);
  return at >= 0 && now > at;
}

/** Repo paths of the files under `dir` that commits of `range` touched with `filter` (A, M or D), and the author. */
function touched(ws, range, dir, filter) {
  const out = G.git(ws.root, ['log', '--reverse', `--diff-filter=${filter}`, '--format=%x00%ae', '--name-only', range, '--', dir], {
    allowFail: true,
  }).stdout;
  const files = new Map(); // repo path -> author email of the oldest commit that touched it so
  for (const chunk of out.split('\0').filter((c) => c.trim())) {
    const [author, ...names] = chunk.split('\n').map((l) => l.trim());
    for (const f of names.filter(Boolean)) if (!files.has(f)) files.set(f, author.toLowerCase());
  }
  return files;
}

/**
 * The approval records and the team of a requirement on the branch under review, against the roles of the base:
 *  - records are only ever added: one changed or removed on the branch fails;
 *  - each added record was committed by the email it records, and that person may take the decision it records
 *    (approve.<gate> and the role it counts for or the final say; reject.<gate>; revise) for the team;
 *  - a vote at a gate that needs roles names its role (a record without one would count as an old approval);
 *  - a team change in state.yaml was committed by someone allowed to assign;
 *  - the PR gate, once passed, has every role it needs (the design gate is checked by the caller).
 */
function checkVoteRoles(ws, st, cfg, baseRev) {
  const bad = [];
  const req = st.req_id;
  const team = st.team ?? null;
  const where = `${team ? ` for team '${team}'` : ''} on ${baseRev}`;
  const from = G.git(ws.root, ['merge-base', baseRev, 'HEAD'], { allowFail: true }).stdout.trim();
  const range = from ? `${from}..HEAD` : 'HEAD';
  const dir = ws.workRel(req, 'approvals');
  for (const [file, author] of touched(ws, range, dir, 'M')) bad.push(`${path.basename(file)}: changed after it was added (by ${author})`);
  for (const [file, author] of touched(ws, range, dir, 'D')) bad.push(`${path.basename(file)}: removed after it was added (by ${author})`);
  for (const [file, author] of touched(ws, range, dir, 'A')) {
    const rec = YAML.parse(readTextIfExists(ws.abs(file)) ?? 'null');
    if (!rec) continue; // removed again (reported above)
    const name = path.basename(file);
    const email = String(rec.email ?? '').toLowerCase();
    if (!email) {
      bad.push(`${name}: no email (with roles.yaml on ${baseRev}, every record added names its person)`);
      continue;
    }
    if (email !== author) bad.push(`${name}: committed by ${author} but records ${email}`);
    const gate = rec.gate;
    const action =
      rec.decision === 'approved' || rec.decision === 'merged'
        ? `approve.${gate}`
        : rec.decision === 'rejected' || rec.decision === 'changes_requested'
          ? `reject.${gate}`
          : rec.decision === 'revised'
            ? 'revise'
            : null;
    if (!action) {
      bad.push(`${name}: unknown decision '${rec.decision}'`);
      continue;
    }
    if (!can(cfg, email, team, action)) bad.push(`${name}: ${email} may not run '${action}'${where}`);
    if (!action.startsWith('approve.')) continue;
    if (rec.final_say) {
      if (!hasFinalSay(cfg, email, team)) bad.push(`${name}: ${email} has no role with the final say${where}`);
    } else if (rec.role) {
      if (!rolesOf(cfg, email, team).has(rec.role)) bad.push(`${name}: ${email} does not hold '${rec.role}'${where}`);
    } else if (gateNeeds(cfg, gate).length) {
      bad.push(`${name}: a vote at the ${gate} gate, which needs roles on ${baseRev}, names no role (approve again)`);
    }
  }
  // the team: each change on the branch is an `aiws assign` by someone allowed to assign
  const stateRel = ws.workRel(req, 'state.yaml');
  const teamAt = (rev) => {
    const r = G.git(ws.root, ['show', `${rev}:${stateRel}`], { allowFail: true });
    if (r.status !== 0) return { exists: false, team: null };
    try {
      return { exists: true, team: YAML.parse(r.stdout)?.team ?? null };
    } catch {
      return { exists: true, team: null };
    }
  };
  const commits = G.git(ws.root, ['log', '--reverse', '--format=%H %ae', range, '--', stateRel], { allowFail: true })
    .stdout.split('\n')
    .filter(Boolean);
  for (const line of commits) {
    const [sha, rawAuthor] = line.split(' ');
    const author = String(rawAuthor ?? '').toLowerCase();
    const before = teamAt(`${sha}^`);
    const now = teamAt(sha);
    if (!before.exists || before.team === now.team) continue;
    if (!can(cfg, author, before.team, 'assign')) {
      bad.push(
        `state.yaml: team changed from ${before.team ?? '(none)'} to ${now.team ?? '(none)'} by ${author}, ` +
          `who may not run 'assign' (commit ${sha.slice(0, 7)})`
      );
    }
  }
  // the PR gate once passed: every role it needs on the base
  if (gatePassed(ws, st, 'pr') && gateNeeds(cfg, 'pr').length) {
    const p = gateProgress(ws, st, 'pr', cfg);
    if (!p.complete) bad.push(`pr gate: round ${p.round} is missing ${p.missing.join(', ')} (needed${where})`);
  }
  return bad;
}

/** `aiws check roles`: validates aiws/config/roles.yaml and the team files. */
export function checkRolesCmd() {
  const ws = Workspace.open();
  let cfg;
  try {
    cfg = loadRolesFromDisk(ws);
  } catch (e) {
    if (!(e instanceof AiwsError)) throw e;
    log(e.message);
    process.exitCode = 1;
    return;
  }
  if (!cfg) return log('roles: off (no aiws/config/roles.yaml)');
  const teams = Object.keys(cfg.teams).length;
  log(`roles ok (${Object.keys(cfg.roles).length} roles, ${teams} team${teams === 1 ? '' : 's'})`);
}

/** `aiws check api-contract --req R`: lints the contract and compares it with the backend's OpenAPI document. */
export function checkApiContractCmd({ req }) {
  const ws = Workspace.open();
  assertReqId(req);
  const { problems, notes } = checkApiContract(ws, req);
  // the optional checks of the code the review runs too (commands.api_contract_be / _fe)
  for (const key of ['api_contract_be', 'api_contract_fe']) {
    const r = runContractCommand(ws, req, key);
    if (!r) continue;
    notes.push(...r.notes);
    problems.push(...r.failures);
  }
  for (const n of notes) log(n);
  if (problems.length) {
    log(`api-contract FAILED for ${req}:`);
    for (const p of problems) log(`  ${p}`);
    process.exitCode = 1;
  } else log(`api-contract ok for ${req}`);
}

/**
 * `aiws check build`: runs every configured `<side>_lint`, `<side>_build` and `<side>_test` command of policies.yaml,
 * the same commands the orchestrator runs after each task. Meant for CI on requirement pull requests,
 * so merged code is rebuilt and retested outside the AI run. Does nothing when no command is configured.
 */
export function checkBuild() {
  const ws = Workspace.open();
  const pol = ws.policies;
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT; // set by an outer `node --test`; it would make a project's own node tests always pass
  const failed = [];
  let ran = 0;
  for (const side of Object.keys(pol.sides ?? {})) {
    for (const kind of ['lint', 'build', 'test']) {
      const name = `${side}_${kind}`;
      const cmd = osCommand(pol.commands?.[name]);
      if (!cmd) continue;
      ran += 1;
      log(`> ${name}: ${cmd}`);
      const res = runShell(cmd, { cwd: ws.root, env, timeout: 30 * 60 * 1000 });
      const output = (res.stdout + '\n' + res.stderr).trim();
      if (res.status === 0) {
        log(`  ok${output ? `\n${indentTail(output, 15)}` : ''}`);
      } else {
        failed.push(name);
        log(`  FAILED (exit ${res.status})\n${indentTail(output, 60)}`);
      }
    }
  }
  if (!ran) return log('No <side>_lint, <side>_build or <side>_test command in aiws/config/policies.yaml; nothing to run.');
  if (failed.length) {
    log(`\nbuild check FAILED: ${failed.join(', ')}`);
    process.exitCode = 1;
  } else log(`\nbuild check ok (${ran} command(s))`);
}

function indentTail(text, lines) {
  return text
    .split(/\r?\n/)
    .slice(-lines)
    .map((l) => `    ${l}`)
    .join('\n');
}

/**
 * `aiws detect [--write] [--force]`: recognises the stack of every source-* dir (any language) and
 * proposes sides / source_paths / build+test commands. --write merges them into policies.yaml
 * (existing commands are kept unless --force); comments in the file are preserved.
 */
export function detect({ write = false, force = false } = {}) {
  const ws = Workspace.open();
  if (write) requireMember(ws, 'detect --write');
  const { sides, commands, report } = detectStacks(ws.root);
  log('Detected:');
  log(reportText(report));
  const proposal = { source_paths: Object.values(sides), sides, commands };
  log('\nProposed policies.yaml entries:');
  log(YAML.stringify(proposal, { lineWidth: 0 }).trimEnd());
  if (!write) {
    log('\nNothing written. Re-run with --write to merge into aiws/config/policies.yaml.');
    return;
  }
  if (inAiSession()) throw new AiwsError('`aiws detect --write` changes human-owned config and refuses to run inside an AI session.', 3);
  const file = path.join(ws.configDir, 'policies.yaml');
  const original = fs.readFileSync(file, 'utf8');
  const current = YAML.parse(original) ?? {};

  // Merge, never drop: existing sides, paths and commands stay (commands are replaced only with --force).
  const merged = {
    source_paths: [...new Set([...(current.source_paths ?? []), ...proposal.source_paths])],
    sides: { ...(current.sides ?? {}), ...sides },
    commands: { ...(current.commands ?? {}) },
  };
  const kept = [];
  for (const [k, v] of Object.entries(commands)) {
    if (merged.commands[k] === undefined || force) merged.commands[k] = v;
    else if (merged.commands[k] !== v) kept.push(k);
  }

  // Rewrite only the blocks that really change; the rest of the file keeps its comments and layout.
  let text = original;
  const changed = [];
  for (const key of ['source_paths', 'sides', 'commands']) {
    if (sameValue(current[key], merged[key])) continue;
    text = replaceYamlBlock(text, key, merged[key]);
    changed.push(key);
  }
  if (!changed.length) {
    log('\naiws/config/policies.yaml already up to date; nothing written.');
    return;
  }
  fs.writeFileSync(file, text);
  log(
    `\nUpdated ${changed.join(', ')} in aiws/config/policies.yaml${kept.length ? ` (kept your ${kept.join(', ')}; --force to overwrite)` : ''}. ` +
      'Review it, then `aiws sync claude`.'
  );
}

/** Deep equality for YAML values; array order and object key order are ignored. */
function sameValue(a, b) {
  const norm = (v) => {
    if (Array.isArray(v)) return v.map(norm).sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y)));
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.keys(v)
          .sort()
          .map((k) => [k, norm(v[k])])
      );
    return v;
  };
  return JSON.stringify(norm(a ?? null)) === JSON.stringify(norm(b ?? null));
}

export function where() {
  const root = findRoot();
  log(root ?? 'not inside an AIWS workspace');
}
