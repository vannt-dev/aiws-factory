import { writeFile, git } from './helpers.js';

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

export function withRoles(root, text = FLAT_ROLES) {
  writeFile(root, 'aiws/config/roles.yaml', text);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'roles']);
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
}

