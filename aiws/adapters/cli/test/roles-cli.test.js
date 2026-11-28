import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorkspace, aiws, ok, state, git } from './helpers.js';
import { as, join, withRoles } from './roles-helpers.js';


test('without roles.yaml anyone may approve, as before', () => {
  const root = makeWorkspace({ discover: true });
  ok(root, ['new', 'REQ-001'], as('x@y.z'));
  ok(root, ['run', 'REQ-001'], as('x@y.z'));
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('x@y.z'));
  assert.notEqual(state(root).phase, 'design_approval');
});

test('a developer may run but not approve the design; the message names who can', () => {
  const root = makeWorkspace({ discover: true });
  withRoles(root);
  ok(root, ['new', 'REQ-001'], as('dung@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  const r = aiws(root, ['approve', 'REQ-001', 'design', '--yes'], as('dung@cty.vn'));
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, /'dung@cty\.vn' may not run 'approve\.design'/);
  assert.match(r.out, /binh@cty\.vn/);
  assert.equal(state(root).phase, 'design_approval');
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('BINH@cty.vn'));
  assert.notEqual(state(root).phase, 'design_approval');
});

test('the approval record carries the email of the approver', () => {
  const root = makeWorkspace({ discover: true });
  withRoles(root);
  ok(root, ['new', 'REQ-001'], as('dung@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  const st = state(root);
  const rec = st.history.find((h) => h.result === 'approved');
  assert.ok(rec, 'approved history entry');
  const file = git(root, ['ls-files', 'aiws/work/REQ-001/approvals']).split('\n')[0];
  assert.match(git(root, ['show', `HEAD:${file}`]), /email: binh@cty\.vn/);
});

test('an email that is not in roles.yaml may not start or run a requirement; a listed bot may', () => {
  const root = makeWorkspace({ discover: true });
  withRoles(root);
  join(root, 'stranger@else.where'); // joined, so the refusal comes from the roles
  let r = aiws(root, ['new', 'REQ-001'], as('stranger@else.where'));
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, /may not run 'new'/);
  ok(root, ['new', 'REQ-001'], as('bot@ci.local'));
  r = aiws(root, ['run', 'REQ-001'], as('stranger@else.where'));
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, /may not run 'run'/);
  r = aiws(root, ['stop', 'REQ-001'], as('lan@cty.vn'));
  assert.equal(r.status, 3, r.out);
});

test('the owner may unlock and abandon, a tester may not', () => {
  const root = makeWorkspace({ discover: true });
  withRoles(root);
  ok(root, ['new', 'REQ-001'], as('dung@cty.vn'));
  let r = aiws(root, ['unlock', '--yes'], as('lan@cty.vn'));
  assert.equal(r.status, 3, r.out);
  ok(root, ['unlock', '--yes'], as('an@cty.vn'));
  r = aiws(root, ['abandon', 'REQ-001', '--yes', '-m', 'no'], as('lan@cty.vn'));
  assert.equal(r.status, 3, r.out);
  ok(root, ['abandon', 'REQ-001', '--yes', '-m', 'dropped'], as('an@cty.vn'));
});

test('with roles on and no git email the command says how to set one', () => {
  const root = makeWorkspace({ discover: true });
  withRoles(root);
  git(root, ['config', '--unset', 'user.email']);
  const r = aiws(root, ['new', 'REQ-001'], {
    env: { GIT_AUTHOR_EMAIL: '', GIT_COMMITTER_EMAIL: '', EMAIL: '', GIT_CONFIG_GLOBAL: '/nonexistent', GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, /git config user\.email/);
});

test('AIWS_USER does not grant a role', () => {
  const root = makeWorkspace({ discover: true });
  withRoles(root);
  ok(root, ['new', 'REQ-001'], as('dung@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  const r = aiws(root, ['approve', 'REQ-001', 'design', '--yes'], { env: { ...as('dung@cty.vn').env, AIWS_USER: 'binh@cty.vn' } });
  assert.equal(r.status, 3, r.out);
});

test('setup commands that change files need a joined member when roles are on', () => {
  const root = makeWorkspace({ discover: true });
  withRoles(root);
  for (const args of [['sync', 'claude'], ['discover'], ['upgrade'], ['detect', '--write']]) {
    const r = aiws(root, args, as('stranger@else.where'));
    assert.equal(r.status, 3, `${args.join(' ')}: ${r.out}`);
    assert.match(r.out, /no rights in this project yet/i, args.join(' '));
  }
  // looking is allowed: detect without --write and upgrade --dry-run change nothing
  assert.equal(aiws(root, ['detect'], as('stranger@else.where')).status, 0);
  assert.notEqual(aiws(root, ['upgrade', '--dry-run'], as('stranger@else.where')).status, 3);
  ok(root, ['sync', 'claude'], as('dung@cty.vn'));
});
