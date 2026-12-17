import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { buildEnv, installFakeCodex } from "./fake-codex-fixture.mjs";
import { initGitRepo, makeTempDir, run } from "./helpers.mjs";
import {
  HOST_ANTIGRAVITY,
  HOST_CLAUDE,
  blockStopDecision,
  isReviewableStop,
  normalizeHookInput,
  readLastAssistantMessage
} from "../plugins/codex/scripts/lib/hook-input.mjs";
import { readSessionId } from "../plugins/codex/scripts/lib/tracked-jobs.mjs";
import { resolveStateDir } from "../plugins/codex/scripts/lib/state.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ROOT = path.join(ROOT, "plugins", "codex");
const SCRIPT = path.join(PLUGIN_ROOT, "scripts", "codex-companion.mjs");
const STOP_HOOK = path.join(PLUGIN_ROOT, "scripts", "stop-review-gate-hook.mjs");

function writeTranscript(dir, steps) {
  const file = path.join(dir, "transcript.jsonl");
  fs.writeFileSync(file, steps.map((step) => (typeof step === "string" ? step : JSON.stringify(step))).join("\n") + "\n");
  return file;
}

function plannerResponse(content, extra = {}) {
  return { step_index: "1", source: "MODEL", type: "PLANNER_RESPONSE", status: "DONE", content, ...extra };
}

function makeRepo() {
  const repo = makeTempDir();
  initGitRepo(repo);
  fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
  run("git", ["add", "README.md"], { cwd: repo });
  run("git", ["commit", "-m", "init"], { cwd: repo });
  return repo;
}

function readJobs(repo) {
  return JSON.parse(fs.readFileSync(path.join(resolveStateDir(repo), "state.json"), "utf8")).jobs;
}

test("normalizeHookInput passes Claude Code's fields through unchanged", () => {
  const hook = normalizeHookInput({
    hook_event_name: "Stop",
    session_id: "sess-1",
    cwd: "/repo",
    last_assistant_message: "  Done.  ",
    transcript_path: "/tmp/claude.jsonl"
  });
  assert.deepEqual(hook, {
    host: HOST_CLAUDE,
    eventName: "Stop",
    sessionId: "sess-1",
    cwd: "/repo",
    transcriptPath: "/tmp/claude.jsonl",
    lastAssistantMessage: "Done.",
    terminationReason: null,
    continuationActive: false
  });
});

test("normalizeHookInput reads Antigravity's camelCase fields and its transcript", () => {
  const dir = makeTempDir();
  const transcriptPath = writeTranscript(dir, [plannerResponse("I added transfer() to bank.js.")]);
  const hook = normalizeHookInput({
    hookEventName: "Stop",
    conversationId: "conv-1",
    workspacePaths: ["/workspace"],
    transcriptPath,
    terminationReason: "NO_TOOL_CALL"
  });
  assert.equal(hook.host, HOST_ANTIGRAVITY);
  assert.equal(hook.eventName, "Stop");
  assert.equal(hook.sessionId, "conv-1");
  assert.equal(hook.cwd, "/workspace", "falls back to the first workspace path when cwd is absent");
  assert.equal(hook.lastAssistantMessage, "I added transfer() to bank.js.");
  assert.equal(hook.terminationReason, "NO_TOOL_CALL");

  assert.equal(normalizeHookInput({ conversationId: "c", cwd: "/agent-cwd", workspacePaths: ["/ws"] }).cwd, "/agent-cwd");
});

test("readLastAssistantMessage takes the last model reply that has text", () => {
  const dir = makeTempDir();
  const transcriptPath = writeTranscript(dir, [
    plannerResponse("First reply."),
    { source: "SYSTEM", type: "SYSTEM_MESSAGE", content: "system text" },
    plannerResponse("Second reply."),
    { source: "MODEL", type: "PLANNER_RESPONSE", tool_calls: "[...]" },
    { source: "MODEL", type: "GENERIC", content: "tool output" },
    "{not json PLANNER_RESPONSE"
  ]);
  assert.equal(readLastAssistantMessage(transcriptPath), "Second reply.");
});

test("readLastAssistantMessage returns nothing for a missing, empty or reply-less transcript", () => {
  const dir = makeTempDir();
  assert.equal(readLastAssistantMessage(null), "");
  assert.equal(readLastAssistantMessage(path.join(dir, "missing.jsonl")), "");
  fs.writeFileSync(path.join(dir, "empty.jsonl"), "");
  assert.equal(readLastAssistantMessage(path.join(dir, "empty.jsonl")), "");
  const noReply = writeTranscript(dir, [{ source: "SYSTEM", type: "SYSTEM_MESSAGE", content: "hi" }]);
  assert.equal(readLastAssistantMessage(noReply), "");
});

