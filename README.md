# decision-wiki

A Claude Code plugin that gives a session a module's decision context before it edits the
module, and records new decisions so the next session inherits them.

- **Ledger**: one markdown file per decision under `decisions/`, append-only, with YAML
  frontmatter (`decisions/D-NNNN.md`).
- **Wiki**: one page per module under `docs/wiki/`, rendered from the ledger plus a curated
  preamble that Claude maintains.
- **Hooks**: SessionStart injects the consult contract; the first Edit/Write per module per
  session is denied with the module page in the reason and allowed on retry; Stop blocks once
  when a gated module changed with no decision recorded.

Runtime: Node 24 running TypeScript natively (erasable syntax only, no build step), zero
runtime dependencies, `node --test`.

## Install

From this repository, as a local marketplace:

```bash
claude plugin marketplace add /path/to/decision-wiki
claude plugin install decision-wiki@decision-wiki-local
```

Or for development, load it directly:

```bash
claude --plugin-dir /path/to/decision-wiki
```

Then in the target repository run `/decision-wiki:init` (or `decision-wiki init`).

## CLI

`bin/decision-wiki` is a shell shim for `node src/cli.ts`. Exit codes: 0 ok, 1 command
failure, 2 usage error.

| Command | What it does |
|---|---|
| `init` | Writes `.claude/decision-wiki.json` with one `placeholder` module, `docs/wiki/index.md`, `docs/wiki/SCHEMA.md`, `docs/wiki/placeholder.md`, an empty `decisions/`, and a `.gitignore` entry for the state directory. Refuses to overwrite an existing config. |
| `decide --statement S --rationale R [--alternatives A] [--evidence E] [--reversal V] [--module m]... [--supersedes D-NNNN] [--provisional] [--session id]` | Appends a record with the next id, stamps `files` from session state when `--session` is given, updates `decisions/.index.json`, runs `generate`, prints the id. Text flags accept `@path` to read from a file. Fails when `--supersedes` names an unknown or already superseded id, or when a module is not in config. |
| `generate` | Renders module pages and `index.md`, rewriting only generated blocks and frontmatter hashes. Idempotent: a second run writes nothing and prints nothing. |
| `lint [--strict]` | Checks ledger and wiki. Exit 1 on any error; under `--strict`, warnings are errors too (except the advisory rule below). |
| `check <base> <head>` | `git diff --name-only base..head`; exit 1 when a gated module changed and no `decisions/D-NNNN.md` was added in the same range. |
| `hook <session-start\|pre-tool-use\|stop>` | Runs a hook handler over Claude Code hook JSON on stdin. Always exits 0. |

### Config: `.claude/decision-wiki.json`

```json
{
  "version": 1,
  "paths": { "decisionsDir": "decisions", "wikiDir": "docs/wiki", "stateDir": ".claude/state/decision-wiki" },
  "budgets": { "injectionBytes": 8192, "pageWholesaleBytes": 4096 },
  "modules": {
    "core": { "globs": ["src/**"], "why": "…", "gate": true }
  }
}
```

`paths` and `budgets` default to the values above. Module names match
`^[a-z0-9]+(?:-[a-z0-9]+)*$`; `globs` are repo-relative and matched with `node:path`
`matchesGlob`. Files under `wikiDir`, `decisionsDir`, and `stateDir` never match a module.

Record format and page anatomy are documented in `docs/wiki/SCHEMA.md` (written by `init`).

## Hooks

Declared in `hooks/hooks.json` in exec form, with a 10 second timeout each:

```json
{ "type": "command", "command": "node", "args": ["${CLAUDE_PLUGIN_ROOT}/src/cli.ts", "hook", "pre-tool-use"], "timeout": 10 }
```

Every internal error in a hook (missing or broken config, unparsable ledger, bad stdin) is
converted to allow: one line on stderr, no stdout, exit 0. A hook can never block a session
because of its own failure.

### State machine

State lives in `<stateDir>/<session_id>.json`:

```json
{ "startedAt": "2026-09-07T22:00:00Z", "surfaced": ["core"], "touched": ["src/cli.ts"], "stopBlocked": false }
```

