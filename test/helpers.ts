import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { loadRepoAt } from '../src/core/config.ts';
import type { Repo } from '../src/core/config.ts';
import { generate } from '../src/core/render.ts';

export const CLI = join(import.meta.dirname, '..', 'src', 'cli.ts');

export interface TempRepo {
  root: string;
  repo: Repo;
  write(rel: string, content: string): void;
  cleanup(): void;
}

export const DEFAULT_MODULES = {
  core: { globs: ['src/core/**'], why: 'core logic', gate: true },
  cli: { globs: ['src/cli.ts', 'bin/**'], why: 'entrypoint', gate: false },
};

export function makeRepo(modules: Record<string, unknown> = DEFAULT_MODULES, extraConfig: Record<string, unknown> = {}): TempRepo {
  const root = mkdtempSync(join(tmpdir(), 'decision-wiki-'));
  const config = { version: 1, modules, ...extraConfig };
  mkdirSync(join(root, '.claude'), { recursive: true });
  writeFileSync(join(root, '.claude', 'decision-wiki.json'), JSON.stringify(config, null, 2));
  const repo = loadRepoAt(root);
  return {
    root,
    repo,
    write(rel, content) {
      const p = join(root, rel);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, content);
    },
    cleanup() {
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export interface RecordOpts {
  id: string;
  modules?: string[];
  supersedes?: string;
  statement?: string;
  rationale?: string;
  date?: string;
  session?: string;
  extraFrontmatter?: string;
}

export function recordText(o: RecordOpts): string {
  const modules = (o.modules ?? ['core']).map((m) => (m === '*' ? '"*"' : m)).join(', ');
  const lines = ['---', `id: ${o.id}`, `date: ${o.date ?? '2026-09-07T22:10:00Z'}`, `modules: [${modules}]`];
  if (o.supersedes) lines.push(`supersedes: ${o.supersedes}`);
  lines.push('provisional: false');
  if (o.session) lines.push(`session: ${o.session}`);
  if (o.extraFrontmatter) lines.push(o.extraFrontmatter);
  lines.push('---');
  lines.push('## Statement', o.statement ?? `Statement for ${o.id}`, '## Rationale', o.rationale ?? 'Because.', '## Alternatives', '', '## Evidence', '', '## Reversal conditions', '');
  return lines.join('\n') + '\n';
}

export function addRecord(t: TempRepo, o: RecordOpts): void {
  t.write(`decisions/${o.id}.md`, recordText(o));
}

/** Add records and render pages so the repo is lint-clean. */
export function seed(t: TempRepo, records: RecordOpts[]): void {
  for (const r of records) addRecord(t, r);
  generate(t.repo, new Date('2026-09-07T22:00:00Z'));
}
