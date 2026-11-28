import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeWorkspace, aiws, ok, state, git, bareRepo, tempDir, mergeToMain } from './helpers.js';
import { as, withTeams, join } from './roles-helpers.js';
import { Workspace } from '../src/workspace.js';
import { pushVote } from '../src/approvalsync.js';

/** Machine A with a remote, the team-1 requirement waiting at the design gate (needs techlead + testlead). */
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

/** Another machine: a fresh clone of the remote, on main. */
function machine(origin) {
  const dir = tempDir('aiws-machine-');
  git(dir, ['clone', '-q', '-c', 'core.autocrlf=false', origin, '.']);
  git(dir, ['config', 'user.name', 'Tester']);
  git(dir, ['config', 'user.email', 'tester@example.com']);
  // each machine joins on its own (the joined list lives in its .git)
  join(dir, 'ha@cty.vn', 'lan@cty.vn');
  return dir;
}

const remoteFiles = (origin, branch) => git(origin, ['ls-tree', '-r', '--name-only', branch]);

test('aiws run pushes the requirement branch when it stops at a gate that needs several people', () => {
  const { root, origin } = machineA();
  assert.equal(git(origin, ['rev-parse', 'aiws/REQ-001']), git(root, ['rev-parse', 'aiws/REQ-001']));
});

test('votes from two machines meet on the remote', () => {
  const { root, origin } = machineA();
  const b = machine(origin);
  let r = aiws(b, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  assert.equal(r.status, 0, r.out);
  assert.equal(git(b, ['branch', '--show-current']), 'aiws/REQ-001', 'B switched to the requirement branch');
  assert.match(remoteFiles(origin, 'aiws/REQ-001'), /approvals\/design-r1-ha-cty-vn\.yaml/);
  // A fetches B's vote before adding its own, which completes the gate
  r = aiws(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  assert.equal(r.status, 0, r.out);
  assert.notEqual(state(root).phase, 'design_approval');
  assert.equal(git(origin, ['rev-parse', 'aiws/REQ-001']), git(root, ['rev-parse', 'HEAD']), 'the completed gate is pushed');
});

test('a machine with uncommitted changes is not switched to the requirement branch', () => {
  const { origin } = machineA();
  const b = machine(origin);
  fs.writeFileSync(path.join(b, 'notes.txt'), 'work in progress\n');
  git(b, ['add', 'notes.txt']);
  const r = aiws(b, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  assert.notEqual(r.status, 0);
  assert.match(r.out, /notes\.txt/);
  assert.equal(git(b, ['branch', '--show-current']), 'main');
});

test('a push refused because another vote landed first is rebased and pushed again', () => {
  const { root, origin } = machineA();
  const b = machine(origin);
  git(b, ['switch', '-q', 'aiws/REQ-001']);
  // another vote reaches the remote first
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  // B committed something on its stale copy of the branch
  fs.mkdirSync(path.join(b, 'aiws/work/REQ-001/approvals'), { recursive: true });
  fs.writeFileSync(path.join(b, 'aiws/work/REQ-001/approvals/design-r1-x.yaml'), 'gate: design\n');
  git(b, ['add', '-A']);
  git(b, ['commit', '-q', '-m', 'vote']);
  pushVote(Workspace.open(b), 'aiws/REQ-001', 'origin');
  const files = remoteFiles(origin, 'aiws/REQ-001');
  assert.match(files, /design-r1-ha-cty-vn\.yaml/);
  assert.match(files, /design-r1-x\.yaml/);
});

test('PR gate across machines: the second voter fetches the knowledge branch of the first', () => {
  const { root, origin } = machineA();
  ok(root, ['approve', 'REQ-001', 'design', '--yes', '--final', '-m', 'ok'], as('an@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  assert.equal(state(root).phase, 'pr_approval');
  mergeToMain(root);
  git(root, ['push', '-q', 'origin', 'main']);
  git(root, ['switch', '-q', 'aiws/REQ-001']);
  ok(root, ['approve', 'REQ-001', 'pr', '--yes'], as('binh@cty.vn'));
  assert.match(remoteFiles(origin, 'aiws/REQ-001-knowledge'), /approvals\/pr-r1-binh-cty-vn\.yaml/);
  const b = machine(origin);
  const r = aiws(b, ['approve', 'REQ-001', 'pr', '--yes'], as('lan@cty.vn'));
  assert.equal(r.status, 0, r.out);
  assert.equal(git(b, ['branch', '--show-current']), 'aiws/REQ-001-knowledge');
  assert.equal(state(b).phase, 'knowledge_update');
  assert.equal(git(origin, ['rev-parse', 'aiws/REQ-001-knowledge']), git(b, ['rev-parse', 'HEAD']));
});

test('review I8: a rebased vote is signed again when the vote was signed', () => {
  const { root, origin } = machineA();
  const b = machine(origin);
  git(b, ['switch', '-q', 'aiws/REQ-001']);
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  fs.mkdirSync(path.join(b, 'aiws/work/REQ-001/approvals'), { recursive: true });
  fs.writeFileSync(path.join(b, 'aiws/work/REQ-001/approvals/design-r1-x.yaml'), 'gate: design\n');
  git(b, ['add', '-A']);
  git(b, ['commit', '-q', '-m', 'vote']);
  // a signing program that always fails: a rebase that signs cannot go through
  git(b, ['config', 'gpg.program', 'false']);
  assert.throws(() => pushVote(Workspace.open(b), 'aiws/REQ-001', 'origin', { sign: true }), /could not be pushed/);
});

test('review minor: a push refused for another reason than a newer remote says so', () => {
  const { origin } = machineA();
  const b = machine(origin);
  git(b, ['switch', '-q', 'aiws/REQ-001']);
  git(b, ['remote', 'set-url', '--push', 'origin', path.join(origin, 'missing.git')]);
  assert.throws(() => pushVote(Workspace.open(b), 'aiws/REQ-001', 'origin'), /git push origin aiws\/REQ-001 failed/);
});
