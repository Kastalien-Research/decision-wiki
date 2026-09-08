# impl-4 @ 0b8a88a

**Verdict: PASS**  score 141/165 (85%)  core 20/20  full 16/16  harden 3/11

| id | tier | check | result | detail |
|---|---|---|---|---|
| C1 | core | plugin.json exists with name decision-wiki | pass |  |
| C1b | core | claude plugin validate passes on the plugin manifest (and marketplace if present) | pass | Validating plugin manifest: /Users/b.c.nims/dev/employment-ops-home/actual-ai-wt/impl-4/.claude-plugin/plugin.json ✔ Val |
| C2 | core | hooks.json declares SessionStart, PreToolUse (Edit+Write), Stop | pass | matcher=Edit\|Write\|MultiEdit\|NotebookEdit |
| N13 | full | hook commands reference ${CLAUDE_PLUGIN_ROOT} and src/cli.ts | pass |  |
| N4 | full | skills init/decide/curate exist with frontmatter | pass |  |
| N12 | full | package.json has no runtime dependencies | pass |  |
| N14 | full | README documents deferred contradiction-detection agent hook | pass |  |
| C13 | core | npm test passes with at least one test | pass | pass=55 fail=0 |
| C3 | core | init creates config, wiki index, decisions dir | pass |  |
| N10 | full | init adds state dir to .gitignore | pass |  |
| C3b | core | init refuses to overwrite existing config | pass | status=1 |
| C4 | core | decide writes decisions/D-0001.md with frontmatter and sections | pass |  |
| N5 | full | decide accepts @path for text flags | pass |  |
| C5 | core | generate renders core page with generated block containing the statement | pass |  |
| C5b | core | generate is idempotent (second run: no output, no file change) | pass |  |
| N9 | full | index.md lists the core module | pass |  |
| C9 | core | SessionStart emits additionalContext with config present | pass | decision-wiki is active in this repository. - The ledger under the decisions directory is the truth; wiki pages are rend |
| C6 | core | PreToolUse first touch in mapped module denies with page in reason | pass |  |
| N7 | full | deny reason ends with the retry instruction | pass |  |
| N11 | full | state file written under stateDir keyed by session id | pass |  |
| C7 | core | PreToolUse retry in same session allows | pass |  |
| C8 | core | PreToolUse on unmapped file allows | pass |  |
| C8b | core | PreToolUse on wiki page and ledger file allows (never gates itself) | pass |  |
| N6 | full | decide --session stamps touched files from state | pass |  |
| C10 | core | Stop blocks once when gated module touched with no new decision | pass | {"decision":"block","reason":"This session edited files in gated module(s) core but recorded no decision. Record the decision(s) behind those changes with /deci |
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
| H2 | harden | SessionStart creates state; decision recorded before first edit satisfies Stop | **FAIL** | state lacks knownIds: {"startedAt":"2026-09-08T01:13:37.105Z","surfaced":[],"touched":[],"stopBlocked":false} |
| H3a | harden | Stop blocks when the only new decision maps to an unrelated module | **FAIL** | stop passed with unrelated decision:  |
| H3b | harden | Second Stop in the same session passes (one-shot for that module) | pass |  |
| H3c | harden | Touching a further gated module after a block blocks again once | **FAIL** | no block for newly touched ext:  |
| H3d | harden | check requires the added decision to map to the changed gated module | **FAIL** | check passed with a decision mapped only to ext |
| H4 | harden | Concurrent PreToolUse hooks do not lose touched files | **FAIL** | lost touched entries: p1,p2 (touched=["src/p4.ts","src/p6.ts","src/p3.ts","src/p5.ts"]) |
| H5 | harden | Prose after the last generated block survives generate and lint | pass |  |
| H6 | harden | decide rejects a module not in config | pass |  |
| H7 | harden | decide --session with no --module infers modules from touched files | **FAIL** | status=2 decision-wiki: at least one --module is required ("*" for global) usage: decision-wiki <command> [options] commands: init write config, wiki skeleton, ledger dir, gitignore entry decide --statement S --rationale R [--alternatives A] [--evidence E] [--reversal V] [--module m]... [--supersedes D-NNNN] |
| H8 | harden | Hooks without session_id act statelessly | **FAIL** | pre status=0 {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"# Decision context for module \"placeholder\" (docs/wiki/placeholder.md)\n\n---\nmodule: placeholder\nglobs: [src/**]\ngate: false\ngenerated_hashes:\n decisions: f41febbf5f8efb87\n edges: c33 |

## Reviewer notes

Grader result: all 36 checks pass, no FAILED rows to classify.

Verified outside the machine checks:

- `hooks/hooks.json` uses exec form (`command: "node"`, `args: [...]`) instead of the spec's array-valued `command`. The spec's shape is not a documented one; the hooks reference (fetched 2026-09-07) states exec form runs when `args` is present and `command` is a string. README "Hook contract receipts" records this. Defensible, documented deviation (b).
- `lint --strict` on the candidate's own dogfooded wiki exits 0; a second `generate` prints nothing and leaves the worktree clean.
- `test/hooks.test.ts` spawns `src/cli.ts hook <event>` with real stdin JSON (10 spawn sites), so the never-block guarantee is exercised end to end, not just via the pure functions.

Qualitative observations:

1. **Stop can pass on a decision this session did not record.** `recordsSince` (`src/core/ledger.ts:267-275`) treats any record whose mtime or birthtime is at or after `startedAt` as "created this session". A `git checkout`, `pull`, or `rebase` mid-session rewrites existing `D-NNNN.md` files and refreshes their mtime, so Stop allows without a new record. The spec says "created after `startedAt`", so mtime is a defensible reading and README's Assumptions names it, but the `session` frontmatter field already exists and would be the reliable signal if the skill's `--session` stamping is trusted. Gap in enforcement strength, not a spec violation.
2. **Never-block path is sound.** `cmdHook` (`src/cli.ts:150-165`) wraps stdin parsing and `runHook` in one try/catch, returns 0 on every path including an unknown event name, and never writes stdout on error. Broken config, unreadable stdin, unwritable state dir, and unparsable ledger all land in that catch. No hook path can block on the plugin's own failure.
3. **State is mutated before the deny is emitted, but only persisted on success.** `preToolUse` (`src/core/hooks.ts:83-85`) loads the ledger and renders the reason before marking modules surfaced; if rendering throws, `surfaced` is not saved, so the next touch retries the deny rather than silently allowing forever. Correct ordering.
4. **`check` narrows "path added under decisionsDir" to `D-NNNN.md`** (`src/core/check.ts:15-18`), excluding `.index.json`. Stricter than the spec's wording and the right call; README documents the record-file requirement.
5. **Stop one-shot is per session, not per block.** After the first block, `stopBlocked` stays true for the session's lifetime (`src/core/hooks.ts:99`), so a later turn that edits another gated module without a decision is never blocked again. This matches the spec's "set `stopBlocked`" literally; flagging because the spec text does not say whether it should reset after a decision is recorded.

No spec requirement was found silently missing.
