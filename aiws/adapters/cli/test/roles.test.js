import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { loadRoles, validateRoles, rolesOf, can, holders, hasFinalSay } from '../src/roles.js';
import { makeWorkspace, aiws, writeFile, KIT } from './helpers.js';

export const SAMPLE_ROLES = `
roles:
  developer: { can: [new, run, resume, stop] }
  tester:    { can: [approve.pr] }
  testlead:  { inherits: [tester], can: [approve.design, reject] }
  brse:      { can: [new.from-issue, new.from-doc, answer] }
  techlead:  { inherits: [developer, testlead], can: [approve.design, reject, redesign, revise], final_say: true }
  owner:     { inherits: [techlead, brse], can: [abandon, unlock, assign] }
  pm:        { inherits: [owner], final_say: true }
members:
  pm:   [AN@cty.vn]
  brse: [khoa@cty.vn]
teams:
  thanh-toan:
    techlead:  [binh@cty.vn]
    developer: [dung@cty.vn, em@cty.vn]
    testlead:  [ha@cty.vn]
    tester:    [lan@cty.vn]
gates:
  design: { needs: [techlead, testlead] }
  pr:     { needs: [techlead, tester] }
`;

/** A loader over an in-memory config dir: { 'roles.yaml': text, 'teams/team-1.yaml': text }. */
function load(files) {
  return loadRoles(
    (rel) => files[rel] ?? null,
    () =>
      Object.keys(files)
        .filter((f) => f.startsWith('teams/'))
        .map((f) => f.slice('teams/'.length))
  );
}

test('rolesOf expands inheritance within the team of the requirement, case-insensitively', () => {
  const cfg = load({ 'roles.yaml': SAMPLE_ROLES });
  const binh = rolesOf(cfg, 'binh@cty.vn', 'thanh-toan');
  for (const r of ['techlead', 'developer', 'testlead', 'tester']) assert.ok(binh.has(r), r);
  assert.equal(rolesOf(cfg, 'binh@cty.vn', 'tai-khoan').size, 0);
  assert.equal(rolesOf(cfg, 'binh@cty.vn', null).size, 0);
  const an = rolesOf(cfg, 'an@CTY.vn', null);
  for (const r of ['pm', 'owner', 'techlead', 'brse', 'tester']) assert.ok(an.has(r), r);
});

test('can follows the role actions, and reject covers both gates', () => {
  const cfg = load({ 'roles.yaml': SAMPLE_ROLES });
  assert.equal(can(cfg, 'dung@cty.vn', 'thanh-toan', 'approve.design'), false);
  assert.equal(can(cfg, 'dung@cty.vn', 'thanh-toan', 'run'), true);
  assert.equal(can(cfg, 'ha@cty.vn', 'thanh-toan', 'approve.design'), true);
  assert.equal(can(cfg, 'binh@cty.vn', 'thanh-toan', 'reject.pr'), true);
  assert.equal(can(cfg, 'lan@cty.vn', 'thanh-toan', 'reject.design'), false);
  assert.equal(can(cfg, 'nobody@cty.vn', 'thanh-toan', 'run'), false);
});

test('holders and hasFinalSay', () => {
  const cfg = load({ 'roles.yaml': SAMPLE_ROLES });
  assert.deepEqual(holders(cfg, 'tester', 'thanh-toan').sort(), ['an@cty.vn', 'binh@cty.vn', 'ha@cty.vn', 'lan@cty.vn']);
  assert.deepEqual(holders(cfg, 'techlead', null), ['an@cty.vn']);
  assert.equal(hasFinalSay(cfg, 'binh@cty.vn', 'thanh-toan'), true);
  assert.equal(hasFinalSay(cfg, 'binh@cty.vn', null), false);
  assert.equal(hasFinalSay(cfg, 'ha@cty.vn', 'thanh-toan'), false);
});

test('validateRoles names every problem', () => {
  const raw = YAML.parse(`
roles:
  a: { inherits: [b], can: [aprove.pr] }
  b: { inherits: [a], final_say: yes-please }
members:
  qa: [x@y]
teams:
  "bad name": { a: [x@y] }
gates:
  design: { needs: [ghost] }
`);
  const problems = validateRoles(raw).join('\n');
  assert.match(problems, /cycle: a -> b -> a/);
  assert.match(problems, /unknown action 'aprove\.pr'/);
  assert.match(problems, /unknown role 'qa'/);
  assert.match(problems, /team name 'bad name'/);
  assert.match(problems, /unknown role 'ghost'/);
  assert.match(problems, /final_say/);
});

test('team files: loaded by file name, may not repeat a team of roles.yaml or use an unknown role', () => {
  const cfg = load({ 'roles.yaml': SAMPLE_ROLES, 'teams/team-1.yaml': 'tester: [Minh@cty.vn]\ntechlead: [chi@cty.vn]\n' });
  assert.deepEqual(cfg.teams['team-1'].tester, ['minh@cty.vn']);
  assert.ok(rolesOf(cfg, 'chi@cty.vn', 'team-1').has('techlead'));
  assert.throws(
    () => load({ 'roles.yaml': SAMPLE_ROLES, 'teams/thanh-toan.yaml': 'tester: [a@b]\n' }),
    /team 'thanh-toan' is declared in roles\.yaml and teams\/thanh-toan\.yaml/
  );
  assert.throws(() => load({ 'roles.yaml': SAMPLE_ROLES, 'teams/team-1.yaml': 'qa: [a@b]\n' }), /teams\/team-1\.yaml: unknown role 'qa'/);
  assert.throws(
    () => load({ 'roles.yaml': SAMPLE_ROLES, 'teams/team-1.yaml': 'roles: { x: {} }\n' }),
    /teams\/team-1\.yaml: unknown role 'roles'/
  );
});

test('no roles.yaml means roles are off', () => {
  assert.equal(load({}), null);
  assert.equal(load({ 'teams/team-1.yaml': 'tester: [a@b]\n' }), null);
});

test('aiws check roles: off, ok, and a broken team file', () => {
  const root = makeWorkspace();
  let r = aiws(root, ['check', 'roles']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /roles: off/);
  writeFile(root, 'aiws/config/roles.yaml', SAMPLE_ROLES);
  r = aiws(root, ['check', 'roles']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /roles ok \(7 roles, 1 team\)/);
  writeFile(root, 'aiws/config/teams/team-1.yaml', 'qa: [a@b]\n');
  r = aiws(root, ['check', 'roles']);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /teams\/team-1\.yaml: unknown role 'qa'/);
});

test('the shipped examples are valid and do not switch roles on', () => {
  const root = makeWorkspace();
  assert.ok(fs.existsSync(path.join(root, 'aiws/config/roles.example.yaml')), 'the kit carries the example');
  assert.match(aiws(root, ['check', 'roles']).out, /roles: off/, 'an example alone keeps roles off');
  writeFile(root, 'aiws/config/roles.yaml', fs.readFileSync(path.join(KIT, 'config', 'roles.example.yaml'), 'utf8'));
  fs.renameSync(path.join(root, 'aiws/config/teams/team-1.example.yaml'), path.join(root, 'aiws/config/teams/team-1.yaml'));
  const r = aiws(root, ['check', 'roles']);
  assert.equal(r.status, 0, r.out);
  assert.match(r.out, /roles ok/);
});
