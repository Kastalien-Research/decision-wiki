This repo is the decision-wiki Claude Code plugin and dogfoods itself: `src/**` is a gated
module. Run sessions here with `claude --plugin-dir .` so the hooks load. Record decisions with
`/decision-wiki:decide`; the ledger in `decisions/` is the truth and `docs/wiki/` is its
projection. See README.md for the CLI, hook state machine, and contract receipts.
