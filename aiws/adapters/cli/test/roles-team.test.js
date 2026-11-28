import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorkspace, aiws, ok, state, git } from './helpers.js';
import { as, withTeams } from './roles-helpers.js';

test('aiws new --team records the team; team roles apply only to that team', () => {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
  assert.equal(state(root).team, 'team-1');
  const r = aiws(root, ['new', 'REQ-002', '--team', 'team-2'], as('dung@cty.vn'));
  assert.equal(r.status, 3, 'a developer of team-1 may not start a team-2 requirement');
  assert.match(r.out, /requirements of team 'team-2'/);
  assert.match(r.out, /giang@cty\.vn/);
});

test('an unknown team or --team without roles.yaml creates nothing', () => {
  const root = makeWorkspace({ discover: true });
  let r = aiws(root, ['new', 'REQ-001', '--team', 'team-1']);
  assert.notEqual(r.status, 0);
  assert.match(r.out, /--team needs aiws\/config\/roles\.yaml/);
  withTeams(root);
  r = aiws(root, ['new', 'REQ-001', '--team', 'nope'], as('an@cty.vn'));
  assert.notEqual(r.status, 0);
  assert.match(r.out, /unknown team 'nope'.*team-1, team-2/);
  assert.equal(git(root, ['branch', '--list', 'aiws/REQ-001']), '');
});

test('a requirement without a team gets a warning when teams exist', () => {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  const r = ok(root, ['new', 'REQ-001'], as('an@cty.vn'));
  assert.match(r.out, /REQ-001 belongs to no team/);
  assert.equal(state(root).team, undefined);
});

test('aiws assign moves a requirement to another team; only a role with assign may', () => {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
  let r = aiws(root, ['assign', 'REQ-001', '--team', 'team-2', '--yes'], as('binh@cty.vn'));
  assert.equal(r.status, 3, r.out);
  r = aiws(root, ['assign', 'REQ-001', '--team', 'nope', '--yes'], as('o@cty.vn'));
  assert.match(r.out, /unknown team 'nope'/);
  ok(root, ['assign', 'REQ-001', '--team', 'team-2', '--yes'], as('o@cty.vn'));
  const st = state(root);
  assert.equal(st.team, 'team-2');
  assert.deepEqual(
    { from: st.history.at(-1).from, to: st.history.at(-1).to, result: st.history.at(-1).result },
    { from: 'team-1', to: 'team-2', result: 'team_assigned' }
  );
  assert.match(git(root, ['log', '-1', '--format=%s']), /team team-1 -> team-2/);
  r = aiws(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  assert.equal(r.status, 3, 'team-1 developer no longer runs it');
});

test('assign is human-only', () => {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('an@cty.vn'));
  const r = aiws(root, ['assign', 'REQ-001', '--team', 'team-2', '--yes'], { env: { ...as('an@cty.vn').env, CLAUDECODE: '1' } });
  assert.equal(r.status, 3);
  assert.match(r.out, /human-only/);
});
