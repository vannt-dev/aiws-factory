import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { makeWorkspace, aiws, ok, state, git, bareRepo, tempDir, mergeToMain } from './helpers.js';
import { as, withTeams, join } from './roles-helpers.js';
import { Workspace } from '../src/workspace.js';
import { loadState } from '../src/state.js';
import { loadRolesFromDisk } from '../src/roles.js';
import { waitSince, waitOf, howLong, overdue, reminderMessage } from '../src/remind.js';

const HOUR = 3600 * 1000;
const later = (iso, hours) => new Date(Date.parse(iso) + hours * HOUR).toISOString();

/** Changes runtime.yaml and commits it: the requirement commands want a clean tree. */
function configure(root, patch) {
  const file = path.join(root, 'aiws', 'config', 'runtime.yaml');
  const rt = YAML.parse(fs.readFileSync(file, 'utf8'));
  Object.assign(rt, patch);
  fs.writeFileSync(file, YAML.stringify(rt));
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'configure']);
}

/** A notify command that appends what it was given to a file: cross-platform, no shell quoting to get right. */
function fileNotifier(root) {
  const script = path.join(root, 'notify.cjs');
  fs.writeFileSync(
    script,
    "const fs=require('fs');fs.appendFileSync(process.argv[2], JSON.stringify({argv: process.argv.slice(3), " +
      'message: process.env.AIWS_NOTIFY_MESSAGE, event: process.env.AIWS_NOTIFY_EVENT, req: process.env.AIWS_NOTIFY_REQ, ' +
      "phase: process.env.AIWS_NOTIFY_PHASE}) + '\\n');"
  );
  const out = path.join(root, 'notified.log');
  fs.appendFileSync(path.join(root, '.gitignore'), 'notify.cjs\nnotified.log\n');
  return {
    command: `node "${script}" "${out}" {event} {req}`,
    lines: () =>
      fs.existsSync(out)
        ? fs
            .readFileSync(out, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l))
        : [],
  };
}

test('the wait began at the last step of the orchestrator, not at a later note of a person', () => {
  const history = [
    { phase: 'new', result: 'created', by: 'An', at: '2026-11-01T08:00:00Z' },
    { phase: 'design_review', result: 'ok', at: '2026-11-01T09:00:00Z' },
  ];
  assert.equal(waitSince({ history }), '2026-11-01T09:00:00Z');
  const moved = [...history, { phase: 'design_approval', result: 'team_assigned', by: 'An', at: '2026-11-03T09:00:00Z' }];
  assert.equal(waitSince({ history: moved }), '2026-11-01T09:00:00Z');
  const budget = [...history, { phase: 'design_approval', result: 'budget_set', by: 'An', at: '2026-11-03T09:00:00Z' }];
  assert.equal(waitSince({ history: budget }), '2026-11-01T09:00:00Z');
  assert.equal(waitSince({ history: [] }), '');
  assert.equal(waitSince({}), '');
});

test('a wait is told in minutes, hours, then days', () => {
  assert.equal(howLong(20 * 60 * 1000), '20 min');
  assert.equal(howLong(26 * HOUR), '26 h');
  assert.equal(howLong(47 * HOUR), '47 h');
  assert.equal(howLong(72 * HOUR), '3 days');
  assert.equal(howLong(-5), '0 min');
});

