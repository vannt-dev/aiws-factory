// `aiws remind`: the requirements that have waited for a person longer than a limit, told again through
// `runtime.yaml -> notify`. `aiws run` reports a stop once; a gate nobody acted on stays silent after that.
// Read-only: it writes nothing in the workspace, so a scheduled job can run it as often as it likes.
import fs from 'node:fs';
import { loadRolesFromDisk, allowed } from './roles.js';
import { gateNeeds, gateProgress, missingRoles } from './gate.js';
import { buildBoard } from './board.js';
import { remoteStates } from './whoami.js';

export const DEFAULT_HOURS = 24;

// what a person adds to the history while the requirement keeps waiting: the wait is older than these
const NOTES = new Set(['team_assigned', 'budget_set']);

/** When the wait of a requirement began: its last history entry, a person's notes during the wait left out. */
export function waitSince(st) {
  const history = st?.history ?? [];
  for (let i = history.length - 1; i >= 0; i--) {
    if (!NOTES.has(history[i].result) && history[i].at) return String(history[i].at);
  }
  return '';
}

/** "20 min", "26 h", "3 days". */
export function howLong(ms) {
  const min = Math.max(0, Math.round(ms / 60000));
  if (min < 60) return `${min} min`;
  const h = Math.round(min / 60);
  return h < 48 ? `${h} h` : `${Math.round(h / 24)} days`;
}

/**
 * What requirement `st` waits for from a person, or null when it does not wait for one: a decision at a gate
 * (design, pr), an answer to a question, or a block to lift. `who`: with roles on (`cfg`), the roles a gate
 * still misses with the people who hold them, else everyone who may take the step; empty with roles off.
 * `records`: the approval records of a requirement known only from a remote branch.
 */
export function waitOf(ws, st, cfg, { records = null } = {}) {
  const req = st?.req_id;
  const team = st?.team ?? null;
  const people = (action) => (cfg ? allowed(cfg, action, team).join(', ') : '');
  if (st?.status === 'blocked') {
    return { kind: 'blocked', what: `blocked${st.reason ? `: ${st.reason}` : ''}`, who: people('resume'), next: `aiws resume ${req}` };
  }
  if (st?.status !== 'waiting_human') return null;
  let def;
  try {
    def = ws.phaseDef(st.phase);
  } catch {
    return null; // a phase the workflow no longer defines
  }
  const next = `aiws gate ${req}`;
  const gate = def.type === 'human_gate' ? def.gate : null;
  if (gate !== 'design' && gate !== 'pr') return { kind: 'question', what: 'answer', who: people('answer'), next };
  const what = `approve.${gate}`;
  if (cfg && gateNeeds(cfg, gate).length) {
    const p = gateProgress(ws, st, gate, cfg, { records });
    if (!p.complete) return { kind: 'gate', what, who: missingRoles(ws, st, gate, cfg, p), next };
  }
  return { kind: 'gate', what, who: people(what), next };
}

/** The roles configuration, or null when it is off or cannot be read (a read-only command never fails on it). */
function rolesOrNull(ws) {
  try {
    return loadRolesFromDisk(ws);
  } catch {
    return null;
  }
}

/** How many approval records the checkout holds for a requirement. */
function approvalFiles(ws, req) {
  try {
    return fs.readdirSync(ws.abs(ws.workRel(req, 'approvals'))).filter((f) => f.endsWith('.yaml')).length;
  } catch {
    return 0;
  }
}

/**
 * The requirements that wait for a person, split at `hours`: `rows` waited longer (oldest first), `younger`
 * counts the others. Read from this checkout, the other worktrees of the repository (unless `otherWorktrees`
 * is false) and the requirement branches only a remote has, as of the last git fetch.
 */
export function overdue(ws, { now = new Date().toISOString(), hours = DEFAULT_HOURS, otherWorktrees = true } = {}) {
  const cfg = rolesOrNull(ws);
  const found = [];
  const describe = (rws, st, extra) => {
    const wait = waitOf(rws, st, cfg, extra);
    return wait ? { ...wait, since: waitSince(st), phase: st.phase ?? '', status: st.status } : null;
  };
  const remote = new Map(remoteStates(ws, new Set()).map((r) => [r.req, r]));
  const fromRemote = (r) => {
    const wait = describe(ws, r.st, { records: r.records });
    if (wait) found.push({ req: r.req, title: r.st.title ?? '', ...wait, ref: r.ref });
  };
  const board = buildBoard(ws, { otherWorktrees, only: (rws, st) => ({ rws, st }) });
  const local = new Set();
  for (const row of board.rows) {
    local.add(row.req);
    const { rws, st } = row.kept;
    const r = remote.get(row.req);
    const [mine, theirs] = [st.history?.length ?? 0, r?.st.history?.length ?? -1];
    // The history only grows, so the longer one is the newer copy. A checkout of the base branch keeps the
    // state the requirement had when its pull request was merged (still at the PR gate) until the knowledge
    // branch is merged too: there the remote branch says where the requirement stands.
    if (theirs > mine) {
      fromRemote(r);
      continue;
    }
    // the same step on both sides: the votes pushed by other people count as well
    const extra = theirs === mine && r.records.length >= approvalFiles(rws, row.req) ? { records: r.records } : {};
    const wait = describe(rws, st, extra);
    if (wait) found.push({ req: row.req, title: row.title ?? '', ...wait, where: row.worktree.here ? '' : row.worktree.path });
  }
  for (const r of remote.values()) if (!local.has(r.req)) fromRemote(r);
  const limit = hours * 3600 * 1000;
  const rows = [];
  let younger = 0;
  for (const r of found) {
    const ms = Date.parse(now) - Date.parse(r.since);
    // a requirement without a readable time has waited for nobody knows how long: it is listed
    if (Number.isFinite(ms) && ms < limit) younger++;
    else rows.push({ ...r, waited_ms: Number.isFinite(ms) ? ms : null, waited: Number.isFinite(ms) ? howLong(ms) : 'an unknown time' });
  }
  rows.sort((a, b) => (b.waited_ms ?? Infinity) - (a.waited_ms ?? Infinity) || a.req.localeCompare(b.req, 'en', { numeric: true }));
  return { rows, younger, notes: board.notes };
}

const whatAndWho = (r) => `${r.what}${r.who ? `: ${r.who}` : ''}`;

/** The text sent through notify for one row (notify puts the requirement in front). */
export function reminderMessage(r) {
  const what = r.kind === 'blocked' ? `${r.what}${r.who ? ` (${r.who})` : ''}` : `for ${whatAndWho(r)}`;
  // no backticks: the text goes into a shell command line
  return `waits ${r.waited} ${what} - run: ${r.next}`;
}

/** The line of `aiws remind` for one row. */
export function reminderLine(r) {
  const place = r.ref ? `  (on ${r.ref}, as of the last git fetch)` : r.where ? `  (in ${r.where})` : '';
  return `  ${r.req}  ${r.waited}  ${whatAndWho(r)}  -> ${r.next}${r.title ? `  (${r.title})` : ''}${place}`;
}