test("readLastAssistantMessage reads only the tail of a large transcript and caps the reply", () => {
  const dir = makeTempDir();
  const filler = plannerResponse("x".repeat(200));
  const huge = "y".repeat(25_000);
  const transcriptPath = writeTranscript(dir, [...Array.from({ length: 50 }, () => filler), plannerResponse(huge)]);
  const tail = readLastAssistantMessage(transcriptPath, { maxBytes: 30_000 });
  assert.ok(tail.startsWith("yyyy"), "found the last reply from a partial tail read");
  assert.ok(tail.endsWith("[truncated]"));
  assert.ok(tail.length < huge.length);
});

test("stop decisions and reviewable stops follow each host's contract", () => {
  assert.deepEqual(blockStopDecision(HOST_CLAUDE, "why"), { decision: "block", reason: "why" });
  assert.deepEqual(blockStopDecision(HOST_ANTIGRAVITY, "why"), { decision: "continue", reason: "why" });

  assert.equal(isReviewableStop({ host: HOST_CLAUDE, terminationReason: null }), true);
  assert.equal(isReviewableStop({ host: HOST_ANTIGRAVITY, terminationReason: "NO_TOOL_CALL" }), true);
  assert.equal(isReviewableStop({ host: HOST_ANTIGRAVITY, terminationReason: null }), true);
  for (const reason of ["USER_CANCELED", "ERROR", "MAX_INVOCATIONS", "MAX_FORCED_INVOCATIONS"]) {
    assert.equal(isReviewableStop({ host: HOST_ANTIGRAVITY, terminationReason: reason }), false, reason);
  }
  assert.equal(
    isReviewableStop({ host: HOST_ANTIGRAVITY, terminationReason: "NO_TOOL_CALL", continuationActive: true }),
    false,
    "a stop during a continuation the hook already asked for is not reviewed again"
  );
  assert.equal(normalizeHookInput({ conversationId: "c", continuationActive: true }).continuationActive, true);
});

test("readSessionId prefers Claude Code's session id and falls back to Antigravity's conversation id", () => {
  assert.equal(readSessionId({}), null);
  assert.equal(readSessionId({ ANTIGRAVITY_CONVERSATION_ID: "conv" }), "conv");
  assert.equal(readSessionId({ CODEX_COMPANION_SESSION_ID: "sess", ANTIGRAVITY_CONVERSATION_ID: "conv" }), "sess");
});

test("jobs started from an Antigravity shell are recorded and listed under its conversation id", () => {
  const repo = makeRepo();
  const binDir = makeTempDir();
  installFakeCodex(binDir);
  const agyEnv = { ...buildEnv(binDir), ANTIGRAVITY_CONVERSATION_ID: "conv-a" };

  assert.equal(run("node", [SCRIPT, "task", "first"], { cwd: repo, env: agyEnv }).status, 0);
  assert.equal(
    run("node", [SCRIPT, "task", "second"], { cwd: repo, env: { ...buildEnv(binDir), ANTIGRAVITY_CONVERSATION_ID: "conv-b" } }).status,
    0
  );
  assert.deepEqual(readJobs(repo).map((job) => job.sessionId).sort(), ["conv-a", "conv-b"]);

  const status = run("node", [SCRIPT, "status", "--json"], { cwd: repo, env: agyEnv });
  assert.equal(status.status, 0, status.stderr);
  const report = JSON.parse(status.stdout);
  const listed = [report.running ?? [], report.latestFinished ? [report.latestFinished] : [], report.recent ?? []]
    .flat()
    .map((job) => job.sessionId)
    .filter(Boolean);
  assert.ok(listed.length > 0);
  assert.ok(listed.every((sessionId) => sessionId === "conv-a"), `only conv-a jobs are listed: ${listed}`);
});

