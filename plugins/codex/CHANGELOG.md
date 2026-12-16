# Changelog

## 2.0.0 (fork: tggagne/codex-plugin-cc)

- Run every Codex call as one finite `codex exec` process; remove the app-server broker.
- `--resume` continues only the thread recorded by the plugin's own task jobs and fails instead of starting fresh.
- Cancel, SessionEnd and the stop-gate timeout stop the Codex process with its job; SessionEnd keeps finished job records.
- Setup checks the CLI's `codex exec` capabilities and uses `codex login status`.
- Remove `/codex:transfer`.

## 1.0.0

- Initial version of the Codex plugin for Claude Code
