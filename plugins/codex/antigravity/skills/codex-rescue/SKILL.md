---
name: codex-rescue
description: Hand a coding, debugging or investigation task to Codex, or continue the last Codex task in this repository. Use when the user asks to delegate work to Codex, get a second implementation or diagnosis pass, or have Codex dig deeper.
---

# Codex rescue

Sends a task to Codex as a `codex exec` run. It is read-only unless the user wants Codex to edit files.

Find the plugin's runner once, then reuse it for every call in this conversation:

```bash
CODEX_COMPANION="$HOME/.gemini/config/plugins/codex/scripts/codex-companion.mjs"
[ -f "$CODEX_COMPANION" ] || CODEX_COMPANION="$(git rev-parse --show-toplevel 2>/dev/null)/.agents/plugins/codex/scripts/codex-companion.mjs"
CODEX_PROGRESS="${TMPDIR:-/tmp}/codex-companion-progress.log"
```

Codex reads `~/.codex`, which Antigravity's terminal sandbox blocks. If a run fails with `Operation not permitted` on `~/.codex/config.toml`, run the same command again outside the sandbox.

Then run:

```bash
node "$CODEX_COMPANION" task [--background] [--write] [--resume|--fresh] [--model <model|spark>] [--effort <none|minimal|low|medium|high|xhigh>] "<what Codex should do>" 2>"$CODEX_PROGRESS"
```

- Before running anything, make sure the request says what Codex should do. If the user gave no request, or only something to look at with no instruction (a link, a pull request, a file or an error message alone), ask what Codex should do with it, then run with their answer added. Starting Codex without a task only makes it ask the same question.
- Pass the user's request as the prompt, in their words. Put flags before it, not inside it.
- Add `--write` only when the user wants Codex to change files.
- Add `--resume` when the user asks to continue, keep going or follow up on the last Codex task; otherwise add `--fresh`. Resume continues the exact Codex thread this plugin recorded for this conversation, or fails with a clear message.
- Add `--background` for long work or when the user asks for it. It returns a job id at once; check it later with the `codex-status` and `codex-result` skills.
- Leave `--model` and `--effort` out unless the user names them. `spark` means `gpt-5.3-codex-spark`.

The command's progress lines go to `$CODEX_PROGRESS`; do not show them. If the command fails, show the last 20 lines of that file. Otherwise show the command's output to the user exactly as printed. Do not summarize it, add commentary, or act on its findings unless the user asks.
