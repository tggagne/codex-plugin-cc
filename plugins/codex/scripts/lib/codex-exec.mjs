/**
 * The single Codex runner. Every Codex call is one finite `codex exec` process:
 * the prompt goes in on stdin, events come back as JSONL on stdout, and the final
 * message is read from the `--output-last-message` file. Each run writes its own rollout log under
 * the Codex sessions directory, so token usage is always recorded.
 *
 * @typedef {((update: string | { message: string, phase?: string | null, threadId?: string | null, codexPid?: number | null, stderrMessage?: string | null, logTitle?: string | null, logBody?: string | null }) => void)} ProgressReporter
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";

import { binaryAvailable, runCommand } from "./process.mjs";

const DEFAULT_CONTINUE_PROMPT =
  "Continue from the current thread state. Pick the next highest-value step and follow through until the task is resolved.";
const INSTALL_COMMAND = "npm install -g @openai/codex";
const UPGRADE_COMMAND = "npm install -g @openai/codex@latest";
const KILL_GRACE_MS = 3000;
const FORWARDED_SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

// What the runner needs from each `codex exec` entry point. Checked by setup and before every run.
const CAPABILITY_PROBES = [
  {
    command: "codex exec",
    args: ["exec", "--help"],
    flags: ["--json", "--output-last-message", "--output-schema", "--skip-git-repo-check"]
  },
  {
    command: "codex exec resume",
    args: ["exec", "resume", "--help"],
    flags: ["--json", "--output-last-message", "--skip-git-repo-check"]
  },
  {
    command: "codex exec review",
    args: ["exec", "review", "--help"],
    flags: ["--json", "--output-last-message", "--uncommitted", "--base"]
  }
];

function cleanCodexStderr(stderr) {
  return String(stderr ?? "")
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line && !/^WARNING: proceeding, even though we could not (update PATH|create PATH aliases)/.test(line))
    .join("\n");
}

function shorten(text, limit = 96) {
  const normalized = String(text ?? "").trim().replace(/\s+/g, " ");
  if (!normalized) {
    return "";
  }
  if (normalized.length <= limit) {
    return normalized;
  }
  return `${normalized.slice(0, limit - 3)}...`;
}

function looksLikeVerificationCommand(command) {
  return /\b(test|tests|lint|build|typecheck|type-check|check|verify|validate|pytest|jest|vitest|cargo test|npm test|pnpm test|yarn test|go test|mvn test|gradle test|tsc|eslint|ruff)\b/i.test(
    String(command ?? "")
  );
}

function findMissingCapability(cwd) {
  for (const probe of CAPABILITY_PROBES) {
    const result = runCommand("codex", probe.args, { cwd });
    if (result.error || result.status !== 0) {
      return `\`${probe.command}\``;
    }
    const helpText = `${result.stdout}\n${result.stderr}`;
    const missingFlag = probe.flags.find((flag) => !helpText.includes(flag));
    if (missingFlag) {
      return `\`${probe.command} ${missingFlag}\``;
    }
  }
  return null;
}

export function getCodexAvailability(cwd) {
  const versionStatus = binaryAvailable("codex", ["--version"], { cwd });
  if (!versionStatus.available) {
    return { available: false, installed: false, missingCapability: null, detail: versionStatus.detail };
  }

  const missingCapability = findMissingCapability(cwd);
  if (missingCapability) {
    return {
      available: false,
      installed: true,
      missingCapability,
      detail: `${versionStatus.detail}; missing ${missingCapability}`
    };
  }

  return {
    available: true,
    installed: true,
    missingCapability: null,
    detail: `${versionStatus.detail}; codex exec runner supported`
  };
}

export function describeCodexUnavailable(availability) {
  if (availability.missingCapability) {
    return `This Codex CLI does not support ${availability.missingCapability}, which the plugin needs. Upgrade it with \`${UPGRADE_COMMAND}\`, then rerun \`/codex:setup\`.`;
  }
  return `Codex CLI is not installed (${availability.detail}). Install it with \`${INSTALL_COMMAND}\`, then rerun \`/codex:setup\`.`;
}

export function ensureCodexAvailable(cwd) {
  const availability = getCodexAvailability(cwd);
  if (!availability.available) {
    throw new Error(describeCodexUnavailable(availability));
  }
}

export function getCodexAuthStatus(cwd, availability) {
  if (!availability.available) {
    return { available: false, loggedIn: false, detail: availability.detail, source: "availability" };
  }

  const result = runCommand("codex", ["login", "status"], { cwd });
  if (result.error) {
    return { available: true, loggedIn: false, detail: result.error.message, source: "codex login status" };
  }
  const output = cleanCodexStderr(`${result.stdout}\n${result.stderr}`).trim();
  const loggedIn = result.status === 0;
  return {
    available: true,
    loggedIn,
    detail: output || (loggedIn ? "logged in" : "not logged in"),
    source: "codex login status"
  };
}

function emitProgress(onProgress, message, phase = null, extra = {}) {
  if (!onProgress || !message) {
    return;
  }
  onProgress({ message, phase, ...extra });
}

function emitLogBlock(onProgress, message, logTitle, logBody, phase = null) {
  if (!onProgress) {
    return;
  }
  onProgress({ message, phase, stderrMessage: null, logTitle, logBody });
}

function formatUsage(usage) {
  if (!usage || typeof usage !== "object") {
    return "";
  }
  const parts = [];
  if (Number.isFinite(usage.input_tokens)) {
    parts.push(`input ${usage.input_tokens}`);
  }
  if (Number.isFinite(usage.cached_input_tokens)) {
    parts.push(`cached ${usage.cached_input_tokens}`);
  }
  if (Number.isFinite(usage.output_tokens)) {
    parts.push(`output ${usage.output_tokens}`);
  }
  return parts.length > 0 ? ` (tokens: ${parts.join(", ")})` : "";
}

function describeStartedItem(item) {
  switch (item.type) {
    case "command_execution":
      return {
        message: `Running command: ${shorten(item.command)}`,
        phase: looksLikeVerificationCommand(item.command) ? "verifying" : "running"
      };
    case "file_change":
      return { message: `Applying ${(item.changes ?? []).length} file change(s).`, phase: "editing" };
    case "mcp_tool_call":
      return { message: `Calling ${item.server}/${item.tool}.`, phase: "investigating" };
    case "web_search":
      return { message: `Searching: ${shorten(item.query)}`, phase: "investigating" };
    default:
      return null;
  }
}

function describeCompletedItem(item) {
  switch (item.type) {
    case "command_execution": {
      const statusLabel = item.status === "failed" ? "failed" : "completed";
      return {
        message: `Command ${statusLabel}: ${shorten(item.command)} (exit ${item.exit_code ?? "?"})`,
        phase: looksLikeVerificationCommand(item.command) ? "verifying" : "running"
      };
    }
    case "file_change":
      return { message: `File changes ${item.status ?? "completed"}.`, phase: "editing" };
    case "mcp_tool_call":
      return { message: `Tool ${item.server}/${item.tool} ${item.status ?? "completed"}.`, phase: "investigating" };
    case "error":
      // Codex reports warnings (for example deprecation notices) as error items on runs that
      // succeed, so an error item is logged but never treated as a failure; the exit code decides.
      return { message: `Codex warning: ${shorten(item.message, 200)}`, phase: null };
    default:
      return null;
  }
}

function createRunState() {
  return {
    threadId: null,
    threadMismatch: null,
    usage: null,
    lastAgentMessage: "",
    reasoningSummary: [],
    failureMessages: [],
    fileChanges: [],
    commandExecutions: []
  };
}

function recordCompletedItem(state, item, onProgress) {
  if (item.type === "agent_message" && item.text) {
    state.lastAgentMessage = item.text;
    emitLogBlock(onProgress, `Assistant message captured: ${shorten(item.text)}`, "Assistant message", item.text);
  } else if (item.type === "reasoning" && item.text) {
    const section = String(item.text).replace(/\s+/g, " ").trim();
    if (section && !state.reasoningSummary.includes(section)) {
      state.reasoningSummary.push(section);
      emitLogBlock(onProgress, `Reasoning summary captured: ${shorten(section)}`, "Reasoning summary", `- ${section}`);
    }
  } else if (item.type === "file_change") {
    state.fileChanges.push(item);
  } else if (item.type === "command_execution") {
    state.commandExecutions.push(item);
  }
}

function handleEvent(state, event, context) {
  const { onProgress } = context;
  switch (event?.type) {
    case "thread.started": {
      const threadId = typeof event.thread_id === "string" ? event.thread_id : null;
      if (context.expectedThreadId && threadId !== context.expectedThreadId) {
        state.threadMismatch = threadId;
        context.stop();
        return;
      }
      state.threadId = threadId;
      emitProgress(onProgress, `Thread ready (${threadId}).`, "starting", { threadId });
      return;
    }
    case "turn.started":
      emitProgress(onProgress, "Turn started.", "starting");
      return;
    case "item.started": {
      const update = event.item ? describeStartedItem(event.item) : null;
      emitProgress(onProgress, update?.message, update?.phase ?? null);
      return;
    }
    case "item.completed": {
      if (!event.item) {
        return;
      }
      recordCompletedItem(state, event.item, onProgress);
      const update = describeCompletedItem(event.item);
      emitProgress(onProgress, update?.message, update?.phase ?? null);
      return;
    }
    case "turn.completed":
      state.usage = event.usage ?? null;
      emitProgress(onProgress, `Turn completed${formatUsage(event.usage)}.`, "finalizing");
      return;
    case "turn.failed": {
      const message = event.error?.message ?? "Codex turn failed.";
      state.failureMessages.push(message);
      emitProgress(onProgress, `Codex error: ${message}`, "failed");
      return;
    }
    case "error":
      if (event.message) {
        state.failureMessages.push(event.message);
        emitProgress(onProgress, `Codex error: ${event.message}`, null);
      }
      return;
    default:
      return;
  }
}

function readOutputFile(outputFile) {
  try {
    return fs.readFileSync(outputFile, "utf8");
  } catch {
    return "";
  }
}

function removeFile(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // Already gone.
  }
}

/**
 * Runs one `codex exec` process to completion.
 *
 * `ownProcessGroup` puts Codex in its own process group and forwards SIGINT/SIGTERM/SIGHUP from
 * this process to it (foreground runs). Without it Codex stays in this process's group, so a
 * signal to the group (background worker cancel) reaches both.
 */
