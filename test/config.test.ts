import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ConfigError, findRepoRoot, loadRepo, validateConfig } from '../src/core/config.ts';

const base = { version: 1, modules: { core: { globs: ['src/**'] } } };

describe('config', () => {
  it('applies defaults for paths, budgets, why, and gate', () => {
    const c = validateConfig(base);
    assert.deepEqual(c.paths, { decisionsDir: 'decisions', wikiDir: 'docs/wiki', stateDir: '.claude/state/decision-wiki' });
    assert.deepEqual(c.budgets, { injectionBytes: 8192, pageWholesaleBytes: 4096 });
    assert.deepEqual(c.modules.core, { globs: ['src/**'], why: '', gate: false });
  });

  it('rejects a bad module name with a specific message', () => {
    assert.throws(() => validateConfig({ ...base, modules: { Core_1: { globs: ['x'] } } }), (e: unknown) => e instanceof ConfigError && /module name "Core_1" does not match/.test(e.message));
  });

  it('rejects empty globs', () => {
    assert.throws(() => validateConfig({ ...base, modules: { core: { globs: [] } } }), /globs must be a non-empty array/);
  });

  it('rejects budgets out of range or inverted', () => {
    assert.throws(() => validateConfig({ ...base, budgets: { injectionBytes: 10 } }), /budgets\.injectionBytes out of range/);
    assert.throws(() => validateConfig({ ...base, budgets: { injectionBytes: 1000, pageWholesaleBytes: 2000 } }), /must not exceed/);
  });

  it('rejects unsupported versions and absolute paths', () => {
    assert.throws(() => validateConfig({ ...base, version: 2 }), /unsupported config version/);
    assert.throws(() => validateConfig({ ...base, paths: { wikiDir: '/abs' } }), /relative path/);
  });

  it('finds the repo root by walking up from a nested directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'decision-wiki-cfg-'));
    try {
      mkdirSync(join(root, '.claude'), { recursive: true });
      writeFileSync(join(root, '.claude', 'decision-wiki.json'), JSON.stringify(base));
      const nested = join(root, 'src', 'core');
      mkdirSync(nested, { recursive: true });
      assert.equal(findRepoRoot(nested), root);
      assert.equal(loadRepo(nested).root, root);
      assert.equal(findRepoRoot(mkdtempSync(join(tmpdir(), 'no-config-'))), null);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