test('remind lists a requirement only once its gate waited longer than the limit, and sends it', () => {
  const root = makeWorkspace({ discover: true });
  const notifier = fileNotifier(root);
  // `events` chooses what `aiws run` reports; a reminder asked for by hand is always sent
  configure(root, { notify: { command: notifier.command, events: ['blocked'] } });
  ok(root, ['new', 'REQ-001']);
  ok(root, ['run', 'REQ-001']);
  assert.equal(state(root).phase, 'design_approval');
  assert.equal(notifier.lines().length, 0);

  // a wait of a few seconds is under the default of 24 hours
  const young = ok(root, ['remind']);
  assert.match(young.stdout, /Nothing waits for a person longer than 24 h \(1 waits for less\)/);
  assert.equal(notifier.lines().length, 0);

  const dry = aiws(root, ['remind', '--older-than', '0', '--dry-run']);
  assert.equal(dry.status, 1, dry.out);
  assert.match(dry.stdout, /1 requirement\(s\) wait for a person longer than 0 h:/);
  assert.match(dry.stdout, /REQ-001 {2}\d+ min {2}approve\.design {2}-> aiws gate REQ-001/);
  assert.match(dry.stdout, /--dry-run: nothing sent/);
  assert.equal(notifier.lines().length, 0);

  const sent = aiws(root, ['remind', '--older-than', '0']);
  assert.equal(sent.status, 1, sent.out);
  assert.match(sent.stdout, /reminded \(command\)/);
  const lines = notifier.lines();
  assert.equal(lines.length, 1);
  assert.deepEqual(lines[0].argv, ['reminder', 'REQ-001']);
  assert.equal(lines[0].phase, 'design_approval');
  assert.match(lines[0].message, /^REQ-001: waits \d+ min for approve\.design - run: aiws gate REQ-001$/);
  // reminding changes nothing in the workspace
  assert.equal(git(root, ['status', '--porcelain']).trim(), '');

  // the same list, measured against a clock a day and a half ahead
  const ws = new Workspace(root);
  const since = waitSince(loadState(ws, 'REQ-001'));
  const at = (h) => overdue(new Workspace(root), { now: later(since, h), hours: 24 });
  assert.deepEqual([at(23).rows.length, at(23).younger], [0, 1]);
  const day = at(36);
  assert.equal(day.rows.length, 1);
  assert.equal(day.rows[0].req, 'REQ-001');
  assert.equal(day.rows[0].waited, '36 h');
  assert.equal(day.rows[0].since, since);

  // once approved, nothing waits
  ok(root, ['approve', 'REQ-001', 'design', '--yes']);
  assert.equal(overdue(new Workspace(root), { now: later(since, 100), hours: 24 }).rows.length, 0);
});

test('remind without a notify channel only lists, and says so', () => {
  const root = makeWorkspace({ discover: true });
  ok(root, ['new', 'REQ-001']);
  ok(root, ['run', 'REQ-001']);
  const r = aiws(root, ['remind', '--older-than=0']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.stdout, /REQ-001/);
  assert.match(r.stdout, /nothing sent: runtime\.yaml has no notify/);
});

test('remind refuses a limit that is not a number of hours', () => {
  const root = makeWorkspace();
  for (const bad of ['soon', '-1', '']) {
    const r = aiws(root, ['remind', `--older-than=${bad}`]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /--older-than takes a number of hours/);
  }
  assert.match(ok(root, ['remind', '--older-than', '0.5']).stdout, /Nothing waits for a person longer than 0\.5 h\./);
});

test('a blocked requirement and a question wait for a person too; a running or finished one does not', () => {
  const root = makeWorkspace({ discover: true });
  ok(root, ['new', 'REQ-001']);
  ok(root, ['run', 'REQ-001']);
  const ws = new Workspace(root);
  const st = loadState(ws, 'REQ-001');
  assert.deepEqual(waitOf(ws, st, null), { kind: 'gate', what: 'approve.design', who: '', next: 'aiws gate REQ-001' });
  const blocked = { ...st, phase: 'implementation', status: 'blocked', reason: 'task T1 failed 3 times' };
  assert.deepEqual(waitOf(ws, blocked, null), {
    kind: 'blocked',
    what: 'blocked: task T1 failed 3 times',
    who: '',
    next: 'aiws resume REQ-001',
  });
  const question = { ...st, phase: 'implementation', status: 'waiting_human' };
  assert.deepEqual(waitOf(ws, question, null), { kind: 'question', what: 'answer', who: '', next: 'aiws gate REQ-001' });
  assert.equal(waitOf(ws, { ...st, status: 'running' }, null), null);
  assert.equal(waitOf(ws, { ...st, status: 'done' }, null), null);
  assert.equal(waitOf(ws, { ...st, status: 'abandoned' }, null), null);
  assert.equal(waitOf(ws, { ...st, phase: 'gone', status: 'waiting_human' }, null), null);
});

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