```
SessionStart (startup|resume|clear|fork)
  no config            -> exit 0, no output
  config               -> create state if absent (startedAt = now)
                          prune state files older than 7 days
                          emit additionalContext: consult contract + module table

PreToolUse (Edit|Write|MultiEdit|NotebookEdit), path = tool_input.file_path | notebook_path
  under wiki/ledger/state dir   -> allow, no output
  matches no module             -> allow, no output
  every matched module surfaced -> allow, no output; append path to touched
  any module unsurfaced         -> deny; reason = page(s) (whole page if <= pageWholesaleBytes,
                                   else generated blocks + pointer), truncated to injectionBytes,
                                   ending "Retry the edit now; it will be allowed."
                                   mark those modules surfaced
  internal error                -> allow, stderr line, exit 0

Stop
  stopBlocked already           -> allow
  touched ∩ gated modules = ∅   -> allow
  a record was created since startedAt (file mtime) or carries this session id -> allow
  otherwise                     -> block with reason naming the modules and /decision-wiki:decide;
                                   set stopBlocked (so the second Stop passes)
```

Ungated modules never block Stop. A file matching several modules surfaces every unsurfaced
one in a single denial.

### Hook contract receipts

Verified against the hooks reference at <https://code.claude.com/docs/en/hooks> (fetched
2026-09-07, Claude Code 2.1.263 installed):

| Event | Shape implemented | Receipt |
|---|---|---|
| PreToolUse deny | `{"hookSpecificOutput": {"hookEventName": "PreToolUse", "permissionDecision": "deny", "permissionDecisionReason": "…"}}` | "PreToolUse decision control": top-level `decision`/`reason` are deprecated for this event; `hookSpecificOutput.permissionDecision` is current. Reason is shown to Claude for `deny`. |
| SessionStart context | `{"hookSpecificOutput": {"hookEventName": "SessionStart", "additionalContext": "…"}}` | "SessionStart decision control": context-only event; `additionalContext` inside `hookSpecificOutput`. Matcher values `startup`, `resume`, `clear`, `compact`, `fork`. We register `startup\|resume\|clear\|fork` per the spec. |
| Stop block | `{"decision": "block", "reason": "…"}` | "Stop decision control" and the "Decision control" table: Stop uses top-level `decision: "block"` with a required `reason`; `hookSpecificOutput` on Stop only carries `additionalContext` (non-blocking feedback). This is the current form, not legacy. The spec's stated shape was correct. |
| Command form | `"command": "node", "args": [...]` | "Exec form and shell form": exec form is `command` (executable, a string) plus `args` (array); "The command field itself is never an array". The brief's array-valued `command` is not a documented shape, so the documented one is used. `timeout` is in seconds. |
| Exit codes | always 0 | "Exit code output": exit 0 with JSON stdout is parsed; stderr on exit 0 goes to the debug log only, which is what the never-block guarantee needs. |

Common input fields used: `session_id`, `cwd`, `tool_input.file_path` / `notebook_path`,
`stop_hook_active` (read but not required; the one-shot is `stopBlocked` in state).

## Skills

All user-invocable, namespaced `/decision-wiki:<name>`:

- `init`: run `init`, inspect the repo layout, propose real module globs, write on confirmation.
- `decide`: collect the record fields, search the ledger for an existing record first, run
  `decide --session ${CLAUDE_SESSION_ID}`, show the regenerated page.
- `curate <module>`: rewrite the preamble as a story with `[[module]]` links and `[D-NNNN]`
  citations, run `lint --strict`, fix what it flags.

## Lint rules

Errors:

| Rule | Trips when |
|---|---|
| `block-hash` | a generated block's content hash differs from `generated_hashes` in the page frontmatter |
| `block-missing` | a page lacks one of its generated blocks |
| `link-unknown` | `[[module]]` names a module not in config |
| `cite-unknown` | `[D-NNNN]` names an id not in the ledger |
| `ledger-index` | a record's content hash differs from, or is missing in, `decisions/.index.json` |
| `supersedes-unknown` | a record supersedes an id that does not exist |
| `page-orphan` | a page exists for a module not in config |
| `page-missing` | a module in config has no page |
| `marker-in-preamble` | the preamble contains `<!-- BEGIN GENERATED:` or `<!-- END GENERATED:` |
| `ledger-parse` | a record cannot be parsed (bad id, missing Statement/Rationale, unknown section, `*` mixed with names) |

