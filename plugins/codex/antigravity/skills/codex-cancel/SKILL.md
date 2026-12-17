---
name: codex-cancel
description: Cancel a running Codex job and stop its Codex process. Use when the user asks to stop or cancel a Codex review or task.
---

# Codex cancel

Find the plugin's runner once, then reuse it for every call in this conversation:

```bash
CODEX_COMPANION="$HOME/.gemini/config/plugins/codex/scripts/codex-companion.mjs"
[ -f "$CODEX_COMPANION" ] || CODEX_COMPANION="$(git rev-parse --show-toplevel 2>/dev/null)/.agents/plugins/codex/scripts/codex-companion.mjs"
CODEX_PROGRESS="${TMPDIR:-/tmp}/codex-companion-progress.log"
```

Codex reads `~/.codex`, which Antigravity's terminal sandbox blocks. If a run fails with `Operation not permitted` on `~/.codex/config.toml`, run the same command again outside the sandbox.

Then run:

```bash
node "$CODEX_COMPANION" cancel [job-id] 2>"$CODEX_PROGRESS"
```

With no job id it cancels this conversation's running job.

Antigravity has no session-end event, so a job still running when the conversation ends is not stopped for you. It runs to completion and exits; cancel it here if it should stop sooner.

The command's progress lines go to `$CODEX_PROGRESS`; do not show them. If the command fails, show the last 20 lines of that file. Otherwise show the command's output to the user exactly as printed. Do not summarize it, add commentary, or act on its findings unless the user asks.
