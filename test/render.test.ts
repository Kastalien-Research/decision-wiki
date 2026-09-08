import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { contentHash, loadLedger } from '../src/core/ledger.ts';
import { lint } from '../src/core/lint.ts';
import { generate, parsePage, renderInjection, renderModulePage } from '../src/core/render.ts';
import { addRecord, makeRepo } from './helpers.ts';
import type { TempRepo } from './helpers.ts';

const NOW = new Date('2026-09-07T22:00:00Z');

describe('render', () => {
  let t: TempRepo;
  before(() => {
    t = makeRepo();
    addRecord(t, { id: 'D-0001', modules: ['core'], statement: 'Old way' });
    addRecord(t, { id: 'D-0002', modules: ['core', 'cli'], statement: 'Shared choice' });
    addRecord(t, { id: 'D-0003', modules: ['core'], supersedes: 'D-0001', statement: 'New way' });
    addRecord(t, { id: 'D-0004', modules: ['*'], statement: 'Global rule' });
  });
  after(() => t.cleanup());

  it('renders governing decisions, history, edges, and global blocks with matching hashes', () => {
    const ledger = loadLedger(t.repo);
    const { text } = renderModulePage(t.repo, ledger, 'core', null, NOW);
    const page = parsePage(text);
    assert.equal(page.frontmatter.module, 'core');
    assert.deepEqual(page.frontmatter.globs, ['src/core/**']);
    assert.equal(page.frontmatter.gate, true);
    const decisions = page.blocks.get('decisions') ?? '';
    assert.match(decisions, /### \[D-0003\] New way/);
    assert.match(decisions, /### \[D-0002\] Shared choice/);
    assert.doesNotMatch(decisions, /### \[D-0001\]/);
    assert.match(decisions, /### History\n\n- \[D-0001\] Old way \(superseded by \[D-0003\]\)/);
    assert.match(page.blocks.get('edges') ?? '', /\[D-0002\] shared with \[\[cli\]\]/);
    assert.match(page.blocks.get('global') ?? '', /\[D-0004\] Global rule/);
    const hashes = page.frontmatter.generated_hashes as Record<string, string>;
    for (const name of ['decisions', 'edges', 'global']) {
      assert.equal(hashes[name], contentHash(page.blocks.get(name) ?? ''), `hash for ${name}`);
    }
  });

  it('generate is idempotent and preserves a curated preamble', () => {
    const first = generate(t.repo, NOW);
    assert.deepEqual(first.sort(), ['decisions/.index.json', 'docs/wiki/cli.md', 'docs/wiki/core.md', 'docs/wiki/index.md']);
    const snapshot = () =>
      Object.fromEntries(readdirSync(join(t.root, 'docs', 'wiki')).map((n) => [n, readFileSync(join(t.root, 'docs', 'wiki', n), 'utf8')]));
    const before = snapshot();
    const second = generate(t.repo, new Date('2030-01-01T00:00:00Z'));
    assert.deepEqual(second, []);
    assert.deepEqual(snapshot(), before);

    const corePath = join(t.root, 'docs', 'wiki', 'core.md');
    const edited = readFileSync(corePath, 'utf8').replace(/_No curated preamble yet[^\n]*\n/, 'Core exists because [D-0003]; see [[cli]].\n');
    writeFileSync(corePath, edited);
    assert.deepEqual(generate(t.repo, NOW), []);
    addRecord(t, { id: 'D-0005', modules: ['core'], statement: 'Another' });
    assert.deepEqual(generate(t.repo, new Date('2026-09-08T00:00:00Z')), ['docs/wiki/core.md', 'docs/wiki/index.md', 'decisions/.index.json']);
    const after = readFileSync(corePath, 'utf8');
    assert.match(after, /^Core exists because \[D-0003\]; see \[\[cli\]\]\.$/m);
    assert.match(after, /\[D-0005\] Another/);
    assert.match(after, /generated_at: 2026-09-08T00:00:00.000Z/);
  });

  it('generate preserves prose between and after generated blocks, and foreign frontmatter keys (H5)', () => {
    const corePath = join(t.root, 'docs', 'wiki', 'core.md');
    const original = readFileSync(corePath, 'utf8');
    const withProse = original
      .replace('---\nmodule: core', '---\nowner: platform-team\nmodule: core')
      .replace('<!-- END GENERATED: decisions -->\n', '<!-- END GENERATED: decisions -->\n\nBetween-block commentary on [D-0003].\n')
      .concat('\nTrailing notes after the last block; see [[cli]].\n');
    writeFileSync(corePath, withProse);
    assert.deepEqual(generate(t.repo, NOW), [], 'prose alone does not trigger a rewrite');
    assert.equal(readFileSync(corePath, 'utf8'), withProse);
    assert.deepEqual(lint(t.repo, true).findings, [], 'prose outside blocks is not a lint finding');

    addRecord(t, { id: 'D-0006', modules: ['core'], statement: 'Yet another' });
    generate(t.repo, new Date('2026-09-09T00:00:00Z'));
    const after = readFileSync(corePath, 'utf8');
    assert.match(after, /^owner: platform-team$/m);
    assert.match(after, /<!-- END GENERATED: decisions -->\n\nBetween-block commentary on \[D-0003\]\.\n/);
    assert.match(after, /\nTrailing notes after the last block; see \[\[cli\]\]\.\n$/);
    assert.match(after, /\[D-0006\] Yet another/);
    const stripBlocks = (s: string) => s.replace(/<!-- BEGIN GENERATED: ([a-z]+) -->\n[\s\S]*?\n<!-- END GENERATED: \1 -->/g, '<BLOCK>').replace(/^generated_hashes:\n(?: {2}.*\n)+/m, '').replace(/^generated_at: .*\n/m, '');
    assert.equal(stripBlocks(after), stripBlocks(withProse), 'every byte outside blocks and owned frontmatter keys is unchanged');
    assert.deepEqual(lint(t.repo, true).findings, []);
  });

  it('generate appends a missing block at the end of the page (H5)', () => {
    const corePath = join(t.root, 'docs', 'wiki', 'core.md');
    const text = readFileSync(corePath, 'utf8');
    const without = text.replace(/\n<!-- BEGIN GENERATED: global -->\n[\s\S]*?\n<!-- END GENERATED: global -->\n/, '\n');
    writeFileSync(corePath, without);
    assert.deepEqual(generate(t.repo, NOW), ['docs/wiki/core.md']);
    const after = readFileSync(corePath, 'utf8');
    assert.match(after, /<!-- END GENERATED: global -->\n$/);
    assert.match(after, /Trailing notes after the last block/);
    assert.deepEqual(lint(t.repo, true).findings, []);
  });

  it('index page has one row per module and counts', () => {
    const index = readFileSync(join(t.root, 'docs', 'wiki', 'index.md'), 'utf8');
    assert.match(index, /\| \[\[core\]\] \| yes \| 4 \| `src\/core\/\*\*` \| core logic \|/);
    assert.match(index, /\| \[\[cli\]\] \| no \| 1 \| `src\/cli\.ts`, `bin\/\*\*` \| entrypoint \|/);
    assert.match(index, /Global decisions: 1\. Decisions mapped to no configured module: 0\. Total records: 6\./);
  });

  it('injection leads with the preamble, never sends frontmatter, and drops only global when large', () => {
    const ledger = loadLedger(t.repo);
    const whole = renderInjection(t.repo, ledger, ['core'], NOW);
    assert.match(whole, /^# Decision context for module "core" \(docs\/wiki\/core\.md\)\n\nCore exists because \[D-0003\]/);
    assert.doesNotMatch(whole, /generated_hashes|generated_at|^---$/m);
    assert.match(whole, /## Decisions[\s\S]*## Edges[\s\S]*## Global/);
    assert.doesNotMatch(whole, /BEGIN GENERATED/);
    assert.match(whole, /Retry the edit now; it will be allowed\.$/);

    const seedBig = (r: ReturnType<typeof makeRepo>) => {
      addRecord(r, { id: 'D-0001', modules: ['core'], statement: 'x'.repeat(400), rationale: 'y'.repeat(400) });
      addRecord(r, { id: 'D-0002', modules: ['cli'], statement: 'short' });
      addRecord(r, { id: 'D-0003', modules: ['*'], statement: 'global one' });
      generate(r.repo, NOW);
    };
    // Over the wholesale budget but under the injection cap: preamble and decisions stay, global becomes a pointer.
    const small = makeRepo(undefined, { budgets: { injectionBytes: 8192, pageWholesaleBytes: 300 } });
    try {
      seedBig(small);
      const inj = renderInjection(small.repo, loadLedger(small.repo), ['core', 'cli'], NOW);
      assert.match(inj, /^# Decision context for module "core" \(docs\/wiki\/core\.md\)\n\n(?!---)/);
      assert.match(inj, /Global decisions omitted for size; read docs\/wiki\/core\.md/);
      assert.doesNotMatch(inj, /global one/);
      assert.match(inj, /x{400}/);
      assert.ok(statSync(join(small.root, 'docs', 'wiki', 'core.md')).size > 300);
    } finally {
      small.cleanup();
    }
    // Over the injection cap: byte-truncated with a marker, still ending with the retry line.
    const tiny = makeRepo(undefined, { budgets: { injectionBytes: 1200, pageWholesaleBytes: 300 } });
    try {
      seedBig(tiny);
      const inj = renderInjection(tiny.repo, loadLedger(tiny.repo), ['core', 'cli'], NOW);
      assert.match(inj, /\[truncated to 1200 bytes; read docs\/wiki\/core\.md, docs\/wiki\/cli\.md/);
      assert.match(inj, /Retry the edit now; it will be allowed\.$/);
      assert.ok(Buffer.byteLength(inj) <= 1200, `injection is ${Buffer.byteLength(inj)} bytes`);
    } finally {
      tiny.cleanup();
    }
  });
});
