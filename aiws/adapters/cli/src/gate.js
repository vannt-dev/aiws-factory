import fs from 'node:fs';
import path from 'node:path';
import { AiwsError, readYaml, writeYaml, hashFile, nowIso, pad, run } from './util.js';
import { loadRolesFromDisk, can, allowed, rolesGranting, holders, hasAnyRole } from './roles.js';
import { hasJoined } from './joined.js';

/** `aiws` subcommands only a human may run (they decide gates). Everything else may be driven by an assistant. */
export const HUMAN_ONLY_COMMANDS = ['approve', 'reject', 'answer', 'redesign', 'resume', 'unlock', 'assign', 'join'];

/** True when a bash_denylist entry such as "aiws approve" names a human-only command. */
export function isHumanOnlyEntry(entry) {
  const m = /^aiws\s+(\S+)/.exec(String(entry).trim());
  return Boolean(m && HUMAN_ONLY_COMMANDS.includes(m[1]));
}

/** `aiws` subcommands that start, advance or pause the pipeline. Blocked only for agents the orchestrator started. */
export const DRIVER_COMMANDS = ['new', 'run', 'stop'];

/** True when a bash_denylist entry such as "aiws run" names a pipeline-driving command. */
export function isDriverEntry(entry) {
  const m = /^aiws\s+(\S+)/.exec(String(entry).trim());
  return Boolean(m && DRIVER_COMMANDS.includes(m[1]));
}

const AI_SESSION_VARS = ['AIWS_PHASE', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_SANDBOX', 'GEMINI_CLI'];

/** True when the current process looks like it was started from inside an AI agent session. */
export function inAiSession(env = process.env) {
  return AI_SESSION_VARS.some((v) => env[v]);
}

/** Human-only commands refuse to run inside an AI session and need an interactive confirmation or --yes. */
export async function requireHuman(action, req, { yes = false } = {}) {
  if (inAiSession()) {
    throw new AiwsError(`'${action}' is a human-only command and refuses to run inside an AI session.`, 3);
  }
  if (yes) return;
  if (!process.stdin.isTTY) {
    throw new AiwsError(`'${action}' needs an interactive terminal (or pass --yes when you are sure a human runs it).`, 3);
  }
  const readline = await import('node:readline/promises');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`Type ${req} to confirm '${action}': `);
  rl.close();
  if (answer.trim() !== req) throw new AiwsError('Confirmation did not match; nothing changed.', 3);
}

export function currentUser(root) {
  if (process.env.AIWS_USER) return process.env.AIWS_USER;
  const res = run('git', ['config', 'user.name'], { cwd: root });
  return res.stdout.trim() || process.env.USERNAME || process.env.USER || 'unknown';
}

/** The email git puts on the next commit (`git var GIT_AUTHOR_IDENT`), lower-case; null when none is set. */
export function currentEmail(root) {
  const res = run('git', ['var', 'GIT_AUTHOR_IDENT'], { cwd: root });
  const m = /<([^>]*)>/.exec(res.stdout ?? '');
  const email = m?.[1]?.trim().toLowerCase();
  return email ? email : null;
}

export const NOT_JOINED = 'You have no rights in this project yet: run `aiws join --email <your email>` first (it shows your roles).';
export const NO_ROLE_HINT =
  'You have no rights in this project: ask the owner or techlead to add you to aiws/config/roles.yaml or ' +
  'aiws/config/teams/<team>.yaml.';

/**
 * Refuses `action` when roles.yaml is on and the person (their git email) has not run `aiws join` on this
 * machine, or holds no role allowing it for the requirement's team. Returns { email, cfg } when roles are on,
 * null when they are off.
 */
export function requirePermission(ws, action, { team = null } = {}) {
  const cfg = loadRolesFromDisk(ws);
  if (!cfg) return null;
  const email = currentEmail(ws.root);
  if (!email) {
    throw new AiwsError(
      `'${action}' needs to know who you are (aiws/config/roles.yaml is on) and git has no email for you: ` +
        'set it with `git config user.email you@company.com` (`aiws whoami` shows your roles).',
      3
    );
  }
  if (!hasJoined(ws.root, email)) throw new AiwsError(NOT_JOINED, 3);
  if (!can(cfg, email, team, action)) {
    const who = allowed(cfg, action, team);
    const where = team ? `requirements of team '${team}'` : 'this workspace';
    throw new AiwsError(
      `'${email}' may not run '${action}' for ${where}: it needs one of the roles ` +
        `${rolesGranting(cfg, action).join(', ') || '(none grants it)'}` +
        `${who.length ? ` (held by ${who.join(', ')})` : ''}. Roles are set in aiws/config/roles.yaml.` +
        `${hasAnyRole(cfg, email) ? '' : ` ${NO_ROLE_HINT}`}`,
      3
    );
  }
  return { email, cfg };
}

