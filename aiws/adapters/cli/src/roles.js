// Roles and teams (`aiws/config/roles.yaml`, `aiws/config/teams/<team>.yaml`): who may run which command and
// who must approve each gate. No roles.yaml means the feature is off and every command behaves as before.
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { AiwsError } from './util.js';
import { git } from './git.js';

/** The commands a role can be given in `can`. `reject` covers both gates. */
export const ACTIONS = [
  'new',
  'new.from-issue',
  'new.from-doc',
  'run',
  'resume',
  'stop',
  'answer',
  'approve.design',
  'approve.pr',
  'reject',
  'reject.design',
  'reject.pr',
  'redesign',
  'revise',
  'abandon',
  'unlock',
  'assign',
];

const TEAM_NAME = /^[A-Za-z0-9_-]+$/;
const lower = (list) => (Array.isArray(list) ? list.map((e) => String(e).trim().toLowerCase()) : []);

/**
 * Problems of a parsed roles.yaml plus its team files (`teamFiles`: {team: parsed file}), one string each.
 * An empty list means the configuration is usable.
 */
export function validateRoles(raw, teamFiles = {}) {
  const problems = [];
  const roles = raw?.roles;
  if (!roles || typeof roles !== 'object' || Array.isArray(roles))
    return ['roles.yaml: `roles` must map role names to { can, inherits, final_say }'];
  const known = new Set(Object.keys(roles));
  const roleRef = (where, r) => {
    if (!known.has(r)) problems.push(`${where}: unknown role '${r}'`);
  };
  // a value that must be a list: a string there would be read letter by letter, or not at all
  const list = (value, where) => {
    if (value === undefined || value === null) return [];
    if (Array.isArray(value)) return value;
    problems.push(`${where}: must be a list`);
    return [];
  };
  const people = (body, where, file = false) => {
    for (const [r, emails] of Object.entries(body ?? {})) {
      roleRef(where, r);
      if (!Array.isArray(emails))
        problems.push(file ? `${where}: ${r} must be a list of emails` : `${where}.${r}: must be a list of emails`);
    }
  };
  for (const [name, def] of Object.entries(roles)) {
    for (const a of list(def?.can, `roles.${name}.can`)) if (!ACTIONS.includes(a)) problems.push(`roles.${name}: unknown action '${a}'`);
    for (const r of list(def?.inherits, `roles.${name}.inherits`)) roleRef(`roles.${name}.inherits`, r);
    if (def?.final_say !== undefined && typeof def.final_say !== 'boolean') problems.push(`roles.${name}: final_say must be true or false`);
  }
  // inheritance cycles, each reported once from its first role
  const reported = new Set();
  const visit = (r, trail) => {
    if (trail.includes(r)) {
      const cycle = [...trail.slice(trail.indexOf(r)), r];
      const key = [...new Set(cycle)].sort().join(',');
      if (!reported.has(key)) {
        reported.add(key);
        problems.push(`roles: inheritance cycle: ${cycle.join(' -> ')}`);
      }
      return;
    }
    const parents = roles[r]?.inherits;
    for (const p of Array.isArray(parents) ? parents : []) if (known.has(p)) visit(p, [...trail, r]);
  };
  for (const r of known) visit(r, []);

  people(raw.members, 'members');
  for (const [team, body] of Object.entries(raw.teams ?? {})) {
    if (!TEAM_NAME.test(team)) problems.push(`teams: team name '${team}' may only use letters, digits, - and _`);
    people(body, `teams.${team}`);
  }
  for (const [team, body] of Object.entries(teamFiles)) {
    if (!TEAM_NAME.test(team)) problems.push(`teams/${team}.yaml: team name '${team}' may only use letters, digits, - and _`);
    if (raw.teams && Object.hasOwn(raw.teams, team)) problems.push(`team '${team}' is declared in roles.yaml and teams/${team}.yaml`);
    people(body, `teams/${team}.yaml`, true);
  }
  for (const [gate, def] of Object.entries(raw.gates ?? {})) {
    for (const r of list(def?.needs, `gates.${gate}.needs`)) roleRef(`gates.${gate}.needs`, r);
  }
  return problems;
}

/**
 * Loads the roles configuration. `readFile(rel)` returns the text of aiws/config/<rel> or null; `listTeams()`
 * returns the file names in aiws/config/teams/. Returns null when roles.yaml does not exist; throws an AiwsError
 * listing every problem otherwise.
 */
