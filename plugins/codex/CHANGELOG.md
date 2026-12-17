# Changelog

## 2.1.0 (fork: tggagne/codex-plugin-cc)

- Install and run the same plugin in Google Antigravity's CLI (`agy`): its own manifest, one skill per command, and a Stop hook. Claude Code's files are unchanged.
- Under Antigravity, jobs belong to the conversation, and the review gate reads the agent's last reply from the transcript, keeps the agent going at most once per turn, and skips cancelled or failed turns.
- Native reviews report Codex's real token usage, read from the review sub-thread when the stream reports zeros.
- Pass `--output-last-message` instead of its `-o` alias.
- Share the review gate between a repository's main checkout and its git worktrees, keeping a gate enabled in a worktree by an earlier version.

## 2.0.0 (fork: tggagne/codex-plugin-cc)

- Run every Codex call as one finite `codex exec` process; remove the app-server broker.
- `--resume` continues only the thread recorded by the plugin's own task jobs and fails instead of starting fresh.
- Cancel, SessionEnd and the stop-gate timeout stop the Codex process with its job; SessionEnd keeps finished job records.
- Setup checks the CLI's `codex exec` capabilities and uses `codex login status`.
- Remove `/codex:transfer`.

## 1.0.0

- Initial version of the Codex plugin for Claude Code
