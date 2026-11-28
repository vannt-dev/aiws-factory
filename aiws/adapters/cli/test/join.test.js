import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeWorkspace, aiws, ok, git, writeFile, tempDir } from './helpers.js';
import { as, join, TEAM_ROLES, TEAM_1, TEAM_2 } from './roles-helpers.js';

const NOT_JOINED = /You have no rights in this project yet: run `aiws join --email <your email>` first/;
const NO_RIGHTS = /no rights in this project.*aiws\/config\/roles\.yaml or aiws\/config\/teams\/<team>\.yaml/s;

/** roles.yaml and team files committed, nobody joined yet. */
function teamsNotJoined(root) {
  writeFile(root, 'aiws/config/roles.yaml', TEAM_ROLES);
  writeFile(root, 'aiws/config/teams/team-1.yaml', TEAM_1);
  writeFile(root, 'aiws/config/teams/team-2.yaml', TEAM_2);
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'roles and teams']);
}

const joinedFile = (root) => path.join(root, '.git', 'aiws', 'joined.json');

test('aiws join --email sets the git email of the repository, records it and shows the roles', () => {
  const root = makeWorkspace({ discover: true });
  teamsNotJoined(root);
  const r = ok(root, ['join', '--email', 'Binh@cty.vn']);
  assert.equal(git(root, ['config', 'user.email']), 'Binh@cty.vn');
  const list = JSON.parse(fs.readFileSync(joinedFile(root), 'utf8'));
  assert.deepEqual(
    list.map((e) => e.email),
    ['binh@cty.vn']
  );
  assert.ok(list[0].at);
  assert.match(r.stdout, /binh@cty\.vn/);
  assert.match(r.stdout, /team-1: techlead/);
  assert.match(r.stdout, /approve\.design/);
  // joining again does not add a second entry
  ok(root, ['join', '--email', 'binh@cty.vn']);
  assert.equal(JSON.parse(fs.readFileSync(joinedFile(root), 'utf8')).length, 1);
});

test('aiws whoami lists the roles per team and the actions allowed', () => {
  const root = makeWorkspace({ discover: true });
  teamsNotJoined(root);
  let r = ok(root, ['whoami'], as('ha@cty.vn'));
  assert.match(r.stdout, /ha@cty\.vn/);
  assert.match(r.stdout, /not joined/i);
  join(root, 'ha@cty.vn');
  r = ok(root, ['whoami'], as('ha@cty.vn'));
  assert.doesNotMatch(r.stdout, /not joined/i);
  assert.match(r.stdout, /team-1: testlead \(also stands for tester\)/);
  assert.doesNotMatch(r.stdout, /team-2/);
  assert.match(r.stdout, /approve\.design/);
  assert.match(r.stdout, /approve\.pr/);
  assert.doesNotMatch(r.stdout, /\bnew\b.*\brun\b/);
});

test('an email that has not joined is refused before its roles are checked', () => {
  const root = makeWorkspace({ discover: true });
  teamsNotJoined(root);
  const r = aiws(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, NOT_JOINED);
  assert.equal(git(root, ['branch', '--list', 'aiws/REQ-001']), '');
  join(root, 'dung@cty.vn');
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
});

test('an email in no roles file may join, is warned it has no rights, and the refusal says whom to ask', () => {
  const root = makeWorkspace({ discover: true });
  teamsNotJoined(root);
  const r = ok(root, ['join', '--email', 'new@cty.vn']);
  assert.match(r.out, NO_RIGHTS);
  assert.ok(JSON.parse(fs.readFileSync(joinedFile(root), 'utf8')).some((e) => e.email === 'new@cty.vn'));
  git(root, ['config', 'user.email', 'tester@example.com']);
  const n = aiws(root, ['new', 'REQ-001'], as('new@cty.vn'));
  assert.equal(n.status, 3, n.out);
  assert.match(n.out, /may not run 'new'/);
  assert.match(n.out, /owner or techlead/);
});

test('read-only commands warn an email without rights but still run', () => {
  const root = makeWorkspace({ discover: true });
  teamsNotJoined(root);
  let r = aiws(root, ['status'], as('dung@cty.vn'));
  assert.equal(r.status, 0, r.out);
  assert.match(r.stderr, /aiws join/);
  join(root, 'dung@cty.vn');
  r = aiws(root, ['status'], as('dung@cty.vn'));
  assert.equal(r.status, 0, r.out);
  assert.doesNotMatch(r.stderr, /aiws join|no rights/);
  join(root, 'nobody@cty.vn');
  r = aiws(root, ['stats'], as('nobody@cty.vn'));
  assert.equal(r.status, 0, r.out);
  assert.match(r.stderr, /no rights|no role/);
});

test('aiws join refuses inside an AI session', () => {
  const root = makeWorkspace({ discover: true });
  teamsNotJoined(root);
  const r = aiws(root, ['join', '--email', 'binh@cty.vn'], { env: { CLAUDECODE: '1' } });
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, /human-only/);
  assert.equal(fs.existsSync(joinedFile(root)), false);
  assert.equal(git(root, ['config', 'user.email']), 'tester@example.com');
});

test('aiws board --mine lists a requirement at the design gate for a techlead, not for a developer', () => {
  const root = makeWorkspace({ discover: true });
  teamsNotJoined(root);
  join(root, 'binh@cty.vn', 'dung@cty.vn');
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  const out = tempDir('aiws-mine-');
  const lead = path.join(out, 'lead.html');
  let r = ok(root, ['board', '--mine', '--out', lead], as('binh@cty.vn'));
  assert.match(fs.readFileSync(lead, 'utf8'), /REQ-001/);
  assert.match(r.stdout, /REQ-001.*approve\.design/);
  const dev = path.join(out, 'dev.html');
  r = ok(root, ['board', '--mine', '--out', dev], as('dung@cty.vn'));
  assert.doesNotMatch(fs.readFileSync(dev, 'utf8'), /REQ-001/);
  assert.match(r.stdout, /Nothing waits on you/);
  r = ok(root, ['whoami'], as('binh@cty.vn'));
  assert.match(r.stdout, /REQ-001/);
});

test('without roles.yaml join and whoami say roles are off and record nothing', () => {
  const root = makeWorkspace({ discover: true });
  let r = ok(root, ['join', '--email', 'x@y.z']);
  assert.match(r.out, /roles are off/i);
  assert.equal(git(root, ['config', 'user.email']), 'x@y.z');
  assert.equal(fs.existsSync(joinedFile(root)), false);
  r = ok(root, ['whoami']);
  assert.match(r.out, /roles are off/i);
  r = aiws(root, ['status']);
  assert.equal(r.status, 0, r.out);
  assert.equal(r.stderr, '');
  ok(root, ['new', 'REQ-001'], as('x@y.z'));
});
