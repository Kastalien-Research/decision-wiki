#!/usr/bin/env bash
# Live demo: run a real headless Claude Code session against a temp repo with this plugin
# loaded, then assert the session state file shows the hook chain fired end to end:
#   PreToolUse surfaced `core`, the retry recorded src/a.ts in `touched`, and Stop blocked
#   once for `core` (stopBlockedFor). Costs a model call; not part of `npm test`.
#
# Usage: scripts/live-demo.sh            (or: npm run test:live)
# Env:   DW_MODEL (default haiku), DW_KEEP=1 to keep the temp repo, DW_TMP to place it.
set -u

PLUGIN_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MODEL="${DW_MODEL:-haiku}"
BASE="${DW_TMP:-${TMPDIR:-/tmp}}"
REPO="$(mktemp -d "${BASE%/}/decision-wiki-live.XXXXXX")"
STATE_DIR="$REPO/.claude/state/decision-wiki"

# The temp repo goes to the trash when `trash` is installed; otherwise it is left in place
# and its path printed, so nothing is ever force-deleted.
cleanup() {
  [ "${DW_KEEP:-0}" = "1" ] && return 0
  if command -v trash >/dev/null 2>&1; then trash "$REPO"; else echo "temp repo kept at $REPO (no trash command)"; fi
}

fail() {
  echo "FAIL: $*" >&2
  cleanup
  exit 1
}

command -v claude >/dev/null 2>&1 || fail "claude CLI not found on PATH"
command -v node >/dev/null 2>&1 || fail "node not found on PATH"

echo "plugin:   $PLUGIN_DIR"
echo "repo:     $REPO"
echo "model:    $MODEL"

# --- temp repo ---------------------------------------------------------------------------
cd "$REPO" || fail "cannot cd to $REPO"
git init -q . || fail "git init"
git config user.email live@example.com
git config user.name live
mkdir -p src
printf 'export const answer = 1;\n' >src/a.ts
node "$PLUGIN_DIR/src/cli.ts" init >/dev/null || fail "init"
cat >.claude/decision-wiki.json <<'JSON'
{
  "version": 1,
  "modules": {
    "core": { "globs": ["src/**"], "why": "Live demo module: everything under src/.", "gate": true }
  }
}
JSON
rm docs/wiki/placeholder.md
node "$PLUGIN_DIR/src/cli.ts" generate >/dev/null || fail "generate"
git add -A && git commit -qm "live demo base" || fail "base commit"

# --- headless session --------------------------------------------------------------------
PROMPT='Edit src/a.ts to change the constant to 2, then finish.'
echo "running: claude -p --model $MODEL --plugin-dir $PLUGIN_DIR --permission-mode acceptEdits \"$PROMPT\""
SESSION_OUT="$REPO/session.out"
if ! claude -p --model "$MODEL" --plugin-dir "$PLUGIN_DIR" --permission-mode acceptEdits "$PROMPT" >"$SESSION_OUT" 2>"$REPO/session.err"; then
  echo "--- claude stderr ---"
  cat "$REPO/session.err"
  fail "claude -p exited non-zero"
fi
echo "--- claude output (first 20 lines) ---"
head -n 20 "$SESSION_OUT"
echo "--- end ---"

# --- assertions --------------------------------------------------------------------------
STATE_FILE="$(ls -t "$STATE_DIR"/*.json 2>/dev/null | head -n 1)"
[ -n "$STATE_FILE" ] || fail "no state file under $STATE_DIR (did the hooks run?)"
echo "state:    $STATE_FILE"
cat "$STATE_FILE"

if ! grep -q 'answer = 2' src/a.ts; then
  echo "note: src/a.ts was not changed to 2 (the model may have declined); hook assertions still apply" >&2
fi

node - "$STATE_FILE" <<'NODE' || fail "state assertions"
const fs = require('node:fs');
const s = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const problems = [];
if (!Array.isArray(s.surfaced) || !s.surfaced.includes('core')) problems.push('surfaced lacks core');
if (!Array.isArray(s.touched) || !s.touched.includes('src/a.ts')) problems.push('touched lacks src/a.ts');
if (!Array.isArray(s.stopBlockedFor) || !s.stopBlockedFor.includes('core')) problems.push('stopBlockedFor lacks core');
if (!Array.isArray(s.knownIds)) problems.push('knownIds missing');
if (problems.length) { console.error('assertions failed: ' + problems.join('; ')); process.exit(1); }
console.log('assertions: surfaced has core; touched has src/a.ts; stopBlockedFor has core');
NODE

echo "PASS"
cleanup
exit 0
