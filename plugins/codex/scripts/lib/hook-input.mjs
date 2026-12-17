/**
 * Hook payloads from the two hosts this plugin runs under, read into one shape.
 *
 * Claude Code sends snake_case fields (`session_id`, `cwd`, `last_assistant_message`) and blocks a
 * stop with `{"decision": "block"}`. Antigravity sends camelCase fields (`conversationId`,
 * `workspacePaths`, `cwd`, `transcriptPath`, `terminationReason`), has no last-message field, and
 * keeps the agent going only with `{"decision": "continue"}`; any other decision lets it stop.
 */
import fs from "node:fs";

export const HOST_CLAUDE = "claude";
export const HOST_ANTIGRAVITY = "antigravity";

// The end of a transcript is enough to find the latest reply; transcripts can be large.
const TRANSCRIPT_TAIL_BYTES = 2 * 1024 * 1024;
const MAX_ASSISTANT_MESSAGE_CHARS = 20_000;

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value;
    }
  }
  return null;
}

function readFileTail(filePath, maxBytes) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const { size } = fs.fstatSync(fd);
    const length = Math.min(size, maxBytes);
    const buffer = Buffer.alloc(length);
    fs.readSync(fd, buffer, 0, length, size - length);
    const text = buffer.toString("utf8");
    // A tail read can start mid-line; drop that partial first line.
    return length < size ? text.slice(text.indexOf("\n") + 1) : text;
  } catch {
    return "";
  } finally {
    if (fd !== undefined) {
      fs.closeSync(fd);
    }
  }
}

/**
 * The latest assistant reply in an Antigravity transcript (JSONL, one step per line): the last
 * `PLANNER_RESPONSE` step from the model that has text `content`. Returns "" when the transcript
 * is missing, unreadable or holds no such step, so the review runs without that context.
 */
export function readLastAssistantMessage(transcriptPath, options = {}) {
  if (!transcriptPath) {
    return "";
  }
  const lines = readFileTail(transcriptPath, options.maxBytes ?? TRANSCRIPT_TAIL_BYTES).split("\n");
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index].trim();
    if (!line.includes("PLANNER_RESPONSE")) {
      continue;
    }
    let step;
    try {
      step = JSON.parse(line);
    } catch {
      continue;
    }
    if (step?.type !== "PLANNER_RESPONSE" || step.source !== "MODEL") {
      continue;
    }
    const content = typeof step.content === "string" ? step.content.trim() : "";
    if (!content) {
      continue;
    }
    return content.length > MAX_ASSISTANT_MESSAGE_CHARS ? `${content.slice(0, MAX_ASSISTANT_MESSAGE_CHARS)}\n[truncated]` : content;
  }
  return "";
}

/** Reads either host's hook payload into the fields this plugin's hooks use. */
export function normalizeHookInput(raw = {}, options = {}) {
  const input = raw && typeof raw === "object" ? raw : {};
  const isAntigravity = typeof input.conversationId === "string" || typeof input.hookEventName === "string";
  const workspacePath = Array.isArray(input.workspacePaths) ? firstString(...input.workspacePaths) : null;
  const transcriptPath = firstString(input.transcriptPath, input.transcript_path);

  let lastAssistantMessage = firstString(input.last_assistant_message) ?? "";
  if (!lastAssistantMessage && isAntigravity) {
    lastAssistantMessage = readLastAssistantMessage(transcriptPath, options);
  }

  return {
    host: isAntigravity ? HOST_ANTIGRAVITY : HOST_CLAUDE,
    eventName: firstString(input.hook_event_name, input.hookEventName),
    sessionId: firstString(input.session_id, input.conversationId),
    cwd: firstString(input.cwd, workspacePath),
    transcriptPath,
    lastAssistantMessage: lastAssistantMessage.trim(),
    // Antigravity only: why the agent loop ended. Claude Code's Stop has no such field.
    terminationReason: firstString(input.terminationReason),
    // Antigravity only: the agent is already doing work an earlier Stop hook asked for this turn.
    continuationActive: input.continuationActive === true
  };
}

/** The stop-hook output that keeps the agent working, in the host's own terms. */
export function blockStopDecision(host, reason) {
  return { decision: host === HOST_ANTIGRAVITY ? "continue" : "block", reason };
}

/**
 * Whether a stop should be reviewed. Claude Code fires Stop when a turn ends; Antigravity fires it
 * whenever the agent loop ends, so only its normal end of a turn is reviewed, not a cancel, an
 * error or a hit limit. Antigravity's contract also asks a Stop hook not to keep the agent going
 * again once it already has this turn (`continuationActive`), so that a finding Codex keeps
 * reporting cannot loop the agent; the next user message starts a turn that is reviewed again.
 */
export function isReviewableStop(normalized) {
  if (normalized.host !== HOST_ANTIGRAVITY) {
    return true;
  }
  if (normalized.continuationActive) {
    return false;
  }
  return !normalized.terminationReason || normalized.terminationReason === "NO_TOOL_CALL";
}
