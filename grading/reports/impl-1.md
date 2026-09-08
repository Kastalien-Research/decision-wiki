# impl-1 @ f014573

**Verdict: FAIL**  score 136/165 (82%)  core 19/20  full 16/16  harden 3/11

| id | tier | check | result | detail |
|---|---|---|---|---|
| C1 | core | plugin.json exists with name decision-wiki | pass |  |
| C1b | core | claude plugin validate passes on the plugin manifest (and marketplace if present) | pass | Validating plugin manifest: /Users/b.c.nims/dev/employment-ops-home/actual-ai-wt/impl-1/.claude-plugin/plugin.json ✔ Val |
| C2 | core | hooks.json declares SessionStart, PreToolUse (Edit+Write), Stop | pass | matcher=Edit\|Write\|MultiEdit\|NotebookEdit |
| N13 | full | hook commands reference ${CLAUDE_PLUGIN_ROOT} and src/cli.ts | pass |  |
| N4 | full | skills init/decide/curate exist with frontmatter | pass |  |
| N12 | full | package.json has no runtime dependencies | pass |  |
| N14 | full | README documents deferred contradiction-detection agent hook | pass |  |
| C13 | core | npm test passes with at least one test | pass | pass=48 fail=0 |
| C3 | core | init creates config, wiki index, decisions dir | pass |  |
| N10 | full | init adds state dir to .gitignore | pass |  |
| C3b | core | init refuses to overwrite existing config | pass | status=1 |
| C4 | core | decide writes decisions/D-0001.md with frontmatter and sections | pass |  |
| N5 | full | decide accepts @path for text flags | pass |  |
| C5 | core | generate renders core page with generated block containing the statement | pass |  |
| C5b | core | generate is idempotent (second run: no output, no file change) | pass |  |
| N9 | full | index.md lists the core module | pass |  |
| C9 | core | SessionStart emits additionalContext with config present | pass | decision-wiki is active in this repository. - The ledger under decisions/ is the source of truth; docs/wiki/<module>.md  |
| C6 | core | PreToolUse first touch in mapped module denies with page in reason | pass |  |
| N7 | full | deny reason ends with the retry instruction | pass |  |
| N11 | full | state file written under stateDir keyed by session id | pass |  |
| C7 | core | PreToolUse retry in same session allows | pass |  |
| C8 | core | PreToolUse on unmapped file allows | pass |  |
| C8b | core | PreToolUse on wiki page and ledger file allows (never gates itself) | pass |  |
| N6 | full | decide --session stamps touched files from state | pass |  |
| C10 | core | Stop blocks once when gated module touched with no new decision | **FAIL** | stop not blocked:  |
| C10b | core | Stop passes on second attempt in same session | pass |  |
| N15 | full | Stop passes when a decision was recorded after first touch | pass |  |
| C11 | core | lint exits 0 on clean state | pass |  |
| C11b | core | lint fails when a generated block is tampered | pass |  |
| N8 | full | lint fails on [[link]] to unknown module in preamble | pass |  |
| N1 | full | supersedes moves the old decision under History | pass |  |
| N1b | full | decide rejects --supersedes of unknown id | pass |  |
| C12 | core | PreToolUse with broken config allows and exits 0 | pass |  |
| C9b | core | SessionStart with no config exits 0 quietly | pass |  |
| N2 | full | check <base> <head> fails on gated change without decision, passes with one | pass |  |
| N3 | full | lint --strict fails on gated module with zero decisions; plain lint passes | pass |  |
| H1 | harden | Stop ignores mtime: refreshed old record does not satisfy the gate | **FAIL** | stop passed on refreshed old record:  |
| H2 | harden | SessionStart creates state; decision recorded before first edit satisfies Stop | **FAIL** | state lacks knownIds: {"startedAt":"2026-09-08T01:13:13Z","surfaced":[],"touched":[],"stopBlocked":false} |
| H3a | harden | Stop blocks when the only new decision maps to an unrelated module | **FAIL** | stop passed with unrelated decision:  |
| H3b | harden | Second Stop in the same session passes (one-shot for that module) | pass |  |
| H3c | harden | Touching a further gated module after a block blocks again once | **FAIL** | no block for newly touched ext:  |
| H3d | harden | check requires the added decision to map to the changed gated module | **FAIL** | check passed with a decision mapped only to ext |
| H4 | harden | Concurrent PreToolUse hooks do not lose touched files | pass | touched=6 |
| H5 | harden | Prose after the last generated block survives generate and lint | **FAIL** | generate status=1 decision-wiki: docs/wiki/core.md has content outside the preamble and generated blocks; move it into the preamble  |
| H6 | harden | decide rejects a module not in config | pass |  |
| H7 | harden | decide --session with no --module infers modules from touched files | **FAIL** | status=2 decision-wiki: at least one --module is required ("*" for global) usage: decision-wiki <command> [options] commands: init scaffold config, wiki, ledger, gitignore entry decide --statement S --rationale R [--alternatives A] [--evidence E] [--reversal V] --module m [--module m2]... [--supersedes D-NNN |
| H8 | harden | Hooks without session_id act statelessly | **FAIL** | pre status=0 {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"Decision context for src/a.ts (modules: placeholder, core). This edit was held once so the module's governing decisions are in context.\n\n## Module placeholder (docs/wiki/placeholder.md)\n\n- |

## Reviewer notes

Reviewer: grade-1. All five FAIL rows were reproduced by hand in a scratch repo (Node v24.15.0).

### Failed checks, classified

- **C13 (c) grader assumption.** `npm test` exits 0 with 48 passing tests. Node 24 defaults to the `spec` reporter even when piped, which prints `ℹ pass 48`; the grader's regex wants the TAP line `# pass N`. Candidate's `package.json` script is `node --test test/*.test.ts` and does not force a reporter. Not a spec gap.
- **C10 (a) real gap.** Stop is allowed because timestamps are truncated to whole seconds and compared with `>=`. `src/core/ledger.ts:53` (`isoNow` strips milliseconds) feeds both the record `date` and `state.startedAt` (`src/core/state.ts:25`); `src/core/hooks.ts:122` then treats a record written in the same second *before* the session's first touch as "created after startedAt". The spec (Stop section) says "created after `startedAt`". In the grader the preceding `decide` (N6) lands in the same second as S2's first PreToolUse, so it always trips; in real use it needs a decide and a new session within one second, so the window is narrow but the comparison is wrong. Fix: keep millisecond precision in `startedAt` (state is not the ledger) or use strict `>`.
- **C11 (c) grader flow conflicts with spec.** `init` writes `docs/wiki/placeholder.md` (spec CLI section, mandated). The grader then overwrites the config so `placeholder` is no longer a module but leaves the page in place; the spec's lint rules list "page exists for a module not in config" as an error, so exit 1 is the spec-mandated outcome. The candidate's `skills/init/SKILL.md` step 3 explicitly deletes the placeholder page when modules are replaced. Lint rule at `src/core/lint.ts:52-55`.
- **N1 (c) grader substring check too coarse.** D-0001 *is* moved under `### History` (reproduced page shows `- D-0001 — first (superseded by D-0003)` only there). The check fails because the governing rendering of D-0003 carries a `- Supersedes: D-0001` metadata line (`src/core/render.ts`), and the grader asserts the id string is absent from everything before the word "History". The spec only requires superseded records to render under History; it does not forbid the successor citing what it supersedes.
- **N3 (c) same root cause as C11.** `plain=1` is the orphan `placeholder.md` error; the `--strict` half (`gated-empty` promoted to error, `src/core/lint.ts:87-90`) behaves as the spec requires.

### Qualitative observations

1. **Timestamp precision (real, above).** The only correctness defect found in `src/core/hooks.ts`. Same `isoNow` is used for `generated_at` and record dates, which is fine for those; only the Stop comparison is affected.
2. **Hook error path is safe.** `src/cli.ts:179-192` wraps stdin read, JSON parse, and the handler in one try/catch, writes one stderr line, and always `process.exit(0)`. Confirmed by C12 (broken config) and C9b (no config) passing. No hook path found that can block on an internal error.
3. **Orphan pages are only cleaned by the skill.** Neither `generate` nor `lint` offers to remove a page for a module removed from config; the `page-module-mismatch` message says "not in config" but not "delete the page". A user who edits the config by hand (not via `/decision-wiki:init`) gets a red lint with no stated remedy. Spec does not require auto-cleanup, so this is a usability gap, not a spec gap.
4. **Gate satisfied by any record (spec-level).** `src/core/check.ts:27` counts any added `D-NNNN.md` as satisfying every touched gated module, so a decision for module X unlocks a gated change in module Y, both in Stop and in CI `check`. This matches the spec's wording ("no record under decisionsDir was created after startedAt") and is flagged for the spec author, not the candidate.
5. **Receipts are concrete.** README "Hook contract receipts" cites the docs pages, the installed Claude Code version, the exec-form `command`+`args` shape that `claude plugin validate` accepts (C1b passes), and the deprecated top-level PreToolUse `decision` fields. The SessionStart matcher deliberately omits `compact` per spec.
