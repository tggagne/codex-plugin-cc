#!/usr/bin/env node

import fs from "node:fs";
import process from "node:process";

import { terminateProcessTreeAndWait } from "./lib/process.mjs";
import { listJobs, readJobFile, resolveJobFile, resolveStateFile, upsertJob, writeJobFile } from "./lib/state.mjs";
import { appendLogLine, nowIso, SESSION_ID_ENV } from "./lib/tracked-jobs.mjs";
import { resolveWorkspaceRoot } from "./lib/workspace.mjs";

const PLUGIN_DATA_ENV = "CLAUDE_PLUGIN_DATA";
const SESSION_END_MESSAGE = "Stopped because the Claude session ended.";

function readHookInput() {
  const raw = fs.readFileSync(0, "utf8").trim();
  if (!raw) {
    return {};
  }
  return JSON.parse(raw);
}

function shellEscape(value) {
  return `'${String(value).replace(/'/g, `'\"'\"'`)}'`;
}

function appendEnvVar(name, value) {
  if (!process.env.CLAUDE_ENV_FILE || value == null || value === "") {
    return;
  }
  fs.appendFileSync(process.env.CLAUDE_ENV_FILE, `export ${name}=${shellEscape(value)}\n`, "utf8");
}

function markStopped(workspaceRoot, job, completedAt) {
  const patch = {
    status: "cancelled",
    phase: "cancelled",
    pid: null,
    codexPid: null,
    errorMessage: SESSION_END_MESSAGE,
    completedAt
  };
  const jobFile = resolveJobFile(workspaceRoot, job.id);
  const stored = fs.existsSync(jobFile) ? readJobFile(jobFile) : job;
  writeJobFile(workspaceRoot, job.id, { ...stored, ...patch, cancelledAt: completedAt });
  upsertJob(workspaceRoot, { id: job.id, ...patch });
  appendLogLine(job.logFile, SESSION_END_MESSAGE);
}

// Stops this session's still-running jobs. Finished job records stay: `--resume` reads them.
async function stopSessionJobs(cwd, sessionId) {
  if (!cwd || !sessionId) {
    return;
  }

  const workspaceRoot = resolveWorkspaceRoot(cwd);
  if (!fs.existsSync(resolveStateFile(workspaceRoot))) {
    return;
  }

  const runningJobs = listJobs(workspaceRoot).filter(
    (job) => job.sessionId === sessionId && (job.status === "queued" || job.status === "running")
  );
  if (runningJobs.length === 0) {
    return;
  }

  const completedAt = nowIso();
  for (const job of runningJobs) {
    markStopped(workspaceRoot, job, completedAt);
  }

  await Promise.all(
    runningJobs.flatMap((job) =>
      [job.pid, job.codexPid].map((pid) =>
        terminateProcessTreeAndWait(pid ?? Number.NaN).catch(() => {
          // Ignore teardown failures during session shutdown.
        })
      )
    )
  );
}

function handleSessionStart(input) {
  appendEnvVar(SESSION_ID_ENV, input.session_id);
  appendEnvVar(PLUGIN_DATA_ENV, process.env[PLUGIN_DATA_ENV]);
}

async function main() {
  const input = readHookInput();
  const eventName = process.argv[2] ?? input.hook_event_name ?? "";

  if (eventName === "SessionStart") {
    handleSessionStart(input);
    return;
  }

  if (eventName === "SessionEnd") {
    await stopSessionJobs(input.cwd || process.cwd(), input.session_id || process.env[SESSION_ID_ENV]);
  }
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exit(1);
});
