// Per-session state: <stateDir>/<session_id>.json.
//
// The Stop hook decides "new this session" from `knownIds` (the ledger ids snapshotted when
// the state file was created) and the record's `session` field, never from file times.
// Writes are serialised with a lock directory, merged with what is on disk, and published
// with a temp-file rename so concurrent hook processes cannot lose each other's updates.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Repo } from './config.ts';
import { ledgerIds } from './ledger.ts';

export interface SessionState {
  /** Informational only: when the state file was created (ISO, millisecond precision). */
  startedAt: string;
  /** Ledger ids that existed when the state file was created. Never used for time comparison. */
  knownIds: string[];
  /** Modules whose page has been injected this session. */
  surfaced: string[];
  /** Repo-relative files edited this session (after the first-touch deny). */
  touched: string[];
  /** Gated modules Stop has already blocked for; a module set blocks once. */
  stopBlockedFor: string[];
}

export const STATE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const LOCK_TIMEOUT_MS = 2000;
const LOCK_STALE_MS = 10_000;

function safeSessionId(sessionId: string): string {
  const id = sessionId.replace(/[^A-Za-z0-9._-]/g, '_');
  return id === '' ? 'unknown' : id;
}

export function statePath(repo: Repo, sessionId: string): string {
  return join(repo.stateDir, `${safeSessionId(sessionId)}.json`);
}

/** A fresh state whose knownIds snapshot is taken from the ledger directory right now. */
export function newState(repo: Repo, now: Date): SessionState {
  return { startedAt: now.toISOString(), knownIds: ledgerIds(repo), surfaced: [], touched: [], stopBlockedFor: [] };
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : [];
}

function normalise(raw: Partial<SessionState> & { stopBlocked?: unknown }, now: Date): SessionState {
  return {
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : now.toISOString(),
    knownIds: strings(raw.knownIds),
    surfaced: strings(raw.surfaced),
    touched: strings(raw.touched),
    stopBlockedFor: strings(raw.stopBlockedFor),
  };
}

/** Read the state file, or null when it is absent or unreadable. */
export function readState(repo: Repo, sessionId: string, now: Date): SessionState | null {
  const p = statePath(repo, sessionId);
  if (!existsSync(p)) return null;
  try {
    return normalise(JSON.parse(readFileSync(p, 'utf8')) as Partial<SessionState>, now);
  } catch {
    return null;
  }
}

/**
 * Load the session state, creating and persisting a fresh one (knownIds snapshot taken now)
 * when the file is absent. Every hook that needs state goes through this, so a session that
 * skipped SessionStart still gets a snapshot taken before its first edit.
 */
export function loadOrCreateState(repo: Repo, sessionId: string, now: Date): SessionState {
  const existing = readState(repo, sessionId, now);
  if (existing) return existing;
  const fresh = newState(repo, now);
  saveState(repo, sessionId, fresh);
  return fresh;
}

function union(a: string[], b: string[]): string[] {
  const out = [...a];
  for (const x of b) if (!out.includes(x)) out.push(x);
  return out;
}

/** Merge the in-memory state over what is on disk: arrays are unioned, knownIds from disk wins. */
export function mergeState(disk: SessionState | null, mem: SessionState): SessionState {
  if (!disk) return mem;
  return {
    startedAt: disk.startedAt,
    knownIds: disk.knownIds,
    surfaced: union(disk.surfaced, mem.surfaced),
    touched: union(disk.touched, mem.touched),
    stopBlockedFor: union(disk.stopBlockedFor, mem.stopBlockedFor),
  };
}

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/** Acquire a lock directory next to the state file. Returns a release function, or null on timeout. */
function acquireLock(lockDir: string): (() => void) | null {
  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  for (;;) {
    try {
      mkdirSync(lockDir);
      return () => {
        try {
          rmSync(lockDir, { recursive: true, force: true });
        } catch {
          // best effort
        }
      };
    } catch {
      try {
        if (Date.now() - statSync(lockDir).mtimeMs > LOCK_STALE_MS) rmSync(lockDir, { recursive: true, force: true });
      } catch {
        // lock vanished between attempts; retry
      }
      if (Date.now() > deadline) return null;
      sleep(5);
    }
  }
}

/**
 * Read-modify-write under the lock: `fn` receives what is on disk (null when absent) and returns
 * what to publish. The result is written to a temp file in the state dir and renamed over the
 * target. Every mutation of the state file goes through here so concurrent hook processes see
 * each other's writes.
 */
export function updateState(repo: Repo, sessionId: string, fn: (disk: SessionState | null) => SessionState): SessionState {
  mkdirSync(repo.stateDir, { recursive: true });
  const target = statePath(repo, sessionId);
  const release = acquireLock(`${target}.lock`);
  try {
    const next = fn(readState(repo, sessionId, new Date()));
    const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n');
    renameSync(tmp, target);
    return next;
  } finally {
    if (release) release();
  }
}

/** Persist state by unioning its arrays with what is on disk (knownIds from disk wins). */
export function saveState(repo: Repo, sessionId: string, state: SessionState): SessionState {
  return updateState(repo, sessionId, (disk) => mergeState(disk, state));
}

/**
 * Claim modules as surfaced, atomically. Returns the modules this call surfaced first; a module
 * another concurrent hook already claimed is not returned, so the page for a module is injected
 * exactly once even when several first-touch edits run in parallel. The losers are allowed:
 * the hook cannot tell a concurrent sibling from the model's retry, and the page reaches the
 * model in the same turn via the winner's denial.
 */
export function claimSurfaced(repo: Repo, sessionId: string, modules: string[], now: Date): string[] {
  let claimed: string[] = [];
  updateState(repo, sessionId, (disk) => {
    const s = disk ?? newState(repo, now);
    claimed = modules.filter((m) => !s.surfaced.includes(m));
    s.surfaced = union(s.surfaced, claimed);
    return s;
  });
  return claimed;
}

/**
 * Forget which pages were injected, keeping knownIds, touched, and stopBlockedFor. Used when the
 * model's context was rebuilt (compact, clear): the pages are gone from context, so the next edit
 * in each module must inject again. Returns null when there is no state to reset.
 */
export function resetSurfaced(repo: Repo, sessionId: string): SessionState | null {
  if (!existsSync(statePath(repo, sessionId))) return null;
  return updateState(repo, sessionId, (disk) => {
    if (!disk) return newState(repo, new Date());
    return { ...disk, surfaced: [] };
  });
}

/** Delete state files older than `maxAgeMs`; returns the number removed. Housekeeping only. */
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
