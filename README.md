# Codex plugin for Claude Code and Antigravity (exec-based fork)

Use Codex from inside Claude Code or Google Antigravity (`agy`) for code reviews or to delegate tasks to Codex.

This is a fork of [openai/codex-plugin-cc](https://github.com/openai/codex-plugin-cc), maintained at
[tggagne/codex-plugin-cc](https://github.com/tggagne/codex-plugin-cc). It is not affiliated with or
endorsed by OpenAI. The commands work the same way as upstream's; what changes is how the plugin runs Codex.

## Why This Fork Exists

The original plugin leaves a "Codex Companion Task" session in the Codex desktop app for every run, and a
background helper process that is only shut down when the Claude session ends cleanly. On one developer's
laptop that had grown to 1,899 sessions and 47 leftover helper processes using about 2.9 GB of memory.

Both problems are reported in the original project's issue tracker (for example
[#282](https://github.com/openai/codex-plugin-cc/issues/282) for the sessions and
[#543](https://github.com/openai/codex-plugin-cc/issues/543) for the processes), and no changes have been
merged there since July 2026. This fork fixes them by changing how Codex is started, as described below.

## What This Fork Changes

Upstream drives a long-lived Codex app server, shared through a per-session broker. This fork runs every
Codex call (task, review, adversarial review, stop-gate review) as one finite `codex exec` process that
exits when the run ends. That gives:

- **No "Codex Companion Task" sessions in the Codex desktop app.** Exec runs do not appear in its list, so there is nothing to clean up afterwards.
- **Token usage is always recorded.** Every run writes its own rollout log under `~/.codex/sessions`; the plugin never asks for an ephemeral run.
- **No broker and no leaked processes.** Each Codex process belongs to its job: cancelling a job, ending the Claude session, or the stop-gate timeout stops the Codex process too.
- **It also installs in Google Antigravity.** The same plugin folder works in Claude Code and in Antigravity's CLI (`agy`). See [Using It In Antigravity](#using-it-in-antigravity).
- **Resume never silently starts over.** `--resume` continues the exact Codex thread recorded by the plugin's last task in this repository, or fails with a clear message. It never picks "the most recent session" and never falls back to a fresh thread.

### What Happened To `/codex:transfer`

Upstream's `/codex:transfer` copied the current Claude Code conversation into Codex as a new, persistent
thread and printed a `codex resume <session-id>` command, so you could carry on in Codex with the same
context. It took the transcript from the plugin's `SessionStart` hook, or from `--source <claude-jsonl>`
under `~/.claude/projects`.

This fork removes it. The import is only available as an app-server request
(`externalAgentConfig/import`); `codex exec` has no equivalent, and keeping the command would have meant
bringing the app server back. Upstream's command used the same importer as the Codex desktop app's import of
Claude history, so you can do the same conversion from the app. Unlike the companion sessions, an imported
thread is meant to show up there.

### Install This Fork

These steps are for Claude Code. For Antigravity, see [Using It In Antigravity](#using-it-in-antigravity).

Disable or uninstall the original plugin first, so the two `codex` plugins do not collide:

```bash
/plugin uninstall codex@openai-codex
```

Then add this marketplace and install the plugin from it:

```bash
/plugin marketplace add tggagne/codex-plugin-cc
/plugin install codex@tggagne-codex
/reload-plugins
/codex:setup
```

### Minimum Codex CLI

The plugin needs a Codex CLI whose `codex exec`, `codex exec resume` and `codex exec review` accept
`--json` and `--output-last-message` (and `--output-schema` on `codex exec`). It was built against
codex-cli 0.177.4. `/codex:setup`, and every run, checks this and names the missing capability; upgrade with
`npm install -g @openai/codex@latest`.

## What You Get

- `/codex:review` for a normal read-only Codex review
- `/codex:adversarial-review` for a steerable challenge review
- `/codex:rescue`, `/codex:status`, `/codex:result`, and `/codex:cancel` to delegate work and manage background jobs

## Requirements

- **ChatGPT subscription (incl. Free) or OpenAI API key.**
  - Usage will contribute to your Codex usage limits. [Learn more](https://developers.openai.com/codex/pricing).
- **Node.js 18.18 or later**

## Setup

After [installing this fork](#install-this-fork), run:

```bash
/codex:setup
```

`/codex:setup` will tell you whether Codex is ready. If Codex is missing and npm is available, it can offer to install Codex for you.

If you prefer to install Codex yourself, use:

```bash
npm install -g @openai/codex
```

If Codex is installed but not logged in yet, run:

```bash
!codex login
```

After install, you should see:

- the slash commands listed below
- the `codex:codex-rescue` subagent in `/agents`

One simple first run is:

```bash
/codex:review --background
/codex:status
/codex:result
```

## Usage

### `/codex:review`

Runs a normal Codex review on your current work. It gives you the same quality of code review as running `/review` inside Codex directly.

> [!NOTE]
> Code review especially for multi-file changes might take a while. It's generally recommended to run it in the background.

Use it when you want:

- a review of your current uncommitted changes
- a review of your branch compared to a base branch like `main`

Use `--base <ref>` for branch review. It also supports `--wait` and `--background`. It is not steerable and does not take custom focus text. Use [`/codex:adversarial-review`](#codexadversarial-review) when you want to challenge a specific decision or risk area.

Examples:

```bash
/codex:review
/codex:review --base main
/codex:review --background
```

This command is read-only and will not perform any changes. When run in the background you can use [`/codex:status`](#codexstatus) to check on the progress and [`/codex:cancel`](#codexcancel) to cancel the ongoing task.

### `/codex:adversarial-review`

Runs a **steerable** review that questions the chosen implementation and design.

It can be used to pressure-test assumptions, tradeoffs, failure modes, and whether a different approach would have been safer or simpler.

It uses the same review target selection as `/codex:review`, including `--base <ref>` for branch review.
It also supports `--wait` and `--background`. Unlike `/codex:review`, it can take extra focus text after the flags.

Use it when you want:

- a review before shipping that challenges the direction, not just the code details
- review focused on design choices, tradeoffs, hidden assumptions, and alternative approaches
- pressure-testing around specific risk areas like auth, data loss, rollback, race conditions, or reliability

Examples:

```bash
/codex:adversarial-review
/codex:adversarial-review --base main challenge whether this was the right caching and retry design
/codex:adversarial-review --background look for race conditions and question the chosen approach
```

This command is read-only. It does not fix code.

### `/codex:rescue`

Hands a task to Codex through the `codex:codex-rescue` subagent.

Use it when you want Codex to:

- investigate a bug
- try a fix
- continue a previous Codex task
- take a faster or cheaper pass with a smaller model

> [!NOTE]
> Depending on the task and the model you choose these tasks might take a long time and it's generally recommended to force the task to be in the background or move the agent to the background.

It supports `--background`, `--wait`, `--resume`, and `--fresh`. If you omit `--resume` and `--fresh`, the plugin can offer to continue the latest rescue thread for this repo.

`--resume` continues the newest finished rescue task from the current Claude session that recorded a Codex thread. Reviews and stop-gate reviews are never resumed. If there is no such task, or that thread is still running, the command fails and tells you what to do instead.

Examples:

```bash
/codex:rescue investigate why the tests started failing
/codex:rescue fix the failing test with the smallest safe patch
/codex:rescue --resume apply the top fix from the last run
/codex:rescue --model gpt-5.4-mini --effort medium investigate the flaky integration test
/codex:rescue --model spark fix the issue quickly
/codex:rescue --background investigate the regression
```

You can also just ask for a task to be delegated to Codex:

```text
Ask Codex to redesign the database connection to be more resilient.
```

**Notes:**

- if you do not pass `--model` or `--effort`, Codex chooses its own defaults.
- if you say `spark`, the plugin maps that to `gpt-5.3-codex-spark`
- follow-up rescue requests can continue the latest Codex task in the repo

### `/codex:status`

Shows running and recent Codex jobs for the current repository.

Examples:

```bash
/codex:status
/codex:status task-abc123
```

Use it to:

- check progress on background work
- see the latest completed job
- confirm whether a task is still running

### `/codex:result`

Shows the final stored Codex output for a finished job.
When available, it also includes the Codex session ID so you can reopen that run directly in Codex with `codex resume <session-id>`.

Examples:

```bash
/codex:result
/codex:result task-abc123
```

### `/codex:cancel`

Cancels an active background Codex job.

Examples:

```bash
/codex:cancel
/codex:cancel task-abc123
```

### `/codex:setup`

Checks whether Codex is installed and authenticated.
If Codex is missing and npm is available, it can offer to install Codex for you.

You can also use `/codex:setup` to manage the optional review gate.

#### Enabling review gate

```bash
/codex:setup --enable-review-gate
/codex:setup --disable-review-gate
```

When the review gate is enabled, the plugin uses a `Stop` hook to run a targeted Codex review based on Claude's response. If that review finds issues, the stop is blocked so Claude can address them first.

> [!WARNING]
> The review gate can create a long-running Claude/Codex loop and may drain usage limits quickly. Only enable it when you plan to actively monitor the session.

## Typical Flows

### Review Before Shipping

```bash
/codex:review
```

### Hand A Problem To Codex

```bash
/codex:rescue investigate why the build is failing in CI
```

### Start Something Long-Running

```bash
/codex:adversarial-review --background
/codex:rescue --background investigate the flaky test
```

Then check in with:

```bash
/codex:status
/codex:result
```

## Using It In Antigravity

The same plugin folder also installs in Google Antigravity's CLI (`agy`). Antigravity reads its own
manifest (`.antigravity-plugin/plugin.json`), its own skills (`antigravity/skills/`) and the root
`hooks.json`; Claude Code reads none of these, and Antigravity skips Claude's `commands/` and
`hooks/hooks.json`, so neither host sees the other's files. Both run the same
`scripts/codex-companion.mjs`.

```bash
git clone https://github.com/tggagne/codex-plugin-cc
agy plugin install codex-plugin-cc/plugins/codex
```

Antigravity has no slash commands, so each command is a skill the agent picks from your request:
`codex-review`, `codex-adversarial-review`, `codex-rescue`, `codex-status`, `codex-result`,
`codex-cancel` and `codex-setup`. Ask in plain words, for example "have Codex review my changes against
main" or "ask Codex to find why the retry test is flaky". The flags are the same as in Claude Code.

What differs from Claude Code:

- **Jobs belong to the conversation.** Status, result, cancel and resume use Antigravity's
  conversation id, as they use the Claude session id under Claude Code.
- **Nothing stops jobs when a conversation ends.** Antigravity has no session-end event, so a
  background job keeps running until Codex finishes, then exits. No Codex process outlives its job, but
  cancel a long one with the `codex-cancel` skill if you no longer want it.
- **The review gate runs only on a normal end of a turn.** When enabled with `codex-setup`, the Stop
  hook reviews the agent's last reply, read from the conversation transcript, and keeps the agent
  working if Codex finds a problem. A cancelled or failed turn is not reviewed, and the gate keeps the
  agent going at most once per turn, as Antigravity asks of Stop hooks, so a finding Codex keeps
  reporting cannot loop it.
- **Progress lines go to a file.** The skills send Codex's `[codex] ...` progress to
  `codex-companion-progress.log` in the temp folder and show only the result, or the log's end if the
  run fails. Each job's full log is also kept with its job state.
- **Codex needs to run outside Antigravity's terminal sandbox.** The sandbox blocks reading
  `~/.codex/config.toml`; the skills tell the agent to run the command again outside it when that
  happens.
- **Start `agy` from a normal terminal, not from a Claude Code shell.** A Claude Code shell exports
  `CODEX_COMPANION_SESSION_ID` and `CLAUDE_PLUGIN_DATA`, and jobs started under them are filed under
  that Claude session instead of the Antigravity conversation.
- **Job state lives in the system temp folder** (`codex-companion/` under it), because Antigravity has
  no per-plugin data folder for the agent's shell.
- **The `codex-rescue` subagent is Claude-only.** `agy plugin validate` reports its `tools: Bash`
  frontmatter as an error and skips it, and warns that `commands/` and `hooks/hooks.json` are never
  loaded. These are expected: the files are Claude Code's. Use the `codex-rescue` skill instead.

## Codex Integration

The plugin runs the global `codex` binary installed in your environment as `codex exec` and [applies the same configuration](https://developers.openai.com/codex/config-basic).

### Common Configurations

If you want to change the default reasoning effort or the default model that gets used by the plugin, you can define that inside your user-level or project-level `config.toml`. For example to always use `gpt-5.4-mini` on `high` for a specific project you can add the following to a `.codex/config.toml` file at the root of the directory you started Claude in:

```toml
model = "gpt-5.4-mini"
model_reasoning_effort = "high"
```

Your configuration will be picked up based on:

- user-level config in `~/.codex/config.toml`
- project-level overrides in `.codex/config.toml`
- project-level overrides only load when the [project is trusted](https://developers.openai.com/codex/config-advanced#project-config-files-codexconfigtoml)

Check out the Codex docs for more [configuration options](https://developers.openai.com/codex/config-reference).

### Moving The Work Over To Codex

`/codex:result` and `/codex:status` show each run's Codex session ID. You can continue that thread from a terminal with `codex exec resume <session-id>`, or interactively with `codex resume <session-id>`; both take a session ID. Exec runs do not appear in the Codex desktop app's session list.

To move a whole Claude Code conversation into Codex, rather than a Codex run the plugin started, see
[What Happened To `/codex:transfer`](#what-happened-to-codextransfer).

## FAQ

### Do I need a separate Codex account for this plugin?

If you are already signed into Codex on this machine, that account should work immediately here too. This plugin uses your local Codex CLI authentication.

If you only use Claude Code today and have not used Codex yet, you will also need to sign in to Codex with either a ChatGPT account or an API key. [Codex is available with your ChatGPT subscription](https://developers.openai.com/codex/pricing/), and [`codex login`](https://developers.openai.com/codex/cli/reference/#codex-login) supports both ChatGPT and API key sign-in. Run `/codex:setup` to check whether Codex is ready, and use `!codex login` if it is not.

### Does the plugin use a separate Codex runtime?

No. This plugin delegates through your local [Codex CLI](https://developers.openai.com/codex/cli/) on the same machine.

That means:

- it uses the same Codex install you would use directly
- it uses the same local authentication state
- it uses the same repository checkout and machine-local environment

### Will it use the same Codex config I already have?

Yes. If you already use Codex, the plugin picks up the same [configuration](#common-configurations).

### Can I keep using my current API key or base URL setup?

Yes. Because the plugin uses your local Codex CLI, your existing sign-in method and config still apply.

If you need to point the built-in OpenAI provider at a different endpoint, set `openai_base_url` in your [Codex config](https://developers.openai.com/codex/config-advanced/#config-and-state-locations).
