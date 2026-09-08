import { execFileSync } from 'node:child_process';
import type { Repo } from './config.ts';
import { gatedModules, modulesForPaths } from './modules.ts';

export interface CheckResult {
  ok: boolean;
  /** Gated modules that changed. */
  gatedChanged: string[];
  /** All modules that changed. */
  changed: string[];
  /** Decision record paths added in the range. */
  decisionsAdded: string[];
}

function underDecisions(repo: Repo, rel: string): boolean {
  const d = repo.config.paths.decisionsDir;
  return rel.startsWith(d + '/') && /\/D-\d{4}\.md$/.test(rel);
}

/**
 * Pure core: a gated module changed with no decision record added fails.
 * Ungated modules never fail. Both inputs are repo-relative paths.
 */
export function check(repo: Repo, changedFiles: Iterable<string>, addedFiles: Iterable<string>): CheckResult {
  const changed = modulesForPaths(repo, changedFiles);
  const gatedChanged = gatedModules(repo, changed);
  const decisionsAdded = [...addedFiles].filter((p) => underDecisions(repo, p));
  const ok = gatedChanged.length === 0 || decisionsAdded.length > 0;
  return { ok, gatedChanged, changed, decisionsAdded };
}

function gitLines(repo: Repo, args: string[]): string[] {
  const out = execFileSync('git', args, { cwd: repo.root, encoding: 'utf8' });
  return out.split('\n').map((l) => l.trim()).filter((l) => l !== '');
}

/** CI form: diff base..head via git. */
export function checkRange(repo: Repo, base: string, head: string): CheckResult {
  const range = `${base}..${head}`;
  const changed = gitLines(repo, ['diff', '--name-only', range]);
  const added = gitLines(repo, ['diff', '--name-only', '--diff-filter=A', range]);
  return check(repo, changed, added);
}

export function formatCheck(result: CheckResult): string {
  if (result.ok) {
    if (result.gatedChanged.length === 0) return 'ok: no gated module changed';
    return `ok: gated module(s) ${result.gatedChanged.join(', ')} changed and ${result.decisionsAdded.length} decision record(s) added`;
  }
  return `fail: gated module(s) ${result.gatedChanged.join(', ')} changed but no decision record was added; record one with /decision-wiki:decide`;
}