function runCodexExec({ args, cwd, prompt, outputFile, expectedThreadId = null, ownProcessGroup = false, onProgress, onSpawn }) {
  fs.writeFileSync(outputFile, "", { encoding: "utf8", mode: 0o600 });
  const useProcessGroup = ownProcessGroup && process.platform !== "win32";

  return new Promise((resolve, reject) => {
    const state = createRunState();
    let stderr = "";
    let lineBuffer = "";
    let stopSignal = null;
    let killTimer = null;
    let settled = false;

    let child;
    try {
      child = spawn("codex", args, {
        cwd,
        env: process.env,
        shell: false,
        detached: useProcessGroup,
        stdio: [prompt == null ? "ignore" : "pipe", "pipe", "pipe"],
        windowsHide: true
      });
    } catch (error) {
      removeFile(outputFile);
      reject(error);
      return;
    }

    const signalChild = (signal) => {
      try {
        if (useProcessGroup) {
          process.kill(-child.pid, signal);
        } else {
          child.kill(signal);
        }
      } catch {
        // Already exited.
      }
    };

    const stop = (reason = "SIGTERM") => {
      if (stopSignal) {
        return;
      }
      stopSignal = reason;
      signalChild("SIGTERM");
      killTimer = setTimeout(() => signalChild("SIGKILL"), KILL_GRACE_MS);
    };

    const forwardedHandlers = new Map();
    if (useProcessGroup) {
      for (const signal of FORWARDED_SIGNALS) {
        const handler = () => stop(signal);
        forwardedHandlers.set(signal, handler);
        process.on(signal, handler);
      }
    }

    const finish = () => {
      for (const [signal, handler] of forwardedHandlers) {
        process.off(signal, handler);
      }
      if (killTimer) {
        clearTimeout(killTimer);
      }
    };

    const context = { onProgress, expectedThreadId, stop: () => stop("thread-mismatch") };
    const handleLine = (line) => {
      if (!line.trim()) {
        return;
      }
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      handleEvent(state, event, context);
    };

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      lineBuffer += chunk;
      let newlineIndex = lineBuffer.indexOf("\n");
      while (newlineIndex !== -1) {
        handleLine(lineBuffer.slice(0, newlineIndex));
        lineBuffer = lineBuffer.slice(newlineIndex + 1);
        newlineIndex = lineBuffer.indexOf("\n");
      }
    });
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });

    child.on("error", (error) => {
      if (settled) {
        return;
      }
      settled = true;
      finish();
      removeFile(outputFile);
      if (error?.code === "ENOENT") {
        reject(new Error(`Codex CLI was not found on PATH. Install it with \`${INSTALL_COMMAND}\`, then rerun \`/codex:setup\`.`));
        return;
      }
      reject(error);
    });

    child.on("spawn", () => {
      onSpawn?.(child.pid);
      if (prompt != null) {
        child.stdin.on("error", () => {});
        child.stdin.end(prompt);
      }
    });

    child.on("close", (code, signal) => {
      if (settled) {
        return;
      }
      settled = true;
      finish();
      handleLine(lineBuffer);
      const finalMessage = readOutputFile(outputFile).trim() || state.lastAgentMessage;
      removeFile(outputFile);
      const cleanedStderr = cleanCodexStderr(stderr);

      if (state.threadMismatch !== null) {
        reject(
          new Error(
            `Codex started thread ${state.threadMismatch ?? "(unknown)"} instead of resuming ${expectedThreadId}, so the run was stopped. Nothing was continued; start a fresh run with --fresh or check the thread with \`codex resume ${expectedThreadId}\`.`
          )
        );
        return;
      }
      if (stopSignal) {
        reject(new Error(`Codex run stopped by ${stopSignal} before it finished.`));
        return;
      }

      const status = code === 0 ? 0 : 1;
      const failureDetail =
        state.failureMessages.at(-1) ?? (cleanedStderr || `codex exited with ${signal ? `signal ${signal}` : `code ${code}`}`);
      resolve({
        status,
        threadId: state.threadId,
        finalMessage,
        reasoningSummary: state.reasoningSummary,
        usage: state.usage,
        error: status === 0 ? null : { message: failureDetail },
        stderr: cleanedStderr,
        touchedFiles: [...new Set(state.fileChanges.flatMap((change) => (change.changes ?? []).map((entry) => entry.path).filter(Boolean)))],
        commandExecutions: state.commandExecutions
      });
    });
  });
}

