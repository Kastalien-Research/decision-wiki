---
module: plugin
globs: [.claude-plugin/**, hooks/**, skills/**, bin/**]
gate: false
generated_hashes:
  decisions: e97e6073c440ff7d
  edges: e402c429c18af633
  global: 5393b6777e1ec8d6
generated_at: 2026-09-08T04:16:52.062Z
---
# plugin

The Claude Code-facing surface: the manifest under `.claude-plugin/`, `hooks/hooks.json`, the
three skills, and the `bin/decision-wiki` shim. Hooks are declared in exec form (`command`
plus `args`) so the plugin root placeholder is substituted without a shell [D-0001]; the
handlers they invoke live in [[core]].

<!-- BEGIN GENERATED: decisions -->
## Decisions

### [D-0001] Hook commands in hooks.json use exec form with a string command and an args array, never an array-valued command.

_Date: 2026-09-08T00:42:39Z · Modules: plugin, core_

**Rationale:** The hooks reference documents exec form as command: "node" plus args: [...]; command itself is never an array. The implementation brief asked for an array-valued command, but the documented shape is what claude plugin validate accepts and what the runtime spawns without a shell, which is what the brief actually wanted (no quoting of ${CLAUDE_PLUGIN_ROOT}).

**Alternatives:** Array-valued command as written in the brief: not a documented shape, would fail validation or be ignored. Shell-form string with quoted placeholder: works but re-introduces shell tokenization and the user_config restriction.

**Evidence:** https://code.claude.com/docs/en/hooks#exec-form-and-shell-form (fetched 2026-09-07); claude plugin validate . exits 0 with hooks/hooks.json in this form; test/hooks.test.ts spawns the same argv the hook uses.

**Reversal conditions:** The hooks schema documents an array-valued command as current and plugin validate accepts it.

### [D-0008] The CLI takes a global -C <dir> and every skill passes -C "${CLAUDE_PROJECT_DIR}"

_Date: 2026-09-08T03:57:08.121Z · Modules: core, plugin_

**Rationale:** Hooks receive the repo path explicitly in their stdin cwd, but the skills' CLI calls trusted the Bash tool's working directory. In one headless session a decide call ran with cwd in a different repository and appended D-0008/D-0009 to that repository's ledger. Passing the project dir explicitly removes the dependency on shell state.

**Alternatives:** Resolve the repo from CLAUDE_PROJECT_DIR inside the CLI automatically (implicit, surprising for direct shell use); refuse to run when cwd is not inside a repo with a config (does not fix the wrong-repo case).

**Evidence:** test/cli-cwd.test.ts; grader check H12; reproduced once in three headless runs on 2026-09-08.

**Reversal conditions:** If Claude Code guarantees the Bash tool cwd equals the project dir in all session kinds, including nested and headless ones, the flag can become optional in the skills.

### [D-0009] Injected pages are tracked per context (bare module for the parent, agent_id/module for subagents), reset on compact/clear, and claimed under the lock so parallel first touches inject once

_Date: 2026-09-08T04:16:52.059Z · Modules: core, plugin_

**Rationale:** Headless probes showed three ways the model could lose or duplicate context: a subagent shares session_id, so its first touch surfaced the module for the parent that never saw the page; compact and clear rebuild context and drop injected pages while state still said surfaced; and parallel first-touch edits ran the surfaced check outside the lock, denying a fresh module up to three times with the full page each time. Per-context keys, a reset on rebuild, and a locked claim fix all three without changing what is gated: touched, knownIds, and stopBlockedFor stay shared so the parent's Stop still covers subagent edits.

**Alternatives:** Deny parallel losers with a one-line reason: rejected because the hook cannot tell a concurrent sibling from the model's retry without a timing window, and a window would break immediate retries. Separate state file per agent: rejected because Stop fires for the parent and must see subagent touches. Reset on every SessionStart: rejected because resume and fork keep context.

**Evidence:** scripts/probes.sh subagent and bigreason runs on 2026-09-08; test/hooks-context.test.ts; grader H13-H15 fail on 0.1.1 and pass on this build.

**Reversal conditions:** Claude Code gives subagents their own session_id, or delivers a post-compaction signal with the surviving context, in which case the per-agent keys or the reset become unnecessary.
<!-- END GENERATED: decisions -->

<!-- BEGIN GENERATED: edges -->
## Edges

- [D-0001] shared with [[core]]
- [D-0008] shared with [[core]]
- [D-0009] shared with [[core]]
<!-- END GENERATED: edges -->

<!-- BEGIN GENERATED: global -->
## Global decisions

_No global decisions recorded._
<!-- END GENERATED: global -->