/**
 * Setup commands that change files (`sync`, `discover`, `upgrade`, `detect --write`) are no action of a role, but
 * when roles are on they still need someone who joined and holds a role. Null when roles are off.
 */
export function requireMember(ws, what) {
  const cfg = loadRolesFromDisk(ws);
  if (!cfg) return null;
  const email = currentEmail(ws.root);
  if (!email || !hasJoined(ws.root, email)) throw new AiwsError(`'${what}': ${NOT_JOINED}`, 3);
  if (!hasAnyRole(cfg, email)) throw new AiwsError(`'${what}': ${NO_ROLE_HINT}`, 3);
  return { email, cfg };
}

/** The team recorded in a requirement's state.yaml, or null (no state yet, or no team). */
export function teamOf(ws, req) {
  return readYaml(path.join(ws.workDir(req), 'state.yaml'))?.team ?? null;
}

function approvalsDir(ws, req) {
  return path.join(ws.workDir(req), 'approvals');
}

export function listApprovals(ws, req, gate) {
  const dir = approvalsDir(ws, req);
  if (!fs.existsSync(dir)) return [];
  return (
    fs
      .readdirSync(dir)
      .filter((f) => new RegExp(`^${gate}-(\\d+|r\\d+-[a-z0-9-]+)\\.yaml$`).test(f))
      .map((f) => ({ file: path.join(dir, f), name: f, ...readYaml(path.join(dir, f)) }))
      // by time: per-person names (design-r2-ha-cty-vn.yaml) do not sort in the order they were written
      .sort((a, b) => String(a.at ?? '').localeCompare(String(b.at ?? '')) || a.name.localeCompare(b.name))
  );
}

export function hashArtifacts(ws, req, artifacts) {
  const out = {};
  for (const a of artifacts ?? []) {
    const abs = path.join(ws.workDir(req), a);
    if (!fs.existsSync(abs)) throw new AiwsError(`Cannot hash missing artifact ${ws.workRel(req, a)}`);
    out[a] = hashFile(abs);
  }
  return out;
}

/**
 * Writes an approval record (never overwrites) and returns its repo-relative path. With a `round` (a gate that
 * needs several roles) the file is <gate>-r<round>-<email>.yaml (plus -<decision> for a rejection), so two
 * machines never pick the same name; otherwise <gate>-NN.yaml.
 */
export function recordApproval(ws, req, { gate, decision, by, email, role, round, finalSay, notes, artifacts, extra }) {
  const vote = round !== undefined && email;
  const suffix = decision === 'approved' || decision === 'merged' ? '' : `-${decision.replace(/_/g, '-')}`;
  const base = vote
    ? `${gate}-r${round}-${email
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')}${suffix}`
    : `${gate}-${pad(listApprovals(ws, req, gate).length + 1)}`;
  const file = path.join(approvalsDir(ws, req), `${base}.yaml`);
  if (fs.existsSync(file)) throw new AiwsError(`Approval ${file} already exists`);
  const record = { gate, decision, by, at: nowIso() };
  if (email) record.email = email;
  if (round !== undefined) record.round = round;
  if (role) record.role = role;
  if (finalSay) record.final_say = true;
  if (artifacts) record.artifacts = artifacts;
  if (notes) record.notes = notes;
  if (extra) Object.assign(record, extra);
  writeYaml(file, record);
  return ws.workRel(req, `approvals/${base}.yaml`);
}

/** The roles a gate needs (roles.yaml -> gates.<gate>.needs); empty when one approver is enough. */
export function gateNeeds(cfg, gate) {
  return cfg?.gates?.[gate]?.needs ?? [];
}

/**
 * Where a gate that needs several roles stands in its current round (`state.yaml -> gate_round` counts the times
 * the requirement entered the gate). A round's votes are its approved (at the PR gate: merged) records. An
 * approval written while the gate needed no roles (no `round`) settles a gate already passed as it always did;
 * at the gate itself only the votes of the current round count.
 */