function modelArgs(model) {
  return model ? ["-m", model] : [];
}

function effortArgs(effort) {
  return effort ? ["-c", `model_reasoning_effort=${effort}`] : [];
}

/**
 * Fresh task: `codex exec -s <sandbox> -C <root> --skip-git-repo-check --json --output-last-message <file> [-m] [-c effort] [--output-schema] -`.
 * Resume:     `codex exec resume --skip-git-repo-check --json --output-last-message <file> -c sandbox_mode=<sandbox> [-m] [-c effort] <threadId> -`.
 * `resume` has no -s or -C, so cwd is set on the spawn and the sandbox goes through -c.
 * Tasks may run outside a Git repository (the workspace root then falls back to the cwd), so both
 * skip Codex's Git-repository check.
 */
export async function runCodexTask(cwd, options) {
  const sandbox = options.sandbox ?? "read-only";
  const prompt = options.prompt?.trim() || (options.resumeThreadId ? DEFAULT_CONTINUE_PROMPT : "");
  if (!prompt) {
    throw new Error("A prompt is required for this Codex run.");
  }

  const outputArgs = ["--skip-git-repo-check", "--json", "--output-last-message", options.outputFile];
  let args;
  if (options.resumeThreadId) {
    emitProgress(options.onProgress, `Resuming Codex thread ${options.resumeThreadId}.`, "starting");
    args = [
      "exec",
      "resume",
      ...outputArgs,
      "-c",
      `sandbox_mode=${sandbox}`,
      ...modelArgs(options.model),
      ...effortArgs(options.effort),
      options.resumeThreadId,
      "-"
    ];
  } else {
    emitProgress(options.onProgress, "Starting Codex task.", "starting");
    args = [
      "exec",
      "-s",
      sandbox,
      "-C",
      cwd,
      ...outputArgs,
      ...modelArgs(options.model),
      ...effortArgs(options.effort),
      ...(options.outputSchemaPath ? ["--output-schema", options.outputSchemaPath] : []),
      "-"
    ];
  }

  return runCodexExec({
    args,
    cwd,
    prompt,
    outputFile: options.outputFile,
    expectedThreadId: options.resumeThreadId ?? null,
    ownProcessGroup: options.ownProcessGroup,
    onProgress: options.onProgress,
    onSpawn: options.onSpawn
  });
}