test("stop hook keeps an Antigravity agent working with continue and reviews its transcript reply", () => {
  const repo = makeRepo();
  const binDir = makeTempDir();
  installFakeCodex(binDir);
  const env = buildEnv(binDir);
  assert.equal(run("node", [SCRIPT, "setup", "--enable-review-gate", "--json"], { cwd: repo, env }).status, 0);
  const transcriptPath = writeTranscript(makeTempDir(), [plannerResponse("I rewrote the retry loop in app.js.")]);

  const result = run("node", [STOP_HOOK], {
    cwd: PLUGIN_ROOT,
    env,
    input: JSON.stringify({
      hookEventName: "Stop",
      conversationId: "conv-stop",
      cwd: repo,
      workspacePaths: [repo],
      transcriptPath,
      terminationReason: "NO_TOOL_CALL",
      executionNum: 0,
      fullyIdle: true
    })
  });
  assert.equal(result.status, 0, result.stderr);
  const payload = JSON.parse(result.stdout);
  assert.deepEqual(Object.keys(payload).sort(), ["decision", "reason"], "only keys Antigravity's strict parser knows");
  assert.equal(payload.decision, "continue");
  assert.match(payload.reason, /Missing empty-state guard/);

  const fakeState = JSON.parse(fs.readFileSync(path.join(binDir, "fake-codex-state.json"), "utf8"));
  assert.match(fakeState.lastExec.prompt, /I rewrote the retry loop in app\.js\./);
  assert.equal(readJobs(repo)[0].sessionId, "conv-stop");
});

test("stop hook does not review an Antigravity stop that was cancelled, failed or already continued", () => {
  const repo = makeRepo();
  const binDir = makeTempDir();
  installFakeCodex(binDir);
  const env = buildEnv(binDir);
  assert.equal(run("node", [SCRIPT, "setup", "--enable-review-gate", "--json"], { cwd: repo, env }).status, 0);

  const stops = [
    { terminationReason: "USER_CANCELED" },
    { terminationReason: "ERROR" },
    { terminationReason: "NO_TOOL_CALL", continuationActive: true, executionNum: 1 }
  ];
  for (const stop of stops) {
    const result = run("node", [STOP_HOOK], {
      cwd: PLUGIN_ROOT,
      env,
      input: JSON.stringify({ hookEventName: "Stop", conversationId: "conv-x", cwd: repo, ...stop })
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout.trim(), "", JSON.stringify(stop));
  }
  const statePath = path.join(binDir, "fake-codex-state.json");
  const execs = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, "utf8")).execs : [];
  assert.equal(execs.filter((exec) => exec.mode !== "review").length, 0, "no stop-time review task ran");
});

test("the Antigravity manifest, hooks and skills are consistent with the plugin", () => {
  const agyManifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, ".antigravity-plugin", "plugin.json"), "utf8"));
  const claudeManifest = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, ".claude-plugin", "plugin.json"), "utf8"));
  assert.equal(agyManifest.name, claudeManifest.name);
  assert.equal(agyManifest.version, claudeManifest.version);
  assert.equal(claudeManifest.skills, undefined, "Claude Code does not load the Antigravity skills");
  assert.equal(claudeManifest.hooks, undefined, "Claude Code does not load the root hooks.json");

  const hooks = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, "hooks.json"), "utf8"));
  assert.deepEqual(Object.keys(hooks.codex), ["Stop"], "Antigravity needs only the Stop hook");
  for (const handler of hooks.codex.Stop) {
    const scriptPath = handler.command.match(/\.\/(scripts\/[\w-]+\.mjs)/)?.[1];
    assert.ok(scriptPath && fs.existsSync(path.join(PLUGIN_ROOT, scriptPath)), handler.command);
  }

  const subcommands = new Set(["setup", "review", "adversarial-review", "task", "status", "result", "cancel"]);
  const skillNames = [];
  for (const dir of agyManifest.skills) {
    for (const name of fs.readdirSync(path.join(PLUGIN_ROOT, dir))) {
      const text = fs.readFileSync(path.join(PLUGIN_ROOT, dir, name, "SKILL.md"), "utf8");
      assert.match(text, new RegExp(`^---\\nname: ${name}\\n`), `${name} frontmatter names its folder`);
      assert.doesNotMatch(text, /CLAUDE_PLUGIN_ROOT|AskUserQuestion|BashOutput|\$ARGUMENTS/, `${name} uses no Claude-only names`);
      const used = [...text.matchAll(/node "\$CODEX_COMPANION" ([\w-]+)/g)].map((match) => match[1]);
      assert.ok(used.length > 0, `${name} runs the companion`);
      for (const subcommand of used) {
        assert.ok(subcommands.has(subcommand), `${name} uses a real subcommand: ${subcommand}`);
      }
      skillNames.push(name);
    }
  }
  const commandNames = fs.readdirSync(path.join(PLUGIN_ROOT, "commands")).map((file) => `codex-${path.basename(file, ".md")}`);
  assert.deepEqual(skillNames.sort(), commandNames.sort(), "one Antigravity skill per Claude command");
});