export function loadRoles(readFile, listTeams) {
  const text = readFile('roles.yaml');
  if (text === null || text === undefined) return null;
  const parse = (rel, t) => {
    try {
      return YAML.parse(t) ?? {};
    } catch (e) {
      throw new AiwsError(`aiws/config/${rel}: ${e.message}`);
    }
  };
  const raw = parse('roles.yaml', text);
  const teamFiles = {};
  for (const f of listTeams()) {
    if (!f.endsWith('.yaml') || f.endsWith('.example.yaml')) continue;
    teamFiles[f.slice(0, -'.yaml'.length)] = parse(`teams/${f}`, readFile(`teams/${f}`) ?? '');
  }
  const problems = validateRoles(raw, teamFiles);
  if (problems.length) {
    throw new AiwsError(
      `the roles configuration (aiws/config/roles.yaml and aiws/config/teams/) is not valid:\n  ${problems.join('\n  ')}`
    );
  }

  const cfg = { roles: {}, members: {}, teams: {}, gates: {} };
  for (const [name, def] of Object.entries(raw.roles)) {
    cfg.roles[name] = { can: new Set(def?.can ?? []), inherits: def?.inherits ?? [], finalSay: def?.final_say === true };
  }
  for (const [r, list] of Object.entries(raw.members ?? {})) cfg.members[r] = lower(list);
  const teams = { ...(raw.teams ?? {}), ...teamFiles };
  for (const [team, body] of Object.entries(teams)) {
    cfg.teams[team] = {};
    for (const [r, list] of Object.entries(body ?? {})) cfg.teams[team][r] = lower(list);
  }
  for (const [gate, def] of Object.entries(raw.gates ?? {})) cfg.gates[gate] = { needs: def?.needs ?? [] };
  return cfg;
}

/** The roles configuration of the working tree, or null when it is off. */
export function loadRolesFromDisk(ws) {
  const dir = ws.configDir;
  return loadRoles(
    (rel) => {
      const f = path.join(dir, rel);
      return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : null;
    },
    () => {
      const t = path.join(dir, 'teams');
      return fs.existsSync(t) ? fs.readdirSync(t) : [];
    }
  );
}

/** The roles configuration as committed at `rev` (CI reads the base branch, never the branch under review). */
export function loadRolesAtRev(root, rev) {
  return loadRoles(
    (rel) => {
      const r = git(root, ['show', `${rev}:aiws/config/${rel}`], { allowFail: true });
      return r.status === 0 ? r.stdout : null;
    },
    () => {
      const r = git(root, ['ls-tree', '--name-only', `${rev}:aiws/config/teams`], { allowFail: true });
      return r.status === 0
        ? r.stdout
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
    }
  );
}

/** Roles the configuration gives `email` directly: project-wide ones plus those of `team`. */
function directRoles(cfg, email, team) {
  const e = String(email ?? '')
    .trim()
    .toLowerCase();
  const out = new Set();
  if (!e) return out;
  for (const [r, list] of Object.entries(cfg.members)) if (list.includes(e)) out.add(r);
  for (const [r, list] of Object.entries((team && cfg.teams[team]) || {})) if (list.includes(e)) out.add(r);
  return out;
}

function expand(cfg, roles) {
  const out = new Set();
  const stack = [...roles];
  while (stack.length) {
    const r = stack.pop();
    if (out.has(r)) continue;
    out.add(r);
    stack.push(...(cfg.roles[r]?.inherits ?? []));
  }
  return out;
}

/** Every role `email` holds or can stand for on a requirement of `team` (null: no team). */
export function rolesOf(cfg, email, team) {
  return expand(cfg, directRoles(cfg, email, team));
}

/** True when `email` may run `action` on a requirement of `team`. */
export function can(cfg, email, team, action) {
  const gateReject = action === 'reject.design' || action === 'reject.pr';
  for (const r of rolesOf(cfg, email, team)) {
    const c = cfg.roles[r]?.can;
    if (c?.has(action) || (gateReject && c?.has('reject'))) return true;
  }
  return false;
}

/** The roles that grant `action` directly (for messages). */
export function rolesGranting(cfg, action) {
  const gateReject = action === 'reject.design' || action === 'reject.pr';
  return Object.keys(cfg.roles).filter((r) => cfg.roles[r].can.has(action) || (gateReject && cfg.roles[r].can.has('reject')));
}

/**
 * Every email that holds or can stand for `role` on a requirement of `team`; with `direct`, only those the
 * configuration lists under that role (not through inheritance).
 */
export function holders(cfg, role, team, { direct = false } = {}) {
  const emails = new Set([...Object.values(cfg.members).flat(), ...Object.values((team && cfg.teams[team]) || {}).flat()]);
  return [...emails].filter((e) => (direct ? directRoles(cfg, e, team) : rolesOf(cfg, e, team)).has(role));
}

/** Every email that may run `action` on a requirement of `team`. */
export function allowed(cfg, action, team) {
  const emails = new Set([...Object.values(cfg.members).flat(), ...Object.values((team && cfg.teams[team]) || {}).flat()]);
  return [...emails].filter((e) => can(cfg, e, team, action));
}

/** True when one of the roles of `email` (for `team`) has the final say. */
export function hasFinalSay(cfg, email, team) {
  for (const r of rolesOf(cfg, email, team)) if (cfg.roles[r]?.finalSay) return true;
  return false;
}

/** The teams where `email` holds a role of its own (project-wide roles left out), each with those roles. */
export function teamRolesOf(cfg, email) {
  const e = String(email ?? '')
    .trim()
    .toLowerCase();
  const out = {};
  if (!e) return out;
  for (const [team, body] of Object.entries(cfg.teams)) {
    const roles = Object.keys(body).filter((r) => body[r].includes(e));
    if (roles.length) out[team] = roles;
  }
  return out;
}

/** True when `email` holds any role, project-wide or in a team. */
export function hasAnyRole(cfg, email) {
  return rolesOf(cfg, email, null).size > 0 || Object.keys(teamRolesOf(cfg, email)).length > 0;
}