const USAGE_FIELDS = ["input_tokens", "cached_input_tokens", "cache_write_input_tokens", "output_tokens", "reasoning_output_tokens"];
const ROLLOUT_HEADER_BYTES = 64 * 1024;
// Slack for coarse file-system timestamps when picking rollouts written during the run.
const ROLLOUT_MTIME_SLACK_MS = 2000;

function usageIsEmpty(usage) {
  if (!usage || typeof usage !== "object") {
    return true;
  }
  return USAGE_FIELDS.every((field) => !usage[field]);
}

function resolveCodexHome() {
  return process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
}

// Rollouts live under sessions/YYYY/MM/DD by local date; a run can straddle midnight.
function sessionDayDirs(sessionsDir, sinceMs, untilMs) {
  const dirs = new Set();
  for (const time of [sinceMs, untilMs]) {
    const date = new Date(time);
    const pad = (value) => String(value).padStart(2, "0");
    dirs.add(path.join(sessionsDir, String(date.getFullYear()), pad(date.getMonth() + 1), pad(date.getDate())));
  }
  return [...dirs];
}

function readRolloutHeader(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const buffer = Buffer.alloc(ROLLOUT_HEADER_BYTES);
    const bytesRead = fs.readSync(fd, buffer, 0, ROLLOUT_HEADER_BYTES, 0);
    const firstLine = buffer.subarray(0, bytesRead).toString("utf8").split("\n", 1)[0];
    return JSON.parse(firstLine);
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

function readRolloutTotalUsage(filePath) {
  let lines;
  try {
    lines = fs.readFileSync(filePath, "utf8").split("\n");
  } catch {
    return null;
  }
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    if (!lines[index].includes('"token_count"')) {
      continue;
    }
    try {
      const total = JSON.parse(lines[index]).payload?.info?.total_token_usage;
      if (total && typeof total === "object") {
        return total;
      }
    } catch {
      // A torn line; keep looking further back.
    }
  }
  return null;
}

