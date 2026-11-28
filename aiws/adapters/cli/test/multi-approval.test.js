import { test } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { makeWorkspace, aiws, ok, state, git, writeFile, mergeToMain } from './helpers.js';
import { as, withTeams } from './roles-helpers.js';
import { Workspace } from '../src/workspace.js';
import { loadState } from '../src/state.js';
import { gateChoices } from '../src/gatemenu.js';

/** A team-1 requirement waiting at the design gate (design needs techlead + testlead). */
function atDesignGate() {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  assert.equal(state(root).phase, 'design_approval');
  return root;
}

const approve = (root, email, ...extra) => aiws(root, ['approve', 'REQ-001', 'design', '--yes', ...extra], as(email));

test('one vote is not enough: the gate waits for the missing role and only the vote file is committed', () => {
  const root = atDesignGate();
  const r = approve(root, 'binh@cty.vn');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /waiting for: testlead \(ha@cty\.vn\)/);
  assert.equal(state(root).phase, 'design_approval');
  assert.deepEqual(git(root, ['show', '--name-only', '--format=', 'HEAD']).split('\n'), [
    'aiws/work/REQ-001/approvals/design-r1-binh-cty-vn.yaml',
  ]);
  assert.match(aiws(root, ['status', 'REQ-001']).out, /waiting for: testlead/);
  const choice = gateChoices(Workspace.open(root), loadState(Workspace.open(root), 'REQ-001'));
  assert.ok(
    choice.lines.some((l) => /^Waiting for: testlead \(ha@cty\.vn\)$/.test(l)),
    choice.lines.join('\n')
  );
  const second = approve(root, 'ha@cty.vn');
  assert.equal(second.status, 0, second.out);
  const st = state(root);
  assert.notEqual(st.phase, 'design_approval');
  const h = st.history.filter((e) => e.result === 'approved');
  assert.equal(h.length, 1);
  assert.deepEqual(h[0].voters, ['binh@cty.vn', 'ha@cty.vn']);
});

test('the same person may not vote twice in a round', () => {
  const root = atDesignGate();
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  const r = approve(root, 'binh@cty.vn');
  assert.notEqual(r.status, 0);
  assert.match(r.out, /binh@cty\.vn already approved this round/);
});

test('--as picks the slot; one person fills one slot; an unneeded role is refused', () => {
  const root = atDesignGate();
  // binh (techlead, inherits testlead) takes the testlead slot; the techlead slot stays open
  ok(root, ['approve', 'REQ-001', 'design', '--yes', '--as', 'testlead'], as('binh@cty.vn'));
  let r = approve(root, 'ha@cty.vn');
  assert.equal(r.status, 3, r.out);
  // binh already voted, so the techlead slot falls to the one who stands for it by inheritance
  assert.match(r.out, /holds none of the roles still missing here: techlead \(an@cty\.vn, o@cty\.vn\)/);
  r = approve(root, 'an@cty.vn', '--as', 'qa');
  assert.match(r.out, /'qa' is not needed at this gate \(needs: techlead, testlead\)/);
  r = approve(root, 'an@cty.vn', '--as', 'testlead');
  assert.match(r.out, /'testlead' was already approved this round by binh@cty\.vn/);
  r = approve(root, 'an@cty.vn');
  assert.equal(r.status, 0, r.out);
  assert.notEqual(state(root).phase, 'design_approval');
});

test('--final: a final say holder settles the gate alone with a reason; without it, it is an ordinary vote', () => {
  const root = atDesignGate();
  let r = approve(root, 'an@cty.vn', '--final');
  assert.notEqual(r.status, 0);
  assert.match(r.out, /--final needs the reason: -m/);
  r = approve(root, 'ha@cty.vn', '--final', '-m', 'urgent');
  assert.equal(r.status, 3, r.out);
  assert.match(r.out, /no role with the final say/);
  r = approve(root, 'an@cty.vn', '--final', '-m', 'urgent fix for the client');
  assert.equal(r.status, 0, r.out);
  assert.notEqual(state(root).phase, 'design_approval');
  const rec = git(root, ['show', 'HEAD:aiws/work/REQ-001/approvals/design-r1-an-cty-vn.yaml']);
  assert.match(rec, /final_say: true/);
  assert.match(rec, /notes: urgent fix for the client/);
});

test('a team techlead holds the final say only for the team', () => {
  const root = atDesignGate();
  ok(root, ['assign', 'REQ-001', '--team', 'team-2', '--yes'], as('o@cty.vn'));
  const r = approve(root, 'binh@cty.vn', '--final', '-m', 'x');
  assert.equal(r.status, 3, r.out);
});

