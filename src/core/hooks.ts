// The three hook handlers. Each is a function over (input, repo, state) that returns the
// JSON object to print (or null for "no output") plus any state to persist. The CLI owns
// stdin/stdout/exit codes and the never-block-on-error guarantee.

import { existsSync } from 'node:fs';
import type { Repo } from './config.ts';
import { findRepoRoot, loadRepoAt } from './config.ts';
import { check } from './check.ts';
import { loadLedger, recordsSince } from './ledger.ts';
import { isSelfPath, modulesForPath, toRepoRelative } from './modules.ts';
import { renderInjection } from './render.ts';
import { loadState, newState, pruneState, saveState, statePath } from './state.ts';
import type { SessionState } from './state.ts';

export interface HookInput {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  source?: string;
  tool_name?: string;
  tool_input?: Record<string, unknown>;
  stop_hook_active?: boolean;
  [key: string]: unknown;
}

export type HookOutput = Record<string, unknown> | null;

export interface HookResult {
  output: HookOutput;
  /** State to persist, when the handler changed it. */
  state?: SessionState;
}

export const CONSULT_CONTRACT = [
  'decision-wiki is active in this repository.',
  '- The ledger under the decisions directory is the truth; wiki pages are rendered from it plus a curated preamble.',
  '- The governing decisions for a module arrive automatically on the first Edit/Write to a file in that module: the first edit is denied with the page in the reason, and the retry is allowed.',
  '- Record a new decision, alternative, or reversal with the /decision-wiki:decide skill before the session ends; gated modules block Stop until one is recorded.',
  '- Before claiming a decision does not exist, search the ledger (rg over the decisions directory) and the module page.',
].join('\n');

export function moduleTable(repo: Repo): string {
  const rows = Object.entries(repo.config.modules).map(
    ([name, m]) => `| ${name} | ${m.gate ? 'yes' : 'no'} | ${m.globs.join(', ')} | ${m.why} |`,
  );
  return ['| Module | Gate | Globs | Why |', '|---|---|---|---|', ...rows].join('\n');
}

export function sessionStart(repo: Repo, input: HookInput, now: Date): HookResult {
  pruneState(repo, now);
  const context = [
    CONSULT_CONTRACT,
    '',
    `Config: ${repo.config.paths.decisionsDir}/ (ledger), ${repo.config.paths.wikiDir}/ (wiki). Modules:`,
    '',
    moduleTable(repo),
  ].join('\n');
  return { output: { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } } };
}

function filePathOf(input: HookInput): string | null {
  const ti = input.tool_input;
  if (!ti || typeof ti !== 'object') return null;
  const p = ti.file_path ?? ti.notebook_path;
  return typeof p === 'string' && p !== '' ? p : null;
}

export function preToolUse(repo: Repo, input: HookInput, state: SessionState, now: Date): HookResult {
  const filePath = filePathOf(input);
  if (!filePath) return { output: null };
  const rel = toRepoRelative(repo, filePath, input.cwd);
  if (rel === null) return { output: null };
  if (isSelfPath(repo, rel)) return { output: null };
  const modules = modulesForPath(repo, rel);
  if (modules.length === 0) return { output: null };

  const unsurfaced = modules.filter((m) => !state.surfaced.includes(m));
  if (unsurfaced.length === 0) {
    if (!state.touched.includes(rel)) state.touched.push(rel);
    return { output: null, state };
  }

  const ledger = loadLedger(repo);
  const reason = renderInjection(repo, ledger, unsurfaced, now);
  for (const m of unsurfaced) state.surfaced.push(m);
  return {
    output: {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: reason,
      },
    },
    state,
  };
}

export function stop(repo: Repo, input: HookInput, state: SessionState, now: Date): HookResult {
  if (state.stopBlocked) return { output: null };
  const since = new Date(state.startedAt);
  const added = recordsSince(repo, Number.isNaN(since.getTime()) ? now : since, input.session_id).map((r) => r.path);
  const result = check(repo, state.touched, added);
  if (result.ok) return { output: null };
  state.stopBlocked = true;
  const reason =
    `This session edited files in gated module(s) ${result.gatedChanged.join(', ')} but recorded no decision. ` +
    'Record the decision(s) behind those changes with /decision-wiki:decide (statement, rationale, alternatives, evidence, reversal conditions, modules) before stopping. ' +
    'If the edits were genuinely mechanical, record that as the decision so the next session inherits it.';
  return { output: { decision: 'block', reason }, state };
}

export type HookEvent = 'session-start' | 'pre-tool-use' | 'stop';

/**
 * Dispatch one hook event. Loads the repo from the input cwd; a missing config is a
 * silent allow. Persists state when a handler returns it. Throws on internal errors;
 * the CLI converts those into allow + stderr + exit 0.
 */
export function runHook(event: HookEvent, input: HookInput, now: Date = new Date()): HookOutput {
  const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd();
  // No config anywhere up the tree: the plugin is installed but this repo has not run init.
  const root = findRepoRoot(cwd);
  if (root === null) return null;
  const repo: Repo = loadRepoAt(root);
  const sessionId = typeof input.session_id === 'string' && input.session_id !== '' ? input.session_id : 'unknown';
  if (event === 'session-start') {
    // Persist startedAt so Stop can tell which records were created during this session.
    if (!existsSync(statePath(repo, sessionId))) saveState(repo, sessionId, newState(now));
    return sessionStart(repo, input, now).output;
  }
  const state = loadState(repo, sessionId, now);
  const result = event === 'pre-tool-use' ? preToolUse(repo, input, state, now) : stop(repo, input, state, now);
  if (result.state) saveState(repo, sessionId, result.state);
  else if (event === 'pre-tool-use') saveState(repo, sessionId, state); // ensure startedAt is persisted on first touch
  return result.output;
}
