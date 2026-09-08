---
module: plugin
globs: [.claude-plugin/**, hooks/**, skills/**, bin/**]
gate: false
generated_hashes:
  decisions: c8c9d2520a02f131
  edges: 589e8622e3b2914c
  global: 5393b6777e1ec8d6
generated_at: 2026-09-08T00:42:39.886Z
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
<!-- END GENERATED: decisions -->

<!-- BEGIN GENERATED: edges -->
## Edges

- [D-0001] shared with [[core]]
<!-- END GENERATED: edges -->

<!-- BEGIN GENERATED: global -->
## Global decisions

_No global decisions recorded._
<!-- END GENERATED: global -->