test('a rejection ends the round: earlier votes do not count in the next one', () => {
  const root = atDesignGate();
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  ok(root, ['reject', 'REQ-001', 'design', '--yes', '-m', 'split the endpoint'], as('ha@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  assert.equal(state(root).phase, 'design_approval');
  assert.equal(state(root).gate_round.design, 2);
  const r = approve(root, 'ha@cty.vn');
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /waiting for: techlead/);
  assert.equal(state(root).phase, 'design_approval');
});

test('running again at the gate does not start a new round', () => {
  const root = atDesignGate();
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  assert.equal(state(root).gate_round.design, 1);
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  assert.notEqual(state(root).phase, 'design_approval');
});

test('a design changed after one vote invalidates the gate: the run sends it back for both votes', () => {
  const root = atDesignGate();
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  writeFile(root, 'aiws/work/REQ-001/02-design.md', 'changed after approval\n');
  git(root, ['commit', '-qam', 'edit design']);
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  const st = state(root);
  assert.equal(st.phase, 'design_approval');
  assert.ok(st.history.some((h) => h.result === 'approval_invalidated'));
});

test('a requirement approved before roles.yaml existed keeps its approval', () => {
  const root = makeWorkspace({ discover: true });
  ok(root, ['new', 'REQ-001']);
  ok(root, ['run', 'REQ-001']);
  ok(root, ['approve', 'REQ-001', 'design', '--yes']);
  const phase = state(root).phase;
  withTeams(root);
  ok(root, ['status', 'REQ-001'], as('an@cty.vn'));
  ok(root, ['check', 'approvals', '--req', 'REQ-001'], as('an@cty.vn'));
  assert.equal(state(root).phase, phase);
});

/** A team-1 requirement at the PR gate, its branch merged into main (pr needs techlead + tester). */
function atPrGate() {
  const root = atDesignGate();
  ok(root, ['approve', 'REQ-001', 'design', '--yes', '--final', '-m', 'design ok'], as('an@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  assert.equal(state(root).phase, 'pr_approval');
  mergeToMain(root);
  git(root, ['switch', '-q', 'aiws/REQ-001']);
  return root;
}

test('PR gate: the first vote waits on the knowledge branch, the second completes it', () => {
  const root = atPrGate();
  let r = aiws(root, ['approve', 'REQ-001', 'pr', '--yes'], as('binh@cty.vn'));
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /waiting for: tester \(lan@cty\.vn\)/);
  assert.equal(git(root, ['branch', '--show-current']), 'aiws/REQ-001-knowledge');
  assert.equal(state(root).phase, 'pr_approval');
  assert.deepEqual(git(root, ['show', '--name-only', '--format=', 'HEAD']).split('\n'), [
    'aiws/work/REQ-001/approvals/pr-r1-binh-cty-vn.yaml',
  ]);
  // the tester starts from the requirement branch: the vote of the techlead is on the knowledge branch
  git(root, ['switch', '-q', 'aiws/REQ-001']);
  r = aiws(root, ['approve', 'REQ-001', 'pr', '--yes'], as('lan@cty.vn'));
  assert.equal(r.status, 0, r.out);
  const st = state(root);
  assert.equal(st.phase, 'knowledge_update');
  assert.equal(st.branch, 'aiws/REQ-001-knowledge');
  assert.deepEqual(st.history.filter((h) => h.result === 'merged').at(-1).voters, ['binh@cty.vn', 'lan@cty.vn']);
});

test('PR gate: a third vote after the gate is complete is refused', () => {
  const root = atPrGate();
  ok(root, ['approve', 'REQ-001', 'pr', '--yes'], as('binh@cty.vn'));
  ok(root, ['approve', 'REQ-001', 'pr', '--yes'], as('lan@cty.vn'));
  const r = aiws(root, ['approve', 'REQ-001', 'pr', '--yes'], as('an@cty.vn'));
  assert.notEqual(r.status, 0);
  assert.match(r.out, /is in phase 'knowledge_update', not 'pr_approval'/);
});

test('board --mine: a requirement stops waiting on a person once they voted, and keeps waiting on the missing role', () => {
  const root = atDesignGate();
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  assert.match(ok(root, ['board', '--mine'], as('binh@cty.vn')).stdout, /Nothing waits on you/);
  assert.match(ok(root, ['board', '--mine'], as('ha@cty.vn')).stdout, /REQ-001.*approve\.design as testlead/);
  // lan (tester) may not approve the design at all
  assert.match(ok(root, ['board', '--mine'], as('lan@cty.vn')).stdout, /Nothing waits on you/);
});

test('review I4: votes that complete the gate together (a race) are finished by the next approve', () => {
  const root = atDesignGate();
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  // the testlead's vote arrived from another machine through a rebase: both records, the state still at the gate
  const mine = readFileRel(root, 'aiws/work/REQ-001/approvals/design-r1-binh-cty-vn.yaml');
  writeFile(
    root,
    'aiws/work/REQ-001/approvals/design-r1-ha-cty-vn.yaml',
    mine.replace(/binh@cty\.vn/g, 'ha@cty.vn').replace('role: techlead', 'role: testlead')
  );
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'vote', '--author', 'X <ha@cty.vn>']);
  assert.equal(state(root).phase, 'design_approval');
  assert.match(aiws(root, ['status', 'REQ-001']).out, /every vote is in: run `aiws approve REQ-001 design` to finish the gate/);
  const r = approve(root, 'lan@cty.vn');
  assert.equal(r.status, 3, 'finishing still needs approve.design');
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('an@cty.vn'));
  assert.notEqual(state(root).phase, 'design_approval');
});

test('review I7: a design approved while roles were off stays approved when roles.yaml adds needs', () => {
  const root = makeWorkspace({ discover: true });
  ok(root, ['new', 'REQ-001']);
  ok(root, ['run', 'REQ-001']);
  ok(root, ['approve', 'REQ-001', 'design', '--yes']);
  withTeams(root);
  ok(root, ['run', 'REQ-001'], as('an@cty.vn'));
  const st = state(root);
  assert.ok(!st.history.some((h) => h.result === 'approval_invalidated'), JSON.stringify(st.history.at(-1)));
  assert.notEqual(st.phase, 'design_approval');
});

function readFileRel(root, rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}
