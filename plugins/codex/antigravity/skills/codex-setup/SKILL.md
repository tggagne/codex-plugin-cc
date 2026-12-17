---
name: codex-setup
description: Check whether the local Codex CLI is installed, logged in and supported, and turn the stop-time review gate on or off. Use when the user asks if Codex is set up or wants the review gate changed.
---

# Codex setup

Find the plugin's runner once, then reuse it for every call in this conversation:

```bash
CODEX_COMPANION="$HOME/.gemini/config/plugins/codex/scripts/codex-companion.mjs"
[ -f "$CODEX_COMPANION" ] || CODEX_COMPANION="$(git rev-parse --show-toplevel 2>/dev/null)/.agents/plugins/codex/scripts/codex-companion.mjs"
CODEX_PROGRESS="${TMPDIR:-/tmp}/codex-companion-progress.log"
```

Codex reads `~/.codex`, which Antigravity's terminal sandbox blocks. If a run fails with `Operation not permitted` on `~/.codex/config.toml`, run the same command again outside the sandbox.

Then run:

```bash
node "$CODEX_COMPANION" setup [--enable-review-gate|--disable-review-gate] 2>"$CODEX_PROGRESS"
```

- If Codex is missing, tell the user to install it with `npm install -g @openai/codex` and to sign in with `codex login`. Ask before installing anything.
- The review gate makes the plugin's Stop hook run a Codex review of the agent's last turn when it ends normally, and keeps the agent working if Codex finds a problem. It is off by default and set per repository.

The command's progress lines go to `$CODEX_PROGRESS`; do not show them. If the command fails, show the last 20 lines of that file. Otherwise show the command's output to the user exactly as printed. Do not summarize it, add commentary, or act on its findings unless the user asks.
