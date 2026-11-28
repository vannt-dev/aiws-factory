import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeWorkspace, aiws, ok, state, git, writeFile, readFile, KIT } from './helpers.js';
import { as, withTeams, join, TEAM_ROLES } from './roles-helpers.js';

/** A team-1 requirement on its branch, waiting at the design gate; roles.yaml and team files are on main. */
function atDesignGate() {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  return root;
}

const check = (root) => aiws(root, ['check', 'approvals', '--req', 'REQ-001', '--base', 'main'], as('dung@cty.vn'));

/** A hand-written vote, committed by `author`. */
function forgeVote(root, author, { email, role, file }) {
  writeFile(
    root,
    `aiws/work/REQ-001/approvals/${file}`,
    `gate: design\ndecision: approved\nby: x\nat: "2030-01-01T00:00:00Z"\nemail: ${email}\nround: 1\nrole: ${role}\n`
  );
  git(root, ['add', '-A']);
  git(root, ['-c', `user.email=${author}`, 'commit', '-q', '-m', 'vote', '--author', `X <${author}>`]);
}

test('two real votes pass the check', () => {
  const root = atDesignGate();
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  const r = check(root);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /approvals ok/);
  assert.match(r.out, /roles checked against main/);
});

test('a vote committed by someone else than the email it records fails', () => {
  const root = atDesignGate();
  forgeVote(root, 'dung@cty.vn', { email: 'binh@cty.vn', role: 'techlead', file: 'design-r1-binh-cty-vn.yaml' });
  const r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /design-r1-binh-cty-vn\.yaml: committed by dung@cty\.vn but records binh@cty\.vn/);
});

test('a vote by someone without the role for the team fails, even if the branch grants it in roles.yaml', () => {
  const root = atDesignGate();
  // the requirement branch makes the developer a techlead and the CLI lets them vote
  writeFile(
    root,
    'aiws/config/teams/team-1.yaml',
    'techlead: [binh@cty.vn, dung@cty.vn]\ntestlead: [ha@cty.vn]\ntester: [lan@cty.vn]\ndeveloper: [dung@cty.vn]\n'
  );
  git(root, ['commit', '-qam', 'make me techlead']);
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('dung@cty.vn'));
  const r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /dung@cty\.vn does not hold 'techlead' for team 'team-1' on main/);
});

test('a vote by the techlead of another team fails', () => {
  const root = atDesignGate();
  join(root, 'chi@cty.vn');
  forgeVote(root, 'chi@cty.vn', { email: 'chi@cty.vn', role: 'techlead', file: 'design-r1-chi-cty-vn.yaml' });
  const r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /chi@cty\.vn does not hold 'techlead' for team 'team-1'/);
});

test('a gate passed without every role on main fails', () => {
  const root = atDesignGate();
  // the branch lowers the design gate to one role; main still needs techlead and testlead
  writeFile(root, 'aiws/config/roles.yaml', TEAM_ROLES.replace('design: { needs: [techlead, testlead] }', 'design: { needs: [techlead] }'));
  git(root, ['commit', '-qam', 'one approver is enough']);
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  assert.notEqual(state(root).phase, 'design_approval');
  const r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /design gate: round 1 is missing testlead/);
});

test('a rejection by someone who may not reject fails', () => {
  const root = atDesignGate();
  writeFile(
    root,
    'aiws/work/REQ-001/approvals/design-r1-lan-cty-vn-rejected.yaml',
    'gate: design\ndecision: rejected\nby: x\nat: "2030-01-01T00:00:00Z"\nemail: lan@cty.vn\nround: 1\n'
  );
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'reject', '--author', 'X <lan@cty.vn>']);
  const r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /lan@cty\.vn may not run 'reject\.design'/);
});

test('without roles.yaml on the base the role checks are off', () => {
  const root = makeWorkspace({ discover: true });
  ok(root, ['new', 'REQ-001']);
  ok(root, ['run', 'REQ-001']);
  ok(root, ['approve', 'REQ-001', 'design', '--yes']);
  const r = aiws(root, ['check', 'approvals', '--req', 'REQ-001', '--base', 'main']);
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.out, /roles checked/);
});

test('aiws-gates.yml validates roles before the approvals', () => {
  const wf = fs.readFileSync(path.join(KIT, '..', '.github', 'workflows', 'aiws-gates.yml'), 'utf8');
  const roles = wf.indexOf('check roles');
  assert.ok(roles > 0, 'a check roles step');
  assert.ok(roles < wf.indexOf('check approvals'), 'before the approvals step');
});

// ---- final review findings: each one first reproduced here

/** Edits state.yaml of the requirement branch by hand and commits it as `author`. */
function editState(root, author, edit) {
  const file = path.join(root, 'aiws/work/REQ-001/state.yaml');
  fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')));
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'edit state', '--author', `X <${author}>`]);
}

test('review C1: a base that does not resolve fails the check instead of turning roles off', () => {
  const root = atDesignGate();
  const r = aiws(root, ['check', 'approvals', '--req', 'REQ-001', '--base', 'nope'], as('dung@cty.vn'));
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /base 'nope' does not resolve/);
});

