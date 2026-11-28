import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorkspace, ok, state, git, bareRepo, tempDir } from './helpers.js';
import { as, withTeams, join } from './roles-helpers.js';

/** Machine A with a remote: the team-1 requirement waits at the design gate and its branch is pushed. */
function machineA() {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  const origin = bareRepo('aiws-origin-');
  git(root, ['remote', 'add', 'origin', origin]);
  git(root, ['push', '-q', 'origin', 'main']);
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  assert.equal(state(root).phase, 'design_approval');
  return { root, origin };
}

/** A fresh clone on main where `emails` joined. */
function machine(origin, ...emails) {
  const dir = tempDir('aiws-machine-');
  git(dir, ['clone', '-q', '-c', 'core.autocrlf=false', origin, '.']);
  git(dir, ['config', 'user.name', 'Tester']);
  git(dir, ['config', 'user.email', 'tester@example.com']);
  join(dir, ...emails);
  return dir;
}

test('whoami and board --mine list a requirement that waits on you but is only on the remote', () => {
  const { origin } = machineA();
  const b = machine(origin, 'ha@cty.vn', 'lan@cty.vn');
  const who = ok(b, ['whoami'], as('ha@cty.vn')).stdout;
  assert.match(who, /REQ-001 .*approve\.design as testlead.*origin\/aiws\/REQ-001/);
  assert.match(ok(b, ['board', '--mine'], as('ha@cty.vn')).stdout, /REQ-001 .*approve\.design as testlead.*origin\/aiws\/REQ-001/);
  // lan (tester) may not approve the design
  assert.doesNotMatch(ok(b, ['whoami'], as('lan@cty.vn')).stdout, /REQ-001/);
});

test('a vote already on the remote is read from the remote branch', () => {
  const { origin } = machineA();
  const c = machine(origin, 'ha@cty.vn');
  ok(c, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  const b = machine(origin, 'ha@cty.vn', 'binh@cty.vn');
  assert.doesNotMatch(ok(b, ['whoami'], as('ha@cty.vn')).stdout, /REQ-001/, 'ha voted already');
  assert.match(ok(b, ['whoami'], as('binh@cty.vn')).stdout, /REQ-001 .*approve\.design as techlead/);
});
