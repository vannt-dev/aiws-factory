// `aiws whoami` and `aiws board --mine`: what the current person may do, and which requirements wait on them.
import { ACTIONS, loadRolesFromDisk, rolesOf, teamRolesOf, can, hasAnyRole } from './roles.js';
import { currentEmail, NOT_JOINED, NO_ROLE_HINT, gateNeeds, gateProgress } from './gate.js';
import { joinedEntry } from './joined.js';
import { buildBoard } from './board.js';
import * as G from './git.js';
import YAML from 'yaml';

/**
 * Why requirement `st` waits on `email`, in a few words, or null when it does not. A requirement waits on a
 * person when it stands at a human gate (status waiting_human) and that person may take the decision there:
 * approve.<gate> at the design and pr gates, answer at a question. With roles off (`cfg` null) every waiting
 * requirement waits on everyone.
 */
export function waitingOn(ws, st, cfg, email, { records = null } = {}) {
  if (st?.status !== 'waiting_human') return null;
  let def;
  try {
    def = ws.phaseDef(st.phase);
  } catch {
    return null; // a phase the workflow no longer defines
  }
  const atGate = def.type === 'human_gate' && (def.gate === 'design' || def.gate === 'pr');
  if (def.type === 'human_gate' && !atGate && def.gate !== 'question') return null;
  const action = atGate ? `approve.${def.gate}` : 'answer';
  if (cfg && !can(cfg, email, st.team ?? null, action)) return null;
  if (atGate && gateNeeds(cfg, def.gate).length) {
    // a gate with several people waits on those who have not voted yet and can fill a missing role
    const p = gateProgress(ws, st, def.gate, cfg, { records });
    if (p.complete || p.votes.some((v) => v.email === String(email).toLowerCase())) return null;
    const mine = rolesOf(cfg, email, st.team ?? null);
    const role = p.missing.find((r) => mine.has(r));
    return role ? `${action} as ${role} (${def.gate} gate)` : null;
  }
  return atGate ? `${action} (${def.gate} gate)` : `${action} (a question waits)`;
}

/** The roles configuration, or null when it is off or cannot be read (read-only commands never fail on it). */
function rolesOrNull(ws) {
  try {
    return loadRolesFromDisk(ws);
  } catch {
    return null;
  }
}

/** The one-line warning of a read-only command when roles are on and the person may change nothing; or null. */
export function noRightsWarning(ws) {
  const cfg = rolesOrNull(ws);
  if (!cfg) return null;
  const email = currentEmail(ws.root);
  if (!email || !joinedEntry(ws.root, email)) return `warning: ${NOT_JOINED}`;
  if (!hasAnyRole(cfg, email)) return `warning: '${email}' is in no roles file. ${NO_ROLE_HINT}`;
  return null;
}

/** The requirements of `aiws board` that wait on `email`, as rows ({ req, title, kept: reason, ... }). */
export function waitingRows(ws, cfg, email, { otherWorktrees = true } = {}) {
  return buildBoard(ws, { otherWorktrees, only: (rws, st) => waitingOn(rws, st, cfg, email) }).rows;
}

/** The command that takes the decision a requirement waits for, from the reason `waitingOn` gave. */
export function decisionCommand(req, kept) {
  const gate = /^approve\.(design|pr)/.exec(kept)?.[1];
  return gate ? `aiws approve ${req} ${gate}` : `aiws answer ${req} -m "..."`;
}

/**
 * Requirements this machine knows only from remote-tracking branches (`<remote>/aiws/REQ-*`, as of the last
 * git fetch) that wait on `email`. Their state and approval records are read from the branch itself; the
 * knowledge branch, which holds the votes of the PR gate, wins over the requirement branch. `known`: the
 * requirements of this checkout and its worktrees, which the board lists already.
 */
export function remoteWaiting(ws, cfg, email, known) {
  const rows = [];
  for (const { req, ref, st, records } of remoteStates(ws, known)) {
    const kept = waitingOn(ws, st, cfg, email, { records });
    if (kept) rows.push({ req, kept, title: st.title, ref });
  }
  return rows;
}

/**
 * The requirements this machine knows only from remote-tracking branches, each with the state and the approval
 * records read from its branch: { req, ref, st, records }. `known`: the requirements to leave out.
 */
