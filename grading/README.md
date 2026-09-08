# Grading rubric for decision-wiki implementations

`node grading/grade.ts <worktree> [--out grading/reports]` runs every check below as a machine
assertion against the worktree and writes `<impl>.json` and `<impl>.md`.

Scoring: core checks 5 points each, full checks 2 points each. Verdict is PASS only when every
core check passes. Core checks are the ones the plugin cannot function without; full checks
cover the rest of the spec.

| id | tier | what it proves |
|---|---|---|
| C1, C1b | core | manifest exists, `claude plugin validate` exits 0 |
| C2 | core | hooks.json declares SessionStart, PreToolUse over Edit and Write, Stop |
| C3, C3b | core | `init` scaffolds config, index, ledger dir; refuses to overwrite |
| C4 | core | `decide` writes D-0001 with frontmatter and required sections |
| C5, C5b | core | `generate` renders the statement inside a generated block; idempotent |
| C6 | core | first Edit in a mapped module is denied and the reason carries the page |
| C7 | core | retry in the same session is allowed |
| C8, C8b | core | unmapped files, wiki pages, and ledger files are never gated |
| C9, C9b | core | SessionStart injects context with config; silent without |
| C10, C10b | core | Stop blocks once for a gated module with no new decision, then passes |
| C11, C11b | core | lint clean on a fresh tree; fails on a tampered generated block |
| C12 | core | broken config never blocks an edit |
| C13 | core | `npm test` passes with at least one test |
| N1, N1b | full | supersession renders under History; unknown target rejected |
| N2 | full | `check base head` CI gate fails then passes |
| N3 | full | `lint --strict` fails on a gated module with zero decisions |
| N4 | full | three skills with frontmatter |
| N5 | full | `@path` text flags |
| N6 | full | `decide --session` stamps touched files |
| N7 | full | deny reason ends with the retry instruction |
| N8 | full | lint catches a dangling `[[link]]` |
| N9 | full | index lists the module |
| N10 | full | init gitignores the state dir |
| N11 | full | state file keyed by session id with `surfaced` |
| N12 | full | zero runtime dependencies |
| N13 | full | hook commands use `${CLAUDE_PLUGIN_ROOT}` and `src/cli.ts` |
| N14 | full | README documents the deferred contradiction-detection agent hook |
| N15 | full | Stop passes when a decision was recorded this session |
