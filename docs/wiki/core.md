---
module: core
globs: [src/**]
gate: true
generated_hashes:
  decisions: c373889f34050b37
  edges: a11d63d14e56f48f
  global: 5393b6777e1ec8d6
generated_at: 2026-09-08T00:42:40.019Z
---
# core

The `core` module is the CLI (`src/cli.ts`) and the pure functions under `src/core/` it
drives: config loading, the ledger, module glob resolution, page rendering, lint, the CI
check, session state, and the three hook handlers. Two constraints shape everything here:
the code runs on Node 24 with TypeScript stripped at load time and no runtime dependencies,
and hooks must never block a session because of our own failure.

The ledger is append-only in practice as well as in policy. `generate` fills in missing index
entries but never rewrites an existing hash, so a hand-edited record keeps failing lint until
the index is corrected on purpose [D-0002]. That is why `decide` is the only sanctioned way
to add to `decisions/`.

Files are mapped to modules with `node:path` `matchesGlob` rather than a home-grown matcher,
which keeps the zero-dependency rule without owning glob edge cases [D-0003]. The hook wiring
that feeds paths into that matcher lives in [[plugin]]; it uses the documented exec form so
`${CLAUDE_PLUGIN_ROOT}` is passed as one argument with no shell involved [D-0001].

<!-- BEGIN GENERATED: decisions -->
## Decisions

### [D-0001] Hook commands in hooks.json use exec form with a string command and an args array, never an array-valued command.

_Date: 2026-09-08T00:42:39Z · Modules: plugin, core_

**Rationale:** The hooks reference documents exec form as command: "node" plus args: [...]; command itself is never an array. The implementation brief asked for an array-valued command, but the documented shape is what claude plugin validate accepts and what the runtime spawns without a shell, which is what the brief actually wanted (no quoting of ${CLAUDE_PLUGIN_ROOT}).

**Alternatives:** Array-valued command as written in the brief: not a documented shape, would fail validation or be ignored. Shell-form string with quoted placeholder: works but re-introduces shell tokenization and the user_config restriction.

**Evidence:** https://code.claude.com/docs/en/hooks#exec-form-and-shell-form (fetched 2026-09-07); claude plugin validate . exits 0 with hooks/hooks.json in this form; test/hooks.test.ts spawns the same argv the hook uses.

**Reversal conditions:** The hooks schema documents an array-valued command as current and plugin validate accepts it.

### [D-0002] generate adds missing entries to decisions/.index.json but never overwrites an existing hash.

_Date: 2026-09-08T00:42:39Z · Modules: core_

**Rationale:** The spec says lint fails when a record's hash differs from its indexed hash and that generate writes the index. If generate rewrote every hash, running generate (which decide and the curate skill do routinely) would launder any hand edit and the lint rule could never fire. Preserving existing hashes keeps the ledger effectively append-only: a hand-edited record fails lint until someone deliberately fixes the index.

**Alternatives:** Overwrite all hashes on every generate: simplest, but makes the ledger-index lint rule unreachable in practice. Refuse to generate while any record drifts: safer but blocks page regeneration on unrelated modules.

**Evidence:** test/lint.test.ts 'error: ledger record content hash differs from index' asserts the error persists across a generate call; src/core/ledger.ts updateIndex.

**Reversal conditions:** The ledger gains a sanctioned edit or amend command that owns index rewrites, or the spec drops the index entirely in favour of git history.

### [D-0003] Module glob resolution uses node:path matchesGlob instead of a hand-written matcher.

_Date: 2026-09-08T00:42:40Z · Modules: core_

**Rationale:** Zero runtime dependencies rules out minimatch, and a hand-rolled glob-to-regex converter is the kind of code that is plausibly wrong at the edges (dotfiles, ** across separators, brace sets). matchesGlob ships in Node 24, runs without an experimental warning, and follows minimatch semantics that users already expect from other tools.

**Alternatives:** Custom glob-to-regex: fully controlled but more surface to test. minimatch or picomatch: correct but violates the zero-dependency constraint.

**Evidence:** node --version v24.15.0; matchesGlob('src/core/a.ts','src/**') true, matchesGlob('docs/wiki/a.md','src/**') false with no stderr warning; test/modules.test.ts.

**Reversal conditions:** matchesGlob is deprecated or changes semantics on a supported Node line, or the plugin must support a Node version that lacks it.
<!-- END GENERATED: decisions -->

<!-- BEGIN GENERATED: edges -->
## Edges

- [D-0001] shared with [[plugin]]
<!-- END GENERATED: edges -->

<!-- BEGIN GENERATED: global -->
## Global decisions

_No global decisions recorded._
<!-- END GENERATED: global -->