export function gateProgress(ws, st, gate, cfg, { records = null } = {}) {
  const round = st.gate_round?.[gate] ?? 0;
  const needs = gateNeeds(cfg, gate);
  const atGate = st.status === 'waiting_human' && ws.workflow.phases.find((p) => p.id === st.phase)?.gate === gate;
  // `records`: the approval records of another branch (a requirement known only from the remote)
  const all = records ? records.filter((a) => a.gate === gate) : listApprovals(ws, st.req_id, gate);
  const votes = all.filter(
    (a) => (a.round === round || (a.round === undefined && !atGate)) && (a.decision === 'approved' || a.decision === 'merged')
  );
  const final = votes.find((v) => v.final_say) ?? null;
  const legacy = votes.find((v) => v.round === undefined && !v.final_say) ?? null;
  const covered = new Set(votes.map((v) => v.role).filter(Boolean));
  const missing = needs.filter((r) => !covered.has(r));
  const complete = Boolean(final || legacy) || (needs.length > 0 && missing.length === 0);
  return { round, needs, votes, missing: complete ? [] : missing, final, legacy, complete };
}

/**
 * Who can still fill each missing role of a gate: the people listed under the role, or, when they all voted
 * already, those who stand for it through inheritance. "testlead (ha@cty.vn), tester (lan@cty.vn)".
 */
export function missingRoles(ws, st, gate, cfg, p = gateProgress(ws, st, gate, cfg)) {
  const voted = new Set(p.votes.map((v) => v.email));
  const team = st.team ?? null;
  return p.missing
    .map((r) => {
      let who = holders(cfg, r, team, { direct: true }).filter((e) => !voted.has(e));
      if (!who.length) who = holders(cfg, r, team).filter((e) => !voted.has(e));
      return `${r} (${who.length ? who.join(', ') : 'nobody holds it'})`;
    })
    .join(', ');
}

/**
 * "waiting for: testlead (ha@cty.vn)" while a gate still needs roles. When the votes are all in but the
 * requirement still waits at the gate (two votes that completed it together, through a rebase), says how to
 * finish it. Null otherwise.
 */
export function waitingFor(ws, st, gate, cfg) {
  if (!gateNeeds(cfg, gate).length) return null;
  const p = gateProgress(ws, st, gate, cfg);
  if (!p.complete) return `waiting for: ${missingRoles(ws, st, gate, cfg, p)}`;
  const atGate = st.status === 'waiting_human' && ws.workflow.phases.find((x) => x.id === st.phase)?.gate === gate;
  return atGate ? `every vote is in: run \`aiws approve ${st.req_id} ${gate}\` to finish the gate` : null;
}

/** "waiting for: ..." for a requirement at a gate that still needs roles; null otherwise (or roles.yaml broken). */
export function gateWaiting(ws, st) {
  if (st.status !== 'waiting_human') return null;
  const gate = ws.workflow.phases.find((p) => p.id === st.phase)?.gate;
  if (gate !== 'design' && gate !== 'pr') return null;
  try {
    return waitingFor(ws, st, gate, loadRolesFromDisk(ws));
  } catch {
    return null; // a broken roles.yaml is reported by the commands that need it, not by a status line
  }
}

/**
 * Checks that the design approval stands: the latest design decision is 'approved' and the approved artifacts
 * are unchanged. At a gate that needs several roles (`cfg` given): every role has a vote in the current round
 * and every vote approved the current artifacts. Returns {valid, reason}.
 */
export function designApprovalStatus(ws, req, artifacts, { st, cfg } = {}) {
  if (st && gateNeeds(cfg, 'design').length) {
    const p = gateProgress(ws, st, 'design', cfg);
    if (!p.complete) return { valid: false, reason: `design approval is not complete (missing: ${p.missing.join(', ')})` };
    if (!p.legacy) {
      for (const v of p.votes) {
        for (const a of artifacts ?? []) {
          const abs = path.join(ws.workDir(req), a);
          const now = fs.existsSync(abs) ? hashFile(abs) : null;
          if (now !== v.artifacts?.[a]) return { valid: false, reason: `${a} changed after approval ${v.name}` };
        }
      }
      return { valid: true, approval: p.votes.at(-1) };
    }
  }
  const list = listApprovals(ws, req, 'design');
  const last = list.at(-1);
  if (!last) return { valid: false, reason: 'design has not been approved' };
  if (last.decision !== 'approved') return { valid: false, reason: `latest design decision is '${last.decision}'` };
  for (const a of artifacts ?? []) {
    const abs = path.join(ws.workDir(req), a);
    const now = fs.existsSync(abs) ? hashFile(abs) : null;
    if (now !== last.artifacts?.[a]) return { valid: false, reason: `${a} changed after approval ${last.name}` };
  }
  return { valid: true, approval: last };
}