test('review C1: aiws-gates.yml names the base of the pull request', () => {
  const wf = fs.readFileSync(path.join(KIT, '..', '.github', 'workflows', 'aiws-gates.yml'), 'utf8');
  assert.match(wf, /check approvals --req "\$REQ" --base "origin\/\$BASE_REF"/);
  assert.match(wf, /BASE_REF: \$\{\{ github\.base_ref \}\}/);
});

test('review C2: moving the phase past the design gate by hand, with no vote, fails', () => {
  const root = atDesignGate();
  editState(root, 'dung@cty.vn', (t) =>
    t.replace(/^phase: design_approval$/m, 'phase: planning').replace(/^status: waiting_human$/m, 'status: running')
  );
  const r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /design gate: round 1 is missing techlead, testlead/);
});

test('review C3: at a gate without needs every added record is checked against the permission', () => {
  const root = atDesignGate();
  // no gates section: one approver is enough, but it must be one who may approve
  writeFile(root, 'aiws/config/roles.yaml', TEAM_ROLES.replace(/gates:[\s\S]*$/, ''));
  git(root, ['commit', '-qam', 'no gates']);
  git(root, ['switch', '-q', 'main']);
  git(root, ['merge', '-q', 'aiws/REQ-001', '--no-edit']);
  git(root, ['switch', '-q', 'aiws/REQ-001']);
  writeFile(
    root,
    'aiws/work/REQ-001/approvals/design-01.yaml',
    'gate: design\ndecision: approved\nby: x\nat: "2030-01-01T00:00:00Z"\nemail: dung@cty.vn\n'
  );
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'vote', '--author', 'X <dung@cty.vn>']);
  let r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /design-01\.yaml: dung@cty\.vn may not run 'approve\.design'/);
  // a record without an email, added on the branch, is no old record: it fails too
  writeFile(root, 'aiws/work/REQ-001/approvals/design-02.yaml', 'gate: design\ndecision: approved\nby: x\nat: "2030-01-02T00:00:00Z"\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'vote 2', '--author', 'X <dung@cty.vn>']);
  r = check(root);
  assert.match(r.out, /design-02\.yaml: no email/);
});

test('review I5: an approval record changed after it was added fails', () => {
  const root = atDesignGate();
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  const file = 'aiws/work/REQ-001/approvals/design-r1-binh-cty-vn.yaml';
  writeFile(root, file, readFile(root, file).replace('round: 1', 'round: 2'));
  git(root, ['commit', '-qam', 'move the vote', '--author', 'X <dung@cty.vn>']);
  const r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /design-r1-binh-cty-vn\.yaml: changed after it was added \(by dung@cty\.vn\)/);
});

test('review I6: a team changed in state.yaml by someone who may not assign fails', () => {
  const root = atDesignGate();
  editState(root, 'dung@cty.vn', (t) => t.replace(/^team: team-1$/m, 'team: team-2'));
  join(root, 'chi@cty.vn');
  ok(root, ['approve', 'REQ-001', 'design', '--yes', '--final', '-m', 'mine now'], as('chi@cty.vn'));
  const r = check(root);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /team changed from team-1 to team-2 by dung@cty\.vn, who may not run 'assign'/);
});

test('review I6: a team changed by aiws assign of an owner passes', () => {
  const root = atDesignGate();
  join(root, 'o@cty.vn');
  ok(root, ['assign', 'REQ-001', '--team', 'team-2', '--yes'], as('o@cty.vn'));
  ok(root, ['approve', 'REQ-001', 'design', '--yes', '--final', '-m', 'ok'], as('an@cty.vn'));
  const r = check(root);
  assert.equal(r.status, 0, r.out);
});

test('without --base, CI takes the target of the pull request from its environment, not state.yaml', () => {
  const root = atDesignGate();
  // the branch points its own state at itself and makes the developer a techlead there
  editState(root, 'dung@cty.vn', (t) => t.replace(/^base_branch: main$/m, 'base_branch: aiws/REQ-001'));
  writeFile(root, 'aiws/config/teams/team-1.yaml', 'techlead: [binh@cty.vn, dung@cty.vn]\ntestlead: [ha@cty.vn, dung@cty.vn]\n');
  git(root, ['commit', '-qam', 'make me lead']);
  ok(root, ['approve', 'REQ-001', 'design', '--yes', '--as', 'techlead'], as('dung@cty.vn'));
  for (const env of [{ GITHUB_BASE_REF: 'main' }, { CI_MERGE_REQUEST_TARGET_BRANCH_NAME: 'main' }]) {
    const r = aiws(root, ['check', 'approvals', '--req', 'REQ-001'], { env: { ...as('dung@cty.vn').env, ...env } });
    assert.equal(r.status, 1, `${JSON.stringify(env)}: ${r.out}`);
    assert.match(r.out, /dung@cty\.vn does not hold 'techlead' for team 'team-1' on main/);
  }
});

test('a CI target that does not resolve fails the check', () => {
  const root = atDesignGate();
  const r = aiws(root, ['check', 'approvals', '--req', 'REQ-001'], { env: { ...as('dung@cty.vn').env, GITHUB_BASE_REF: 'nope' } });
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /the target of the pull request 'nope' does not resolve/);
});