export function remoteStates(ws, known) {
  const refs = G.git(ws.root, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes'], { allowFail: true })
    .stdout.split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const byReq = new Map();
  for (const ref of refs) {
    const m = /^[^/]+\/aiws\/(REQ-\d+)(?:-r\d+)?(-knowledge)?$/.exec(ref);
    if (!m || known.has(m[1])) continue;
    if (!byReq.has(m[1]) || m[2]) byReq.set(m[1], ref);
  }
  const rows = [];
  for (const [req, ref] of byReq) {
    const show = (rel) => {
      const r = G.git(ws.root, ['show', `${ref}:${rel}`], { allowFail: true });
      return r.status === 0 ? r.stdout : null;
    };
    let st;
    try {
      st = YAML.parse(show(`aiws/work/${req}/state.yaml`) ?? 'null');
    } catch {
      continue;
    }
    if (!st) continue;
    st.history ??= [];
    const dir = `aiws/work/${req}/approvals`;
    const names = G.git(ws.root, ['ls-tree', '--name-only', `${ref}:${dir}`], { allowFail: true })
      .stdout.split('\n')
      .filter(Boolean);
    const records = [];
    for (const name of names.filter((n) => n.endsWith('.yaml'))) {
      try {
        records.push({ name, ...(YAML.parse(show(`${dir}/${name}`) ?? '') ?? {}) });
      } catch {
        // an unreadable record is left out; the gate then waits on one more person than it should
      }
    }
    rows.push({ req, ref, st, records });
  }
  return rows;
}

/** One line per requirement waiting on `email` that only a remote branch has. */
export function remoteWaitingLines(ws, cfg, email, { otherWorktrees = true } = {}) {
  const known = new Set(buildBoard(ws, { otherWorktrees }).rows.map((r) => r.req));
  return remoteWaiting(ws, cfg, email, known).map(
    (r) => `  ${r.req}  ${r.kept}  -> ${decisionCommand(r.req, r.kept)}  (on ${r.ref}, as of your last git fetch)`
  );
}

const allowedIn = (cfg, email, team) => ACTIONS.filter((a) => can(cfg, email, team, a));

/** The text of `aiws whoami` for `email` (default: the git email of the checkout), one line per entry. */
export function whoamiLines(ws, email = currentEmail(ws.root)) {
  const lines = [];
  const cfg = loadRolesFromDisk(ws);
  lines.push(email ? `email: ${email}` : 'email: (none) - set it with `aiws join --email you@company.com`');
  if (!cfg) {
    lines.push('roles are off (no aiws/config/roles.yaml): every command is open to everyone.');
    return lines;
  }
  if (!email) return lines;
  const joined = joinedEntry(ws.root, email);
  lines.push(joined ? `joined on this machine: ${joined.at}` : `not joined on this machine: ${NOT_JOINED}`);
  const projectAll = rolesOf(cfg, email, null);
  const project = Object.keys(cfg.members).filter((r) => cfg.members[r].includes(email));
  const teams = teamRolesOf(cfg, email);
  // the roles a person stands for through `inherits`, after the ones given to them
  const withInherited = (direct, all, skip = new Set()) => {
    const more = [...all].filter((r) => !direct.includes(r) && !skip.has(r));
    return `${direct.join(', ')}${more.length ? ` (also stands for ${more.join(', ')})` : ''}`;
  };
  lines.push(`project-wide roles: ${project.length ? withInherited(project, projectAll) : '(none)'}`);
  if (Object.keys(teams).length) {
    lines.push('roles per team:');
    for (const [team, roles] of Object.entries(teams)) {
      lines.push(`  ${team}: ${withInherited(roles, rolesOf(cfg, email, team), projectAll)}`);
    }
  }
  if (!hasAnyRole(cfg, email)) {
    lines.push(`warning: '${email}' is in no roles file. ${NO_ROLE_HINT}`);
    return lines;
  }
  lines.push('may run:');
  const everywhere = allowedIn(cfg, email, null);
  lines.push(`  everywhere: ${everywhere.join(', ') || '(nothing)'}`);
  for (const team of Object.keys(teams)) {
    const extra = allowedIn(cfg, email, team).filter((a) => !everywhere.includes(a));
    lines.push(`  team ${team}: ${extra.length ? `also ${extra.join(', ')}` : '(nothing more)'}`);
  }
  const rows = waitingRows(ws, cfg, email);
  const remote = remoteWaitingLines(ws, cfg, email);
  lines.push(`waiting on you: ${rows.length || remote.length ? '' : '(nothing)'}`.trimEnd());
  for (const r of rows) lines.push(`  ${r.req}  ${r.kept}  -> aiws gate ${r.req}${r.title ? `  (${r.title})` : ''}`);
  lines.push(...remote);
  return lines;
}
