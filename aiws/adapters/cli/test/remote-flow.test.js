import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeWorkspace, ok, state, git, bareRepo, tempDir, scenario, readFile, writeFile } from './helpers.js';
import { as, withTeams, join, TEAM_ROLES } from './roles-helpers.js';

// With roles.yaml on and a remote, every stop that waits for a person goes through the remote: the run pushes
// the branch, the person who decides pulls it, decides and pushes, and the next `aiws run` pulls the decision.

/** Machine A with a remote and roles on; `gates: false` drops the gates section (one approver is enough). */
function machineA({ gates = true } = {}) {
  const root = makeWorkspace({ discover: true });
  withTeams(root);
  if (!gates) {
    writeFile(root, 'aiws/config/roles.yaml', TEAM_ROLES.replace(/gates:[\s\S]*$/, ''));
    git(root, ['commit', '-qam', 'one approver per gate']);
  }
  const origin = bareRepo('aiws-origin-');
  git(root, ['remote', 'add', 'origin', origin]);
  git(root, ['push', '-q', 'origin', 'main']);
  return { root, origin };
}

/** Another machine: a clone of the remote on main, where `emails` joined. */
function machine(origin, ...emails) {
  const dir = tempDir('aiws-machine-');
  git(dir, ['clone', '-q', '-c', 'core.autocrlf=false', origin, '.']);
  git(dir, ['config', 'user.name', 'Tester']);
  git(dir, ['config', 'user.email', 'tester@example.com']);
  join(dir, ...emails);
  return dir;
}

test('one approver per gate: the run pushes, the approver approves from another machine, the next run pulls it', () => {
  const { root, origin } = machineA({ gates: false });
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], as('dung@cty.vn'));
  ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  assert.equal(state(root).phase, 'design_approval');
  assert.equal(git(origin, ['rev-parse', 'aiws/REQ-001']), git(root, ['rev-parse', 'aiws/REQ-001']), 'pushed at the gate');
  const b = machine(origin, 'binh@cty.vn');
  ok(b, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  assert.equal(git(origin, ['rev-parse', 'aiws/REQ-001']), git(b, ['rev-parse', 'HEAD']), 'the approval is pushed');
  // the developer just runs again: the approval comes down first
  const r = ok(root, ['run', 'REQ-001'], as('dung@cty.vn'));
  assert.match(r.out, /pulled .*aiws\/REQ-001/);
  assert.equal(state(root).phase, 'pr_approval', state(root).reason);
});

test('a question: the run pushes it, the person who may answer answers from another machine, the run pulls it', () => {
  const { root, origin } = machineA({ gates: false });
  const env = {
    ...as('dung@cty.vn').env,
    ...scenario({
      'developer-T2.js': `
        import { write, read, work } from './_lib.js';
        if (!read(work('questions.md')).includes('Trả lời')) {
          write(work('questions.md'), '# Câu hỏi T2\\n\\nNickname rỗng chuỗi "" thì hiển thị gì?\\n');
          process.exit(0);
        }
        await import(${JSON.stringify(new URL('./fixtures/scripted/developer-T2.js', import.meta.url).href)});
      `,
    }),
  };
  ok(root, ['new', 'REQ-001', '--team', 'team-1'], { env });
  ok(root, ['run', 'REQ-001'], { env });
  ok(root, ['approve', 'REQ-001', 'design', '--yes'], as('binh@cty.vn'));
  ok(root, ['run', 'REQ-001'], { env });
  assert.equal(state(root).phase, 'design_change_requested');
  assert.equal(git(origin, ['rev-parse', 'aiws/REQ-001']), git(root, ['rev-parse', 'aiws/REQ-001']), 'the question is pushed');
  const b = machine(origin, 'o@cty.vn');
  ok(b, ['answer', 'REQ-001', '--yes', '-m', 'Hien thi ten that'], as('o@cty.vn'));
  assert.equal(git(origin, ['rev-parse', 'aiws/REQ-001']), git(b, ['rev-parse', 'HEAD']), 'the answer is pushed');
  ok(root, ['run', 'REQ-001'], { env });
  assert.match(readFile(root, 'aiws/work/REQ-001/questions.md'), /Hien thi ten that/);
  assert.equal(state(root).phase, 'pr_approval', state(root).reason);
});

test('roles off: nothing is pushed at a gate, as before', () => {
  const root = makeWorkspace({ discover: true });
  const origin = bareRepo('aiws-origin-');
  git(root, ['remote', 'add', 'origin', origin]);
  git(root, ['push', '-q', 'origin', 'main']);
  ok(root, ['new', 'REQ-001']);
  ok(root, ['run', 'REQ-001']);
  assert.equal(git(origin, ['branch', '--list', 'aiws/REQ-001']), '');
});
