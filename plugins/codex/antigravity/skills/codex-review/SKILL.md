---
name: codex-review
description: Run a Codex code review of local git state: uncommitted changes, or the current branch against a base. Use when the user asks Codex to review their changes, branch or work before shipping.
---

# Codex review

Runs Codex's built-in reviewer on the working tree or on a branch. This is review only: do not fix anything it reports unless the user asks.

Find the plugin's runner once, then reuse it for every call in this conversation:

```bash
CODEX_COMPANION="$HOME/.gemini/config/plugins/codex/scripts/codex-companion.mjs"
[ -f "$CODEX_COMPANION" ] || CODEX_COMPANION="$(git rev-parse --show-toplevel 2>/dev/null)/.agents/plugins/codex/scripts/codex-companion.mjs"
CODEX_PROGRESS="${TMPDIR:-/tmp}/codex-companion-progress.log"
```

Codex reads `~/.codex`, which Antigravity's terminal sandbox blocks. If a run fails with `Operation not permitted` on `~/.codex/config.toml`, run the same command again outside the sandbox.

Then run:

```bash
node "$CODEX_COMPANION" review [--base <ref>] [--scope auto|working-tree|branch] [--model <model>] 2>"$CODEX_PROGRESS"
```

- With no flags it reviews uncommitted changes, or the branch against its base when the tree is clean.
- Use `--base <ref>` to review the current branch against a branch or commit, for example `--base main` or `--base HEAD~3` for the last three commits.
- It takes no focus text. For a review aimed at a specific concern, use the `codex-adversarial-review` skill.
- A review can take several minutes. If the terminal moves the command to the background, wait for it to finish; do not start it again.

The command's progress lines go to `$CODEX_PROGRESS`; do not show them. If the command fails, show the last 20 lines of that file. Otherwise show the command's output to the user exactly as printed. Do not summarize it, add commentary, or act on its findings unless the user asks.