Warnings, errors under `--strict`:

| Rule | Trips when |
|---|---|
| `unmapped-decision` | a record's modules contain no configured module and not `*` |
| `gated-empty` | a gated module has zero decisions |

Advisory (warning even under `--strict`):

| Rule | Trips when |
|---|---|
| `uncited-assertion` | a preamble line starts with "We decided", "Always", "Never", or "Must" and carries no `[D-NNNN]` |

## CI check

```bash
decision-wiki check origin/main HEAD
```

Fails when a gated module changed in the range and no `decisions/D-NNNN.md` was added. The
same core function backs the Stop hook, with "since session start" replacing the git range.

## Testing

```bash
npm test          # node --test test/*.test.ts
```

Unit tests cover ledger parse/write round-trip and id allocation, glob resolution including
self-exclusion, page rendering with hash stability, idempotent generate with a preserved
preamble, every lint rule with a fixture that trips it, and `check` over synthetic and real
git diffs. Hook contract tests spawn `src/cli.ts hook <event>` in a temp repo with real
stdin JSON and assert exit code and parsed stdout for: first-touch deny, retry allow,
multi-module surfacing, unmapped allow, wiki/ledger/state path allow, broken-config allow,
malformed stdin allow, Stop block-then-pass, Stop pass with a new record, Stop never blocking
ungated modules, SessionStart with and without config, and state pruning.

This repository dogfoods the plugin: `core` (`src/**`, gated) and `plugin` (manifest, hooks,
skills, shim) are mapped in `.claude/decision-wiki.json`, and `decisions/` holds the decisions
made while building it.

## Assumptions

Where the spec was silent, these choices were made:

- **Repo root discovery**: the config is found by walking up from the hook's `cwd` (or the
  CLI's working directory) to the first directory containing `.claude/decision-wiki.json`.
- **Content hashes** are the first 16 hex characters of SHA-256, for both the ledger index and
  the generated blocks. A block's hash covers the text between its marker lines.
- **`generate` and the index**: `generate` adds index entries for records that have none and
  never overwrites an existing hash, so a hand-edited record keeps failing lint until the index
  is corrected deliberately ([D-0002]).
- **`generated_at`** changes only when a block's hash changes; otherwise the existing value is
  kept, which is what makes a second `generate` a no-op.
- **`decide` requires at least one `--module`** (usage error otherwise) and rejects module
  names not in config; `"*"` is accepted alone. The lint warning `unmapped-decision` therefore
  only arises when a module is later removed from config.
- **Stop's "record created after startedAt"** uses the record file's mtime (or birthtime), or
  a `session` field equal to the current session id.
- **Session state when `session_id` is missing** is stored under `unknown.json`.
- **Budgets** must be integers in 256..65536 and `pageWholesaleBytes <= injectionBytes`.
- **Index page** (`docs/wiki/index.md`) has a single generated block named `index` and its
  own `generated_hashes`; it and `SCHEMA.md` are not treated as module pages by lint.
- **Text outside generated blocks** other than the preamble (between or after blocks) is
  preserved by `generate`, not dropped.
- **Two extra core files** beyond the spec's list: `src/core/frontmatter.ts` (the YAML-subset
  reader/writer shared by ledger and pages) and `src/core/init.ts` (`init` has no `Repo` yet, so
  it does not fit the other modules' `Repo`-in, data-out shape).
- **`.gitignore`**: `init` skips the entry when an existing line already covers the state
  directory (this repo's `.claude/state/` does).
- **SessionStart matcher** is `startup|resume|clear|fork` as specified; `compact` is left out
  because the consult contract is already in the transcript.

## Future work

- **Contradiction detection (agent hook).** The one genuinely agent-shaped job: at Stop, an
  agent reads the session's touched files and the governing decisions for their modules and
  flags a change that contradicts a decision, asking for a revert or a superseding record.
  Semantic, not derivable from globs. Deferred because it costs a model call per session end,
  is not contract-testable, and the agent-hook return contract was not verified. Ship as an
  opt-in `userConfig` flag over the same `check` core.
- MCP tool surface (`decide`, `lookup`, `curate`) over the same core.
- `init` auto-suggesting modules from repo layout beyond what the skill does interactively.
