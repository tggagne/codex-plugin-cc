---
name: codex-status
description: Show running and recent Codex jobs for this repository, or one job's progress. Use when the user asks how a Codex review or task is going.
---

# Codex status

Find the plugin's runner once, then reuse it for every call in this conversation:

```bash
CODEX_COMPANION="$HOME/.gemini/config/plugins/codex/scripts/codex-companion.mjs"
[ -f "$CODEX_COMPANION" ] || CODEX_COMPANION="$(git rev-parse --show-toplevel 2>/dev/null)/.agents/plugins/codex/scripts/codex-companion.mjs"
```

Codex reads `~/.codex`, which Antigravity's terminal sandbox blocks. If a run fails with `Operation not permitted` on `~/.codex/config.toml`, run the same command again outside the sandbox.

Then run:

```bash
node "$CODEX_COMPANION" status [job-id] [--wait] [--timeout-ms <ms>] [--all]
```

- With no job id it lists this conversation's jobs; `--all` lists every job in the repository.
- `--wait` needs a job id and waits for that job to finish.

Show the command's output to the user exactly as printed. Do not summarize it, add commentary, or act on its findings unless the user asks.
