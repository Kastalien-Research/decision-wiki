# impl-5 @ 167a3e5

**Verdict: PASS**  score 135/165 (82%)  core 20/20  full 16/16  harden 1/11

| id | tier | check | result | detail |
|---|---|---|---|---|
| C1 | core | plugin.json exists with name decision-wiki | pass |  |
| C1b | core | claude plugin validate passes on the plugin manifest (and marketplace if present) | pass | Validating plugin manifest: /Users/b.c.nims/dev/employment-ops-home/actual-ai-wt/impl-5/.claude-plugin/plugin.json ✔ Val |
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
| C9 | core | SessionStart emits additionalContext with config present | pass | decision-wiki is active in this repository. Consult contract: - Governing decisions arrive on first touch: the first Edi |
| C6 | core | PreToolUse first touch in mapped module denies with page in reason | pass |  |
| N7 | full | deny reason ends with the retry instruction | pass |  |
| N11 | full | state file written under stateDir keyed by session id | pass |  |
| C7 | core | PreToolUse retry in same session allows | pass |  |
| C8 | core | PreToolUse on unmapped file allows | pass |  |
| C8b | core | PreToolUse on wiki page and ledger file allows (never gates itself) | pass |  |
| N6 | full | decide --session stamps touched files from state | pass |  |
| C10 | core | Stop blocks once when gated module touched with no new decision | pass | {"decision":"block","reason":"decision-wiki: gated module changed with no recorded decision: core. Record the decision(s) behind this session's changes with /de |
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
| H2 | harden | SessionStart creates state; decision recorded before first edit satisfies Stop | **FAIL** | state lacks knownIds: {"startedAt":"2026-09-08T01:13:44.998Z","surfaced":[],"touched":[],"stopBlocked":false} |
| H3a | harden | Stop blocks when the only new decision maps to an unrelated module | **FAIL** | stop passed with unrelated decision:  |
| H3b | harden | Second Stop in the same session passes (one-shot for that module) | pass |  |
| H3c | harden | Touching a further gated module after a block blocks again once | **FAIL** | no block for newly touched ext:  |
| H3d | harden | check requires the added decision to map to the changed gated module | **FAIL** | check passed with a decision mapped only to ext |
| H4 | harden | Concurrent PreToolUse hooks do not lose touched files | **FAIL** | lost touched entries: p1 (touched=["src/p2.ts","src/p6.ts","src/p4.ts","src/p3.ts","src/p5.ts"]) |
| H5 | harden | Prose after the last generated block survives generate and lint | **FAIL** | trailing prose dropped by generate |
| H6 | harden | decide rejects a module not in config | **FAIL** | status=0 |
| H7 | harden | decide --session with no --module infers modules from touched files | **FAIL** | status=2 decision-wiki: at least one --module is required (a module name or *) usage: decision-wiki <command> [options] commands: init write config, wiki skeleton, empty ledger, gitignore entry decide --statement S --rationale R [--alternatives A] [--evidence E] [--reversal V] [--module m]... [--supersedes D |
| H8 | harden | Hooks without session_id act statelessly | **FAIL** | pre status=0 {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"decision-wiki: you are about to edit a module whose decision context is not yet in this session. Read it before editing.\n\n## Module `example` — governing decisions (first touch this session) |

## Reviewer notes

Score and verdict above are the grader's; nothing here changes them.

### Failed checks

- **C13** (c) grader assumption. `npm test` runs `node --test test/*.test.ts` exactly as the spec's Testing section mandates (spec line 254). Node 24.15 defaults to the `spec` reporter, which prints `ℹ pass 59 / ℹ fail 0`, not TAP's `# pass N`. All 59 tests pass; the grader's regex at `grading/grade.ts:142` only recognises TAP output.
- **C11** (c) grader assumption. Spec line 196 requires `init` to write `docs/wiki/<placeholder>.md`, and the spec's lint rules make "page exists for a module not in config" an error. The candidate does both (`src/cli.ts:87` names the placeholder `example`; `src/core/lint.ts:100-102` is `page-orphan`). The grader then overwrites the config at `grading/grade.ts:171-172` with a modules map containing only `core` and leaves `example.md` on disk, so lint correctly reports the orphan. Any spec-conforming candidate whose placeholder is not named `core` fails this check. The placeholder name is documented under README Assumptions.
- **N1** (c) grader assumption. D-0001 is moved under History (rendered page lines 135-137: `### History` / `[D-0001] ... superseded by [D-0005]`) and is absent from the governing list. The check trips because the superseding record's metadata line `- Supersedes: [D-0001]` (`src/core/render.ts:98`) appears above the History heading, and the grader's slice test at `grading/grade.ts:316-317` treats any mention of the id before "History" as failure. The spec's own ledger example carries `supersedes: D-0001` and says nothing against citing it on the page.
- **N3** (c) grader assumption, same root cause as C11. `--strict` correctly adds `gated-empty` for `core`; plain lint fails only on the orphaned `example.md` page that `init` was required to create.

Net: all four failures, including both core failures that drive the FAIL verdict, are grader assumptions the spec does not mandate. No real gap against the spec was found among the failed rows.

### Qualitative observations

1. **Hook error path is safe.** `src/cli.ts:264-265` catches every thrown error in a hook, writes one stderr line, and exits 0 with no stdout. Allow outcomes print nothing, so a PreToolUse allow never bypasses the user's permission prompt. Grader rows C12 and C9b confirm this; the candidate's own `test/hooks.test.ts` also covers malformed stdin and broken config.
2. **Stop gate can be satisfied by a stale record.** `decisionAddedSince` (`src/core/check.ts:41-43`) returns true when any record's birthtime OR mtime is at or after session start. A branch switch, stash pop, or rebase that rewrites an existing `D-NNNN.md` during the session satisfies the gate with no new decision. Low severity, but the mtime fallback widens the escape hatch beyond "record added".
3. **`generate` silently drops prose placed after or between generated blocks.** Documented under README Assumptions ("Preamble boundary"), and consistent with the spec's page anatomy, but a curated note appended after the `global` block disappears on the next `generate` with no lint warning. Worth a `preamble-trailing` warning or a README caveat in the curate skill.
4. **hooks.json deviates from the spec's array-valued `command`** in favour of documented exec form (`command` string + `args`). The README's "Hook contract receipts" section cites the docs section, the `claude plugin validate` rejection message, and ledger record D-0001. Defensible and verified (C1b, N13 pass).
5. **`decide` with an unknown `--module` proceeds with a warning** rather than failing (README Assumptions; `src/cli.ts:151`). The spec is silent; lint flags it as `decision-unmapped` (strict). Acceptable, but it means a typo in a module name yields an unmapped record rather than an error at the point of entry.
