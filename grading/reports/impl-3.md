# impl-3 @ 74b13b0

**Verdict: FAIL**  score 133/165 (81%)  core 19/20  full 16/16  harden 2/11

| id | tier | check | result | detail |
|---|---|---|---|---|
| C1 | core | plugin.json exists with name decision-wiki | pass |  |
| C1b | core | claude plugin validate passes on the plugin manifest (and marketplace if present) | pass | Validating plugin manifest: /Users/b.c.nims/dev/employment-ops-home/actual-ai-wt/impl-3/.claude-plugin/plugin.json ✔ Val |
| C2 | core | hooks.json declares SessionStart, PreToolUse (Edit+Write), Stop | pass | matcher=Edit\|Write\|MultiEdit\|NotebookEdit |
| N13 | full | hook commands reference ${CLAUDE_PLUGIN_ROOT} and src/cli.ts | pass |  |
| N4 | full | skills init/decide/curate exist with frontmatter | pass |  |
| N12 | full | package.json has no runtime dependencies | pass |  |
| N14 | full | README documents deferred contradiction-detection agent hook | pass |  |
| C13 | core | npm test passes with at least one test | pass | pass=59 fail=0 |
| C3 | core | init creates config, wiki index, decisions dir | pass |  |
| N10 | full | init adds state dir to .gitignore | pass |  |
| C3b | core | init refuses to overwrite existing config | pass | status=1 |
| C4 | core | decide writes decisions/D-0001.md with frontmatter and sections | pass |  |
| N5 | full | decide accepts @path for text flags | pass |  |
| C5 | core | generate renders core page with generated block containing the statement | pass |  |
| C5b | core | generate is idempotent (second run: no output, no file change) | pass |  |
| N9 | full | index.md lists the core module | pass |  |
| C9 | core | SessionStart emits additionalContext with config present | pass | # decision-wiki: consult contract This repo keeps per-module decision context in `docs/wiki/`, generated from the append |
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
| H2 | harden | SessionStart creates state; decision recorded before first edit satisfies Stop | **FAIL** | state lacks knownIds: {"startedAt":"2026-09-08T01:13:29Z","surfaced":[],"touched":[],"stopBlocked":false} |
| H3a | harden | Stop blocks when the only new decision maps to an unrelated module | **FAIL** | stop passed with unrelated decision:  |
| H3b | harden | Second Stop in the same session passes (one-shot for that module) | pass |  |
| H3c | harden | Touching a further gated module after a block blocks again once | **FAIL** | no block for newly touched ext:  |
| H3d | harden | check requires the added decision to map to the changed gated module | **FAIL** | check passed with a decision mapped only to ext |
| H4 | harden | Concurrent PreToolUse hooks do not lose touched files | **FAIL** | lost touched entries: p5 (touched=["src/p4.ts","src/p1.ts","src/p6.ts","src/p3.ts","src/p2.ts"]) |
| H5 | harden | Prose after the last generated block survives generate and lint | **FAIL** | trailing prose dropped by generate |
| H6 | harden | decide rejects a module not in config | pass |  |
| H7 | harden | decide --session with no --module infers modules from touched files | **FAIL** | status=2 decision-wiki: decide requires at least one --module (or --module "*") usage: decision-wiki <command> [options] init scaffold config, wiki, ledger, gitignore entry decide --statement S --rationale R append a decision record and regenerate [--alternatives A] [--evidence E] [--reversal V] [--module m] |
| H8 | harden | Hooks without session_id act statelessly | **FAIL** | pre status=0 {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"decision-wiki: first edit this session in module(s) app, core (src/a.ts). Read the decision context below before changing anything, then retry.\n\n--- docs/wiki/app.md ---\n---\nmodule: app\ng |

## Reviewer notes

### Failed checks

- **C10 (a) real gap.** `isoNow` in `src/core/ledger.ts:51` strips milliseconds, so `startedAt` is floored to the second. `decisionsAddedSince` in `src/core/check.ts:73` then treats any record with `mtimeMs >= startedAt` as "created this session", which includes a record written up to 999 ms before the session started. The grader's N6 check writes D-0003 milliseconds before C10's first PreToolUse creates the S2 state, so Stop sees a "new" decision and allows. Reproduced in isolation: decide, then pre x2, then stop in the same wall-clock second returns empty stdout (allow); with a second boundary in between it blocks correctly. Fix is to keep millisecond precision in `startedAt` (or compare against the state file's own mtime) and use a strict `>`.

### Qualitative observations

1. **mtime is a weak proxy for "created after startedAt"** (README Assumptions documents it, spec says "created"). Any touch of an existing record, including a `git pull` or branch checkout that rewrites `decisions/*.md` mid-session, satisfies the Stop gate spuriously. The secondary `record.session == session_id` path in `check.ts:74-79` is the robust signal; mtime should be the fallback, not the primary.
2. **Hook error path is safe.** `cmdHook` in `src/cli.ts:172-184` wraps stdin read, JSON parse, and `runHook` in one try and always returns 0, printing one stderr line. C12 and C9b confirm. The only exit-2 path is an invalid event name at `cli.ts:174`, thrown before the try; it is reachable only through a broken hooks.json, and the shipped `hooks/hooks.json` is correct.
3. **Hook contract receipts are verified, not asserted.** README cites the hooks doc for top-level `decision`/`reason` on Stop, `hookSpecificOutput.permissionDecision` on PreToolUse, and exec form (`command: "node"`, `args: [...]`). I confirmed the exec-form `args` field against the current hooks reference; it is documented and recommended for `${CLAUDE_PLUGIN_ROOT}` paths.
4. **Lint rules match the spec list exactly** (`src/core/lint.ts`): all seven error rules, both strict-promotable warnings, and the warning-only uncited-claim rule are present. `block-hash` additionally distinguishes hand-edited from stale blocks, which README records as decision D-0003.
5. **Missing session_id collapses to a shared `unknown-session` state file** (`src/core/state.ts:20-24`). Claude Code always sends `session_id`, so this is unreachable in practice, but two concurrent hook invocations without one would share surfaced/touched state.
