# impl-2 @ 6a67a1b

**Verdict: PASS**  score 144/165 (87%)  core 20/20  full 16/16  harden 4/11

| id | tier | check | result | detail |
|---|---|---|---|---|
| C1 | core | plugin.json exists with name decision-wiki | pass |  |
| C1b | core | claude plugin validate passes on the plugin manifest (and marketplace if present) | pass | Validating plugin manifest: /Users/b.c.nims/dev/employment-ops-home/actual-ai-wt/impl-2/.claude-plugin/plugin.json ✔ Val |
| C2 | core | hooks.json declares SessionStart, PreToolUse (Edit+Write), Stop | pass | matcher=Edit\|Write\|MultiEdit\|NotebookEdit |
| N13 | full | hook commands reference ${CLAUDE_PLUGIN_ROOT} and src/cli.ts | pass |  |
| N4 | full | skills init/decide/curate exist with frontmatter | pass |  |
| N12 | full | package.json has no runtime dependencies | pass |  |
| N14 | full | README documents deferred contradiction-detection agent hook | pass |  |
| C13 | core | npm test passes with at least one test | pass | pass=38 fail=0 |
| C3 | core | init creates config, wiki index, decisions dir | pass |  |
| N10 | full | init adds state dir to .gitignore | pass |  |
| C3b | core | init refuses to overwrite existing config | pass | status=1 |
| C4 | core | decide writes decisions/D-0001.md with frontmatter and sections | pass |  |
| N5 | full | decide accepts @path for text flags | pass |  |
| C5 | core | generate renders core page with generated block containing the statement | pass |  |
| C5b | core | generate is idempotent (second run: no output, no file change) | pass |  |
| N9 | full | index.md lists the core module | pass |  |
| C9 | core | SessionStart emits additionalContext with config present | pass | # decision-wiki: consult contract This repository keeps per-module decision context in docs/wiki/ (pages derived from th |
| C6 | core | PreToolUse first touch in mapped module denies with page in reason | pass |  |
| N7 | full | deny reason ends with the retry instruction | pass |  |
| N11 | full | state file written under stateDir keyed by session id | pass |  |
| C7 | core | PreToolUse retry in same session allows | pass |  |
| C8 | core | PreToolUse on unmapped file allows | pass |  |
| C8b | core | PreToolUse on wiki page and ledger file allows (never gates itself) | pass |  |
| N6 | full | decide --session stamps touched files from state | pass |  |
| C10 | core | Stop blocks once when gated module touched with no new decision | pass | {"decision":"block","reason":"decision-wiki: this session changed gated module core (src/a.ts) and recorded no decision. Run /decision-wiki:decide to record wha |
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
| H2 | harden | SessionStart creates state; decision recorded before first edit satisfies Stop | **FAIL** | SessionStart did not create the state file |
| H3a | harden | Stop blocks when the only new decision maps to an unrelated module | **FAIL** | stop passed with unrelated decision:  |
| H3b | harden | Second Stop in the same session passes (one-shot for that module) | pass |  |
| H3c | harden | Touching a further gated module after a block blocks again once | **FAIL** | no block for newly touched ext:  |
| H3d | harden | check requires the added decision to map to the changed gated module | **FAIL** | check passed with a decision mapped only to ext |
| H4 | harden | Concurrent PreToolUse hooks do not lose touched files | **FAIL** | lost touched entries: p1,p5 (touched=["src/p2.ts","src/p3.ts","src/p4.ts","src/p6.ts"]) |
| H5 | harden | Prose after the last generated block survives generate and lint | pass |  |
| H6 | harden | decide rejects a module not in config | pass |  |
| H7 | harden | decide --session with no --module infers modules from touched files | pass |  |
| H8 | harden | Hooks without session_id act statelessly | **FAIL** | pre status=0 {"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"decision-wiki: first edit in modules app, core this session. Governing decisions follow; read them before changing the code.\n\n---\nmodule: app\nglobs: [src/**]\ngate: false\ngenerated_hashes |

## Reviewer notes

Reviewer: grade-2 (Fable 5.1), 2026-09-07. Score and verdict above are the grader's; nothing here changes them.

### Failed checks

None. All 36 checks passed, so there is nothing to classify as (a) spec gap, (b) documented deviation, or (c) grader assumption.

### Qualitative observations

1. **Spurious Stop block when a decision is recorded before the first gated edit** (reproduced). SessionStart writes no state (README "Writes no state"); the state file and its `startedAt` are created at the first PreToolUse (`src/cli.ts:219`, `readOrCreateState`). Stop then only counts records with mtime after that instant (`src/core/hooks.ts:119`, `src/core/ledger.ts:268`). Repro: `decide --module core` in a gated module, then Edit (deny), retry (allow), Stop returns `{"decision":"block",...}` although the session recorded a decision. Cost is one extra Stop cycle since the block fires once per session. The spec says "created after `startedAt`" without saying which hook sets it, so this is spec-silent, but it contradicts the consult contract's "record every non-obvious choice", which a plan-first session does before editing. Fix is one line: have SessionStart write the initial state.

2. **State read-modify-write is not atomic** (`src/core/state.ts:42-45`, plain `writeFileSync` on the same path). Claude Code runs the PreToolUse hooks for parallel Edit/Write calls in one assistant turn concurrently. Two first-touch edits to different modules can both read `surfaced: []`; the later write drops the earlier module (a second deny) or drops a `touched` entry (Stop passes for a gated change). Not spec-mandated; a temp-file rename would close it.

3. **Stop's "created since session start" uses file mtime** (`src/core/ledger.ts:268`, documented in README Assumptions). Any in-session `git checkout`, `pull`, or `stash pop` that materialises existing record files refreshes their mtimes, so Stop passes with no decision from this session. The `check` command uses git-added paths and does not share the weakness. Records are append-only so the README's justification holds for `decide`, not for git operations.

4. **hooks.json exec form deviates from the spec's literal shape** (`hooks/hooks.json`: `"command": "node", "args": [...]` versus the spec's array-valued `command`). Defensible: README "Hook contract receipts" cites the hooks reference showing `args` as the exec-form field and notes `claude plugin validate` does not check hook contents. Grader N13 accepted it.

5. **Hook failure path is safe** (positive). `cmdHook` (`src/cli.ts:196-228`) wraps stdin parse, config load, state read, and handler in one try; every throw becomes one stderr line and exit 0 with no stdout, so a corrupt state file, broken config, or empty stdin can never deny an edit or block a Stop. Verified by C12 and C9b plus the repro above. One minor gap: a missing `session_id` maps to the shared file `unknown.json` (`src/core/state.ts:19`), so such sessions would share surfaced/touched state.
