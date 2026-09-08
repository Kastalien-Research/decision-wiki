// The three hook handlers. Each is a function over (input, repo, state) that returns the
// JSON object to print (or null for "no output") plus any state to persist. The CLI owns
// stdin/stdout/exit codes and the never-block-on-error guarantee.

import type { Repo } from './config.ts';
import { findRepoRoot, loadRepoAt } from './config.ts';
import { check, formatUncovered } from './check.ts';
import { loadLedger, newRecords } from './ledger.ts';
import { isSelfPath, modulesForPath, toRepoRelative } from './modules.ts';
import { renderInjection } from './render.ts';
import { claimSurfaced, loadOrCreateState, newState, pruneState, readState, resetSurfaced, saveState } from './state.ts';
import type { SessionState } from './state.ts';

export interface HookInput {
  session_id?: string;
  cwd?: string;
  hook_event_name?: string;
  /** SessionStart kind: startup | resume | clear | compact | fork. Older docs called it `source`. */
  session_start_kind?: string;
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

/**
 * SessionStart: prune stale state, create this session's state (knownIds snapshot) when
 * absent, and emit the consult contract. Returns the state so the caller persists it.
 */
export function sessionStart(repo: Repo, input: HookInput, existing: SessionState | null, now: Date): HookResult {
  pruneState(repo, now);
  const context = [
    CONSULT_CONTRACT,
    '',
    `Config: ${repo.config.paths.decisionsDir}/ (ledger), ${repo.config.paths.wikiDir}/ (wiki). Modules:`,
    '',
    moduleTable(repo),
  ].join('\n');
  return { output: { hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context } }, state: existing ?? newState(repo, now) };
}

function filePathOf(input: HookInput): string | null {
  const ti = input.tool_input;
  if (!ti || typeof ti !== 'object') return null;
  const p = ti.file_path ?? ti.notebook_path;
  return typeof p === 'string' && p !== '' ? p : null;
}

/** In-memory claim used when no locked claim is supplied (pure tests). */
function claimInMemory(state: SessionState): (modules: string[]) => string[] {
  return (modules) => {
    const claimed = modules.filter((m) => !state.surfaced.includes(m));
    for (const m of claimed) state.surfaced.push(m);
    return claimed;
  };
}

/**
 * `claim` atomically marks modules surfaced and returns the ones this call surfaced first. With
 * parallel first-touch edits in one turn, exactly one hook wins each module and injects the page;
 * the others are allowed and recorded as touched, because the hook cannot tell a concurrent
 * sibling from the model's retry and the page reaches the model in the same turn either way.
 */
export function preToolUse(
  repo: Repo,
  input: HookInput,
  state: SessionState,
  now: Date,
  claim: (modules: string[]) => string[] = claimInMemory(state),
): HookResult {
  const filePath = filePathOf(input);
  if (!filePath) return { output: null };
  const rel = toRepoRelative(repo, filePath, input.cwd);
  if (rel === null) return { output: null };
  if (isSelfPath(repo, rel)) return { output: null };
  const modules = modulesForPath(repo, rel);
  if (modules.length === 0) return { output: null };

  // Subagents share the parent's session_id but have their own context, so "surfaced" is
  // tracked per agent: the parent's key is the bare module name, a subagent's is agent_id/module.
  // touched, knownIds, and stopBlockedFor stay shared so the parent's Stop gates subagent edits.
  const agent = typeof input.agent_id === 'string' && input.agent_id !== '' ? input.agent_id : '';
  const keyOf = (m: string): string => (agent ? `${agent}/${m}` : m);
  const unsurfaced = modules.filter((m) => !state.surfaced.includes(keyOf(m)));
  if (unsurfaced.length === 0) {
    if (!state.touched.includes(rel)) state.touched.push(rel);
    return { output: null, state };
  }

  const claimedKeys = claim(unsurfaced.map(keyOf));
  const claimed = unsurfaced.filter((m) => claimedKeys.includes(keyOf(m)));
  for (const m of unsurfaced) if (!state.surfaced.includes(keyOf(m))) state.surfaced.push(keyOf(m));
  if (claimed.length === 0) {
    // Lost the race: a concurrent hook is injecting these modules' pages right now.
    if (!state.touched.includes(rel)) state.touched.push(rel);
    return { output: null, state };
  }

  const ledger = loadLedger(repo);
  const reason = renderInjection(repo, ledger, claimed, now, rel);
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

/**
 * Stop: per module, every gated module touched this session needs a new decision (id not in
 * knownIds, or session equal to this one) whose modules include it or `*`. The block is a
 * one-shot per module set: a module already in stopBlockedFor does not block again.
 */
export function stop(repo: Repo, input: HookInput, state: SessionState, sessionId: string | undefined): HookResult {
  if (state.touched.length === 0) return { output: null };
  const fresh = newRecords(loadLedger(repo), state.knownIds, sessionId).map((r) => ({ id: r.id, modules: r.modules }));
  const result = check(repo, state.touched, fresh);
  if (result.ok) return { output: null };
  if (result.uncovered.every((m) => state.stopBlockedFor.includes(m))) return { output: null };
  for (const m of result.uncovered) if (!state.stopBlockedFor.includes(m)) state.stopBlockedFor.push(m);
  const reason =
    `This session edited files in gated module(s) ${result.uncovered.join(', ')} but recorded no decision mapped to them:\n` +
    formatUncovered(result) +
    '\nRecord the decision(s) behind those changes with /decision-wiki:decide (statement, rationale, alternatives, evidence, reversal conditions) before stopping. ' +
    'If the edits were genuinely mechanical, record that as the decision so the next session inherits it.';
  return { output: { decision: 'block', reason }, state };
}

export type HookEvent = 'session-start' | 'pre-tool-use' | 'stop';

/**
 * Dispatch one hook event. Loads the repo from the input cwd; a missing config is a
 * silent allow. Without a session_id the hooks are stateless: nothing is read or written
 * and every event allows. Throws on internal errors; the CLI converts those into
 * allow + stderr + exit 0.
 */
export function runHook(event: HookEvent, input: HookInput, now: Date = new Date()): HookOutput {
  const cwd = typeof input.cwd === 'string' && input.cwd !== '' ? input.cwd : process.cwd();
  // No config anywhere up the tree: the plugin is installed but this repo has not run init.
  const root = findRepoRoot(cwd);
  if (root === null) return null;
  const repo: Repo = loadRepoAt(root);
  const sessionId = typeof input.session_id === 'string' && input.session_id !== '' ? input.session_id : undefined;
  if (event === 'session-start') {
    const existing = sessionId === undefined ? null : readState(repo, sessionId, now);
    const result = sessionStart(repo, input, existing, now);
    if (sessionId !== undefined) {
      const kind = typeof input.session_start_kind === 'string' ? input.session_start_kind : input.source;
      // The model's context was rebuilt: injected pages are gone, so forget which were surfaced
      // and let the next edit in each module inject again. knownIds and touched survive.
      if (existing && (kind === 'compact' || kind === 'clear')) resetSurfaced(repo, sessionId);
      else if (result.state) saveState(repo, sessionId, result.state);
    }
    return result.output;
  }
  if (sessionId === undefined) return null;
  const state = loadOrCreateState(repo, sessionId, now);
  const result =
    event === 'pre-tool-use'
      ? preToolUse(repo, input, state, now, (modules) => claimSurfaced(repo, sessionId, modules, now))
      : stop(repo, input, state, sessionId);
  if (result.state) saveState(repo, sessionId, result.state);
  return result.output;
}
