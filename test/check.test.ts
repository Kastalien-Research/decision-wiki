import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { after, before, describe, it } from 'node:test';
import { check, checkRange, formatCheck } from '../src/core/check.ts';
import { makeRepo } from './helpers.ts';
import type { TempRepo } from './helpers.ts';

describe('check', () => {
  let t: TempRepo;
  before(() => {
    t = makeRepo();
  });
  after(() => t.cleanup());

  it('passes when no gated module changed', () => {
    const r = check(t.repo, ['src/cli.ts', 'README.md'], []);
    assert.equal(r.ok, true);
    assert.deepEqual(r.changed, ['cli']);
    assert.deepEqual(r.gatedChanged, []);
    assert.match(formatCheck(r), /^ok: no gated module changed/);
  });

  it('fails when a gated module changed with no record added', () => {
    const r = check(t.repo, ['src/core/ledger.ts'], ['README.md']);
    assert.equal(r.ok, false);
    assert.deepEqual(r.gatedChanged, ['core']);
    assert.match(formatCheck(r), /^fail: gated module\(s\) core changed but no decision record was added/);
  });

  it('passes when a gated module changed and a record was added', () => {
    const r = check(t.repo, ['src/core/ledger.ts', 'decisions/D-0004.md'], ['decisions/D-0004.md']);
    assert.equal(r.ok, true);
    assert.deepEqual(r.decisionsAdded, ['decisions/D-0004.md']);
  });

  it('ignores non-record files under the decisions dir and edits to the wiki', () => {
    assert.equal(check(t.repo, ['src/core/a.ts'], ['decisions/.index.json']).ok, false);
    assert.equal(check(t.repo, ['docs/wiki/core.md'], []).ok, true);
  });

  it('checkRange reads the git diff between two refs', () => {
    const git = (...args: string[]) => execFileSync('git', args, { cwd: t.root, encoding: 'utf8' }).trim();
    git('init', '-q', '.');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'test');
    t.write('src/core/a.ts', 'export const a = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'base');
    const base = git('rev-parse', 'HEAD');
    t.write('src/core/a.ts', 'export const a = 2;\n');
    git('commit', '-q', '-am', 'change core');
    const head1 = git('rev-parse', 'HEAD');
    assert.equal(checkRange(t.repo, base, head1).ok, false);
    t.write('decisions/D-0001.md', '---\nid: D-0001\n---\n## Statement\ns\n## Rationale\nr\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'record');
    const head2 = git('rev-parse', 'HEAD');
    const r = checkRange(t.repo, base, head2);
    assert.equal(r.ok, true);
    assert.deepEqual(r.decisionsAdded, ['decisions/D-0001.md']);
  });
});
