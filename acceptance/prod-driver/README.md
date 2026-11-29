# Production driver for the 600-scenario acceptance run

Small scripts that send a message to the INSTALLED Pandesh (the production Core API on this PC) exactly as the desktop does, and print one JSON line per turn: status, seconds, model(s) actually used, tools, answer.

- `node ask-prod.mjs "message" --id X [--conv conv_id] [--wait-minutes N] [--chars N]`
- `node bulk.mjs list.json out.jsonl` — list is `[["id","prompt"], ...]`
- `node multi.mjs ID out.jsonl "turn 1" "turn 2" ...` — one conversation, several turns
- `node waitdone.mjs out.jsonl 100` — waits for the `DONE` line (bash `sleep` does not wait reliably in the agent shell)

Never run these against port 3030 scratch instances; they read the production `core.json`/`core.token`. Approval cards are never clicked by the driver: a turn that needs one ends as `waiting_for_approval` and is recorded as Blocked.
