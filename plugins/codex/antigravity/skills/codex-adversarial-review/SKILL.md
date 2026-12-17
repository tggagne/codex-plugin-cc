---
name: codex-adversarial-review
description: Run a Codex review that challenges the implementation approach, design choices and risky paths of local changes, optionally focused on a concern the user names. Use when the user wants Codex to look for reasons a change should not ship.
---

# Codex adversarial review

Runs a skeptical Codex review of the working tree or a branch, with optional focus text. Review only: do not fix anything unless the user asks.

Find the plugin's runner once, then reuse it for every call in this conversation:

```bash
CODEX_COMPANION="$HOME/.gemini/config/plugins/codex/scripts/codex-companion.mjs"
[ -f "$CODEX_COMPANION" ] || CODEX_COMPANION="$(git rev-parse --show-toplevel 2>/dev/null)/.agents/plugins/codex/scripts/codex-companion.mjs"
CODEX_PROGRESS="${TMPDIR:-/tmp}/codex-companion-progress.log"
```

Codex reads `~/.codex`, which Antigravity's terminal sandbox blocks. If a run fails with `Operation not permitted` on `~/.codex/config.toml`, run the same command again outside the sandbox.

Then run:

```bash
node "$CODEX_COMPANION" adversarial-review [--base <ref>] [--scope auto|working-tree|branch] [--model <model>] [focus text...] 2>"$CODEX_PROGRESS"
```

- Put any focus the user gives (for example "transfer atomicity" or "auth boundaries") after the flags.
- A review can take several minutes. If the terminal moves the command to the background, wait for it to finish; do not start it again.

The command's progress lines go to `$CODEX_PROGRESS`; do not show them. If the command fails, show the last 20 lines of that file. Otherwise show the command's output to the user exactly as printed. Do not summarize it, add commentary, or act on its findings unless the user asks.
