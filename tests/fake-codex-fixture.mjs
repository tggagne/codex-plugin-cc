import fs from "node:fs";
import path from "node:path";
import process from "node:process";

import { writeExecutable } from "./helpers.mjs";

/**
 * Installs a fake `codex` binary that emulates the parts of the CLI the plugin uses:
 * `--version`, `login status`, the `exec` / `exec resume` / `exec review` help texts, and
 * `codex exec` runs (JSONL events on stdout, final message in the `-o` file).
 * Every exec invocation is recorded in fake-codex-state.json (`execs`, `lastExec`).
 */
export function installFakeCodex(binDir, behavior = "default") {
  const statePath = path.join(binDir, "fake-codex-state.json");
  const scriptPath = path.join(binDir, "codex");
  const source = `#!/usr/bin/env node
const fs = require("node:fs");

const STATE_PATH = ${JSON.stringify(statePath)};
const BEHAVIOR = ${JSON.stringify(behavior)};

function loadState() {
  if (!fs.existsSync(STATE_PATH)) {
    return { nextThread: 1, threads: {}, execs: [], lastExec: null };
  }
  return JSON.parse(fs.readFileSync(STATE_PATH, "utf8"));
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function emit(event) {
  process.stdout.write(JSON.stringify(event) + "\\n");
}

const EXEC_HELP = [
  "Run Codex non-interactively",
  "  -m, --model <MODEL>",
  "  -s, --sandbox <SANDBOX_MODE>",
  "  -C, --cd <DIR>",
  "      --ephemeral",
  "      --skip-git-repo-check",
  "      --output-schema <FILE>",
  "      --json",
  "  -o, --output-last-message <FILE>"
].join("\\n");
const RESUME_HELP = [
  "Resume a previous session by id or pick the most recent with --last",
  "  -m, --model <MODEL>",
  "      --skip-git-repo-check",
  "      --json",
  ...(BEHAVIOR === "old-cli" ? [] : ["  -o, --output-last-message <FILE>"])
].join("\\n");
const REVIEW_HELP = [
  "Run a code review against the current repository",
  "      --uncommitted",
  "      --base <BRANCH>",
  "      --commit <SHA>",
  "      --json",
  "  -o, --output-last-message <FILE>"
].join("\\n");

function structuredReviewPayload(prompt) {
  if (BEHAVIOR === "invalid-json") {
    return "not valid json";
  }
  if (BEHAVIOR === "adversarial-clean") {
    return JSON.stringify({ verdict: "approve", summary: "No material issues found.", findings: [], next_steps: [] });
  }
  return JSON.stringify({
    verdict: "needs-attention",
    summary: "One adversarial concern surfaced.",
    findings: [
      {
        severity: "high",
        title: "Missing empty-state guard",
        body: "The change assumes data is always present.",
        file: "src/app.js",
        line_start: 4,
        line_end: 6,
        confidence: 0.87,
        recommendation: "Handle empty collections before indexing."
      }
    ],
    next_steps: ["Add an empty-state test."]
  });
}

function taskPayload(prompt, resumed) {
  if (prompt.includes("<task>") && prompt.includes("Only review the work from the previous Claude turn.")) {
    if (BEHAVIOR === "adversarial-clean") {
      return "ALLOW: No blocking issues found in the previous turn.";
    }
    return "BLOCK: Missing empty-state guard in src/app.js:4-6.";
  }
  if (resumed) {
    return "Resumed the prior run.\\nFollow-up prompt accepted.";
  }
  return "Handled the requested task.\\nTask prompt accepted.";
}

function parseExecArgs(argv) {
  const parsed = { mode: "fresh", positionals: [], config: [], flags: [] };
  let index = 0;
  if (argv[0] === "resume" || argv[0] === "review") {
    parsed.mode = argv[0];
    index = 1;
  }
  const valueFlags = new Set(["-s", "--sandbox", "-C", "--cd", "-o", "--output-last-message", "-m", "--model", "-c", "--config", "--output-schema", "--base", "--commit"]);
  for (; index < argv.length; index += 1) {
    const arg = argv[index];
    if (valueFlags.has(arg)) {
      const value = argv[index + 1];
      index += 1;
      if (arg === "-c" || arg === "--config") {
        parsed.config.push(value);
      } else if (arg === "-s" || arg === "--sandbox") {
        parsed.sandbox = value;
      } else if (arg === "-C" || arg === "--cd") {
        parsed.cd = value;
      } else if (arg === "-o" || arg === "--output-last-message") {
        parsed.outputFile = value;
      } else if (arg === "-m" || arg === "--model") {
        parsed.model = value;
      } else if (arg === "--output-schema") {
        parsed.outputSchema = value;
      } else if (arg === "--base") {
        parsed.base = value;
      } else if (arg === "--commit") {
        parsed.commit = value;
      }
    } else if (arg.startsWith("-") && arg !== "-") {
      parsed.flags.push(arg);
    } else {
      parsed.positionals.push(arg);
    }
  }
  return parsed;
}

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function finishRun(parsed, finalMessage, items, threadId) {
  emit({ type: "turn.started" });
  for (const item of items) {
    emit({ type: "item.started", item });
    emit({ type: "item.completed", item });
  }
  emit({ type: "item.completed", item: { id: "item_final", type: "agent_message", text: finalMessage } });
  emit({ type: "turn.completed", usage: { input_tokens: 120, cached_input_tokens: 20, output_tokens: 30 } });
  if (parsed.outputFile) {
    fs.writeFileSync(parsed.outputFile, finalMessage);
  }
  process.exit(0);
}

function runExec(argv) {
  const parsed = parseExecArgs(argv);
  const state = loadState();
  const prompt = parsed.positionals.at(-1) === "-" ? readStdin() : "";
  const record = {
    argv,
    cwd: process.cwd(),
    pid: process.pid,
    mode: parsed.mode,
    sandbox: parsed.sandbox ?? null,
    cd: parsed.cd ?? null,
    model: parsed.model ?? null,
    config: parsed.config,
    flags: parsed.flags,
    outputSchema: parsed.outputSchema ?? null,
    outputSchemaExists: parsed.outputSchema ? fs.existsSync(parsed.outputSchema) : null,
    base: parsed.base ?? null,
    prompt
  };
  state.execs.push(record);
  state.lastExec = record;

  let threadId;
  if (parsed.mode === "resume") {
    const requested = parsed.positionals[0];
    if (!state.threads[requested]) {
      saveState(state);
      process.stderr.write("Error: no rollout found for thread id " + requested + "\\n");
      process.exit(1);
    }
    threadId = BEHAVIOR === "resume-mismatch" ? "thread-mismatch" : requested;
  } else {
    threadId = "thread-" + state.nextThread++;
    state.threads[threadId] = { cwd: process.cwd() };
  }
  record.threadId = threadId;
  saveState(state);

  emit({ type: "thread.started", thread_id: threadId });

  if (BEHAVIOR === "auth-run-fails") {
    emit({ type: "turn.started" });
    emit({ type: "turn.failed", error: { message: "authentication expired; run codex login" } });
    process.stderr.write("authentication expired; run codex login\\n");
    process.exit(1);
  }

  if (BEHAVIOR === "hang" || BEHAVIOR === "hang-ignore-term") {
    if (BEHAVIOR === "hang-ignore-term") {
      process.on("SIGTERM", () => {});
    }
    emit({ type: "turn.started" });
    setInterval(() => {}, 1000);
    return;
  }

  const items = [];
  if (BEHAVIOR === "with-reasoning") {
    items.push({ id: "item_r", type: "reasoning", text: parsed.mode === "review" ? "Reviewed the changed files and checked the likely regression paths." : "Inspected the prompt, gathered evidence, and checked the highest-risk paths first." });
  }
  if (BEHAVIOR === "warning-item") {
    items.push({ id: "item_w", type: "error", message: "This setting is deprecated." });
  }
  items.push({ id: "item_c", type: "command_execution", command: "git status --short", aggregated_output: "", exit_code: 0, status: "completed" });

  let finalMessage;
  if (parsed.mode === "review") {
    finalMessage = parsed.base
      ? "Reviewed changes against " + parsed.base + ".\\nNo material issues found."
      : "Reviewed uncommitted changes.\\nNo material issues found.";
  } else if (parsed.outputSchema) {
    finalMessage = structuredReviewPayload(prompt);
  } else {
    finalMessage = taskPayload(prompt, parsed.mode === "resume");
  }

  if (BEHAVIOR === "slow-task") {
    setTimeout(() => finishRun(parsed, finalMessage, items, threadId), 400);
    return;
  }
  finishRun(parsed, finalMessage, items, threadId);
}

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("codex-cli test");
  process.exit(0);
}
if (args[0] === "login" && args[1] === "status") {
  if (BEHAVIOR === "logged-out") {
    console.error("Not logged in");
    process.exit(1);
  }
  console.error("Logged in using ChatGPT");
  process.exit(0);
}
if (args[0] === "exec") {
  const rest = args.slice(1);
  if (rest.includes("--help")) {
    const help = rest[0] === "resume" ? RESUME_HELP : rest[0] === "review" ? REVIEW_HELP : EXEC_HELP;
    console.log(help);
    process.exit(0);
  }
  runExec(rest);
} else {
  process.stderr.write("fake codex: unsupported command " + args.join(" ") + "\\n");
  process.exit(1);
}
`;
  writeExecutable(scriptPath, source);

  // On Windows, npm global binaries are invoked via .cmd wrappers.
  if (process.platform === "win32") {
    const cmdWrapper = `@echo off\r\nnode "%~dp0codex" %*\r\n`;
    fs.writeFileSync(path.join(binDir, "codex.cmd"), cmdWrapper, { encoding: "utf8" });
  }
}

export function buildEnv(binDir) {
  const sep = process.platform === "win32" ? ";" : ":";
  return {
    ...process.env,
    PATH: `${binDir}${sep}${process.env.PATH}`
  };
}

export function readFakeCodexState(binDir) {
  return JSON.parse(fs.readFileSync(path.join(binDir, "fake-codex-state.json"), "utf8"));
}