/**
 * `codex exec review` runs the review in a sub-thread whose usage never reaches the JSON
 * stream: the parent's `turn.completed` reports zeros. The sub-thread's rollout names the
 * parent in its session_meta, so its recorded totals are summed from there.
 */
export function findSubthreadUsage(parentThreadId, { sinceMs, untilMs = Date.now(), codexHome = resolveCodexHome() } = {}) {
  if (!parentThreadId) {
    return null;
  }
  const earliest = (sinceMs ?? untilMs) - ROLLOUT_MTIME_SLACK_MS;
  const sum = Object.fromEntries(USAGE_FIELDS.map((field) => [field, 0]));
  let found = false;
  for (const dir of sessionDayDirs(path.join(codexHome, "sessions"), earliest, untilMs)) {
    let names;
    try {
      names = fs.readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of names) {
      if (!name.endsWith(".jsonl")) {
        continue;
      }
      const filePath = path.join(dir, name);
      try {
        if (fs.statSync(filePath).mtimeMs < earliest) {
          continue;
        }
      } catch {
        continue;
      }
      const header = readRolloutHeader(filePath);
      if (header?.type !== "session_meta" || header.payload?.parent_thread_id !== parentThreadId) {
        continue;
      }
      const total = readRolloutTotalUsage(filePath);
      if (!total) {
        continue;
      }
      found = true;
      for (const field of USAGE_FIELDS) {
        sum[field] += Number.isFinite(total[field]) ? total[field] : 0;
      }
    }
  }
  return found ? sum : null;
}

/**
 * Built-in review: `codex exec review --uncommitted | --base <ref> -c sandbox_mode=read-only [-m] --json --output-last-message <file>`.
 */
export async function runCodexReview(cwd, options) {
  const targetArgs = options.target.mode === "branch" ? ["--base", options.target.baseRef] : ["--uncommitted"];
  const startedAt = Date.now();
  emitProgress(options.onProgress, "Starting Codex review.", "reviewing");
  const result = await runCodexExec({
    args: [
      "exec",
      "review",
      ...targetArgs,
      "-c",
      "sandbox_mode=read-only",
      ...modelArgs(options.model),
      "--json",
      "--output-last-message",
      options.outputFile
    ],
    cwd,
    prompt: null,
    outputFile: options.outputFile,
    ownProcessGroup: options.ownProcessGroup,
    onProgress: options.onProgress,
    onSpawn: options.onSpawn
  });
  if (usageIsEmpty(result.usage)) {
    const subthreadUsage = findSubthreadUsage(result.threadId, { sinceMs: startedAt, codexHome: options.codexHome });
    if (subthreadUsage) {
      result.usage = subthreadUsage;
      emitProgress(options.onProgress, `Review sub-thread usage${formatUsage(subthreadUsage)}.`, "finalizing");
    }
  }
  if (result.finalMessage) {
    emitLogBlock(options.onProgress, "Review output captured.", "Review output", result.finalMessage, "finalizing");
  }
  return result;
}

export function parseStructuredOutput(rawOutput, fallback = {}) {
  if (!rawOutput) {
    return {
      parsed: null,
      parseError: fallback.failureMessage ?? "Codex did not return a final structured message.",
      rawOutput: rawOutput ?? "",
      ...fallback
    };
  }

  try {
    return {
      parsed: JSON.parse(rawOutput),
      parseError: null,
      rawOutput,
      ...fallback
    };
  } catch (error) {
    return {
      parsed: null,
      parseError: error.message,
      rawOutput,
      ...fallback
    };
  }
}

export { DEFAULT_CONTINUE_PROMPT };
