import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Repo } from './config.ts';

export interface SessionState {
  startedAt: string;
  surfaced: string[];
  touched: string[];
  stopBlocked: boolean;
}

export const STATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function safeSessionId(sessionId: string): string {
  const id = sessionId.replace(/[^A-Za-z0-9._-]/g, '_');
  return id === '' ? 'unknown' : id;
}

export function statePath(repo: Repo, sessionId: string): string {
  return join(repo.stateDir, `${safeSessionId(sessionId)}.json`);
}

export function newState(now: Date): SessionState {
  return { startedAt: now.toISOString(), surfaced: [], touched: [], stopBlocked: false };
}

/** Load the session state, creating a fresh one (not yet persisted) when absent or unreadable. */
export function loadState(repo: Repo, sessionId: string, now: Date): SessionState {
  const p = statePath(repo, sessionId);
  if (!existsSync(p)) return newState(now);
  try {
    const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<SessionState>;
    return {
      startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : now.toISOString(),
      surfaced: Array.isArray(raw.surfaced) ? raw.surfaced.map(String) : [],
      touched: Array.isArray(raw.touched) ? raw.touched.map(String) : [],
      stopBlocked: raw.stopBlocked === true,
    };
  } catch {
    return newState(now);
  }
}

export function saveState(repo: Repo, sessionId: string, state: SessionState): void {
  mkdirSync(repo.stateDir, { recursive: true });
  writeFileSync(statePath(repo, sessionId), JSON.stringify(state, null, 2) + '\n');
}

/** Delete state files older than `maxAgeMs`; returns the number removed. */
export function pruneState(repo: Repo, now: Date, maxAgeMs: number = STATE_MAX_AGE_MS): number {
  if (!existsSync(repo.stateDir)) return 0;
  let removed = 0;
  for (const name of readdirSync(repo.stateDir)) {
    if (!name.endsWith('.json')) continue;
    const p = join(repo.stateDir, name);
    try {
      if (now.getTime() - statSync(p).mtimeMs > maxAgeMs) {
        unlinkSync(p);
        removed++;
      }
    } catch {
      // ignore: pruning is best-effort
    }
  }
  return removed;
}
