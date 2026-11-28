import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { makeWorkspace, aiws, ok, state, git, bareRepo, tempDir, writeFile, mergeToMain } from './helpers.js';
import { as, withTeams, join, TEAM_ROLES } from './roles-helpers.js';
import { validateRoles } from '../src/roles.js';

// The minor findings of the final review, each reproduced first.

function machineA() {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  const origin = bareRepo('aiws-origin-');
  git(root, ['remote', 'add', 'origin', origin]);
  git(root, ['push', '-q', 'origin', 'main']);
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  return { root, origin };
}

function machine(origin, ...emails) {
  const dir = tempDir('aiws-machine-');
  git(dir, ['clone', '-q', '-c', 'core.autocrlf=false', origin, '.']);
  git(dir, ['config', 'user.name', 'Tester']);
  git(dir, ['config', 'user.email', 'tester@example.com']);
  join(dir, ...emails);
  return dir;
}

test('minor: a person without the permission is refused before the machine is switched to the branch', () => {
  const { origin } = machineA();
  const b = machine(origin, 'lan@cty.vn');
  const r = aiws(b, ['approve', 'REQ-001', 'design', '--yes'], as('lan@cty.vn'));
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, /may not run 'approve\.design' for requirements of team 'team-1'/);
  assert.equal(git(b, ['branch', '--show-current']), 'main', 'still on main');
});

test('minor: a machine without the state finds the branch of a revised requirement (-r2) on the remote', () => {
  const { root, origin } = machineA();
  // a revision branch on the remote, with the requirement waiting at its design gate
  git(root, ['switch', '-q', '-c', 'aiws/REQ-001-r2']);
  const file = path.join(root, 'aiws/work/REQ-001/state.yaml');
  const st = YAML.parse(fs.readFileSync(file, 'utf8'));
  st.branch = 'aiws/REQ-001-r2';
  fs.writeFileSync(file, YAML.stringify(st));
  git(root, ['commit', '-qam', 'revision 2']);
  git(root, ['push', '-q', 'origin', 'aiws/REQ-001-r2']);
  const b = machine(origin, 'ha@cty.vn');
  ok(b, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  assert.equal(git(b, ['branch', '--show-current']), 'aiws/REQ-001-r2');
});

test('minor: roles.yaml with a string where a list is expected is reported', () => {
  const raw = YAML.parse(TEAM_ROLES.replace('pm:    [an@cty.vn]', 'pm: an@cty.vn').replace('{ can: [approve.pr] }', '{ can: approve.pr }'));
  const problems = validateRoles(raw, { 'team-1': { techlead: 'binh@cty.vn' } }).join('\n');
  assert.match(problems, /members\.pm: must be a list of emails/);
  assert.match(problems, /roles\.tester\.can: must be a list/);
  assert.match(problems, /teams\/team-1\.yaml: techlead must be a list of emails/);
  assert.doesNotMatch(problems, /unknown action 'a'/);
});

test('minor: a broken team file is named as such, not as roles.yaml', () => {
  const root = makeWorkspace();
  writeFile(root, 'aiws/config/roles.yaml', TEAM_ROLES);
  writeFile(root, 'aiws/config/teams/team-1.yaml', 'qa: [a@b]\n');
  const r = aiws(root, ['check', 'roles']);
  assert.match(r.out, /the roles configuration \(aiws\/config\/roles\.yaml and aiws\/config\/teams\/\) is not valid/);
});

test('minor: a team developer refused on a requirement without a team is told about aiws assign', () => {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  ok(root, ['new', 'REQ-001'], as('an@cty.vn'));
  const r = aiws(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, /REQ-001 belongs to no team: `aiws assign REQ-001 --team <team>`/);
});

test('minor: with roles off, an existing knowledge branch is not silently reused at the PR gate', () => {
  const root = makeWorkspace({ discover: true });
  ok(root, ['new', 'REQ-001']);
  ok(root, ['run', 'REQ-001']);
  ok(root, ['approve', 'REQ-001', 'design', '--yes']);
  ok(root, ['run', 'REQ-001']);
  mergeToMain(root);
  git(root, ['branch', 'aiws/REQ-001-knowledge', 'main~1']);
  git(root, ['switch', '-q', 'aiws/REQ-001']);
  const r = aiws(root, ['approve', 'REQ-001', 'pr', '--yes']);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /aiws\/REQ-001-knowledge already exists/);
});

test('minor: a commit refused after the vote was written leaves nothing behind, so the vote can be retried', () => {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  const hook = path.join(root, '.git', 'hooks', 'pre-commit');
  fs.writeFileSync(hook, '#!/bin/sh\necho refused by the hook >&2\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  let r = aiws(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  assert.notEqual(r.status, 0, r.out);
  assert.ok(!fs.existsSync(path.join(root, 'aiws/work/REQ-001/approvals/design-r1-binh-cty-vn.yaml')), 'no record left');
  // the vote that completes the gate: the state is put back too
  fs.rmSync(hook);
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n');
  fs.chmodSync(hook, 0o755);
  r = aiws(root, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  assert.notEqual(r.status, 0, r.out);
  assert.equal(state(root).phase, 'design_approval', 'the state is back at the gate');
  assert.equal(git(root, ['status', '--porcelain', '--', 'aiws/work/REQ-001']), '');
  fs.rmSync(hook);
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  assert.notEqual(state(root).phase, 'design_approval');
});
