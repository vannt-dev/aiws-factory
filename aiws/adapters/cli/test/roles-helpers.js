import YAML from 'yaml';
import { writeFile, git, ok } from './helpers.js';

// Project-wide roles only (teams come with `aiws new --team`).
export const FLAT_ROLES = `
roles:
  developer: { can: [new, run, resume, stop] }
  tester:    { can: [approve.pr] }
  techlead:  { inherits: [developer, tester], can: [approve.design, reject, redesign, revise] }
  owner:     { inherits: [techlead], can: [abandon, unlock, assign, answer] }
members:
  owner:     [an@cty.vn]
  techlead:  [binh@cty.vn]
  developer: [dung@cty.vn, bot@ci.local]
  tester:    [lan@cty.vn]
`;

export const as = (email) => ({ env: { GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_EMAIL: email } });

/** Runs `aiws join --email` for each email, then gives the repository back its test identity. */
export function join(root, ...emails) {
  for (const e of emails) ok(root, ['join', '--email', e]);
  git(root, ['config', 'user.email', 'tester@example.com']);
}

/** Every email a roles.yaml text (members and inline teams) or a team file lists. */
function emailsOf(...texts) {
  const out = new Set();
  const add = (byRole) => {
    for (const list of Object.values(byRole ?? {})) for (const e of list ?? []) out.add(String(e));
  };
  for (const t of texts) {
    const raw = YAML.parse(t) ?? {};
    if (raw.roles) {
      add(raw.members);
      for (const team of Object.values(raw.teams ?? {})) add(team);
    } else add(raw);
  }
  return [...out];
}

/** Writes and commits roles.yaml; every email it lists joins, so only roles decide what they may do. */
export function withRoles(root, text = FLAT_ROLES) {
  writeFile(root, 'aiws/config/roles.yaml', text);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'roles']);
  join(root, ...emailsOf(text));
}

export const TEAM_ROLES = `
roles:
  developer: { can: [new, run, resume, stop] }
  tester:    { can: [approve.pr] }
  testlead:  { inherits: [tester], can: [approve.design, reject] }
  techlead:  { inherits: [developer, testlead], can: [approve.design, reject, redesign, revise], final_say: true }
  owner:     { inherits: [techlead], can: [abandon, unlock, assign, answer] }
  pm:        { inherits: [owner], final_say: true }
members:
  pm:    [an@cty.vn]
  owner: [o@cty.vn]
gates:
  design: { needs: [techlead, testlead] }
  pr:     { needs: [techlead, tester] }
`;
export const TEAM_1 = 'techlead: [binh@cty.vn]\ntestlead: [ha@cty.vn]\ntester: [lan@cty.vn]\ndeveloper: [dung@cty.vn]\n';
export const TEAM_2 = 'techlead: [chi@cty.vn]\ntester: [minh@cty.vn]\ndeveloper: [giang@cty.vn]\n';

export function withTeams(root) {
  writeFile(root, 'aiws/config/roles.yaml', TEAM_ROLES);
  writeFile(root, 'aiws/config/teams/team-1.yaml', TEAM_1);
  writeFile(root, 'aiws/config/teams/team-2.yaml', TEAM_2);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'roles and teams']);
  join(root, ...emailsOf(TEAM_ROLES, TEAM_1, TEAM_2));
}