test('with roles, a reminder names the roles still missing and the people who hold them', () => {
  const { root, origin } = machineA();
  const ws = new Workspace(root);
  const cfg = loadRolesFromDisk(ws);
  const st = loadState(ws, 'REQ-001');
  assert.equal(waitOf(ws, st, cfg).who, 'techlead (binh@cty.vn), testlead (ha@cty.vn)');
  const out = aiws(root, ['remind', '--older-than', '0', '--dry-run']).stdout;
  assert.match(out, /REQ-001 .*approve\.design: techlead \(binh@cty\.vn\), testlead \(ha@cty\.vn\) {2}-> aiws gate REQ-001/);

  // a requirement at a gate without `needs` waits on everyone who may take the decision
  const question = { ...st, phase: 'design_change_requested' };
  assert.equal(waitOf(ws, question, cfg).who, 'an@cty.vn, o@cty.vn');
  const blocked = { ...st, phase: 'implementation', status: 'blocked', reason: 'x' };
  assert.equal(waitOf(ws, blocked, cfg).who, 'an@cty.vn, o@cty.vn, binh@cty.vn, dung@cty.vn');

  // a machine that has the requirement only as a remote branch (a scheduled job on main) reminds too
  const ci = tempDir('aiws-machine-');
  git(ci, ['clone', '-q', '-c', 'core.autocrlf=false', origin, '.']);
  git(ci, ['config', 'user.name', 'Tester']);
  git(ci, ['config', 'user.email', 'tester@example.com']);
  const far = aiws(ci, ['remind', '--older-than', '0', '--dry-run']);
  assert.equal(far.status, 1, far.out);
  assert.match(far.stdout, /REQ-001 .*approve\.design: techlead \(binh@cty\.vn\), testlead \(ha@cty\.vn\)/);
  assert.match(far.stdout, /on origin\/aiws\/REQ-001, as of the last git fetch/);

  // a vote on the remote leaves only the other role
  join(ci, 'ha@cty.vn');
  ok(ci, ['approve', 'REQ-001', 'design', '--yes'], as('ha@cty.vn'));
  const other = tempDir('aiws-machine-');
  git(other, ['clone', '-q', '-c', 'core.autocrlf=false', origin, '.']);
  const rows = overdue(new Workspace(other), { now: later(waitSince(st), 30), hours: 24 }).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].who, 'techlead (binh@cty.vn)');
  assert.equal(reminderMessage(rows[0]), 'waits 30 h for approve.design: techlead (binh@cty.vn) - run: aiws gate REQ-001');
});

test('a checkout of main follows the remote branch of a requirement whose pull request was merged', () => {
  const root = makeWorkspace({ discover: true });
  const origin = bareRepo('aiws-origin-');
  git(root, ['remote', 'add', 'origin', origin]);
  git(root, ['push', '-q', 'origin', 'main']);
  ok(root, ['new', 'REQ-001']);
  ok(root, ['run', 'REQ-001']);
  ok(root, ['approve', 'REQ-001', 'design', '--yes']);
  ok(root, ['run', 'REQ-001']);
  assert.equal(state(root).phase, 'pr_approval');
  const since = waitSince(state(root));
  git(root, ['push', '-q', 'origin', 'aiws/REQ-001']);
  mergeToMain(root);
  git(root, ['push', '-q', 'origin', 'main']);

  // main now holds the state the requirement had at the PR gate: it does wait for approve.pr
  const clone = () => {
    const dir = tempDir('aiws-machine-');
    git(dir, ['clone', '-q', '-c', 'core.autocrlf=false', origin, '.']);
    return overdue(new Workspace(dir), { now: later(since, 30), hours: 24 }).rows;
  };
  const rows = clone();
  assert.deepEqual(
    rows.map((r) => [r.req, r.what]),
    [['REQ-001', 'approve.pr']]
  );

  // the gate is passed on the knowledge branch; main still says pr_approval, and must not be believed
  ok(root, ['approve', 'REQ-001', 'pr', '--yes']);
  git(root, ['push', '-q', 'origin', 'aiws/REQ-001-knowledge']);
  assert.deepEqual(clone(), []);
});

test('help lists remind, and it runs inside an AI session (it decides nothing)', () => {
  const root = makeWorkspace();
  assert.match(aiws(root, ['help']).stdout, /aiws remind \[--older-than HOURS\] \[--dry-run\]/);
  const r = aiws(root, ['remind'], { env: { CLAUDECODE: '1' } });
  assert.equal(r.status, 0, r.out);
  assert.match(r.stdout, /Nothing waits for a person longer than 24 h\./);
});
