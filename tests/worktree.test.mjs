import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { buildEnv, installFakeCodex } from "./fake-codex-fixture.mjs";
import { initGitRepo, makeTempDir, run } from "./helpers.mjs";
import { resolveMainWorktreeRoot } from "../plugins/codex/scripts/lib/git.mjs";
import { resolveSettingsRoot } from "../plugins/codex/scripts/lib/workspace.mjs";
import { listJobs, saveState } from "../plugins/codex/scripts/lib/state.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PLUGIN_ROOT = path.join(ROOT, "plugins", "codex");
const SCRIPT = path.join(PLUGIN_ROOT, "scripts", "codex-companion.mjs");
const STOP_HOOK = path.join(PLUGIN_ROOT, "scripts", "stop-review-gate-hook.mjs");

function real(dir) {
  return fs.realpathSync.native(dir);
}

// A main checkout ("hub") with one commit and a linked worktree beside it.
function makeRepoWithWorktree() {
  const parent = makeTempDir();
  const hub = path.join(parent, "hub");
  fs.mkdirSync(hub);
  initGitRepo(hub);
  fs.writeFileSync(path.join(hub, "README.md"), "hello\n");
  run("git", ["add", "README.md"], { cwd: hub });
  run("git", ["commit", "-m", "init"], { cwd: hub });
  const worktree = path.join(parent, "wt-feature");
  const added = run("git", ["worktree", "add", "-b", "feature", worktree], { cwd: hub });
  assert.equal(added.status, 0, added.stderr);
  return { hub, worktree };
}

function gateEnabled(cwd, env, flag) {
  const args = [SCRIPT, "setup", ...(flag ? [flag] : []), "--json"];
  const result = run("node", args, { cwd, env });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout).reviewGateEnabled;
}

test("resolveMainWorktreeRoot names the main checkout only from a linked worktree", () => {
  const { hub, worktree } = makeRepoWithWorktree();
  assert.equal(real(resolveMainWorktreeRoot(worktree)), real(hub));
  assert.equal(resolveMainWorktreeRoot(hub), null, "the main checkout is not a linked worktree");
  assert.equal(resolveMainWorktreeRoot(makeTempDir()), null, "outside a repository");

  assert.equal(real(resolveSettingsRoot(worktree)), real(hub));
  assert.equal(real(resolveSettingsRoot(path.join(hub))), real(hub));
});

test("the review gate is shared by a repository's main checkout and its worktrees", () => {
  const { hub, worktree } = makeRepoWithWorktree();
  const binDir = makeTempDir();
  installFakeCodex(binDir);
  const env = buildEnv(binDir);

  assert.equal(gateEnabled(worktree, env), false);
  assert.equal(gateEnabled(hub, env, "--enable-review-gate"), true);
  assert.equal(gateEnabled(worktree, env), true, "a gate enabled in the main checkout applies in the worktree");

  assert.equal(gateEnabled(worktree, env, "--disable-review-gate"), false);
  assert.equal(gateEnabled(hub, env), false, "a gate disabled in the worktree is off in the main checkout too");
});

test("the stop hook in a worktree reviews when the gate was enabled in the main checkout", () => {
  const { hub, worktree } = makeRepoWithWorktree();
  const binDir = makeTempDir();
  installFakeCodex(binDir);
  const env = buildEnv(binDir);
  assert.equal(gateEnabled(hub, env, "--enable-review-gate"), true);

  const result = run("node", [STOP_HOOK], {
    cwd: worktree,
    env,
    input: JSON.stringify({ cwd: worktree, session_id: "sess-wt", last_assistant_message: "I edited the README." })
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).decision, "block", "the gate ran a review in the worktree");
});

test("jobs stay with the worktree they ran in", () => {
  const { hub, worktree } = makeRepoWithWorktree();
  const binDir = makeTempDir();
  installFakeCodex(binDir);
  const env = buildEnv(binDir);

  assert.equal(run("node", [SCRIPT, "task", "in the worktree"], { cwd: worktree, env }).status, 0);
  assert.equal(listJobs(worktree).length, 1);
  assert.equal(listJobs(hub).length, 0, "the main checkout does not list the worktree's job");
});

test("a gate enabled in a worktree before settings were shared stays on until it is turned off", () => {
  const { hub, worktree } = makeRepoWithWorktree();
  const binDir = makeTempDir();
  installFakeCodex(binDir);
  const env = buildEnv(binDir);
  // What an earlier version left behind: the setting in the worktree's own state file.
  saveState(worktree, { config: { stopReviewGate: true }, jobs: [] });

  assert.equal(gateEnabled(worktree, env), true, "the worktree's earlier setting is honoured");
  assert.equal(gateEnabled(hub, env), false, "it does not leak into the main checkout");

  assert.equal(gateEnabled(hub, env, "--disable-review-gate"), false);
  assert.equal(gateEnabled(worktree, env), false, "turning the gate off in the main checkout clears it");

  assert.equal(gateEnabled(worktree, env, "--enable-review-gate"), true);
  assert.equal(gateEnabled(hub, env), true);
  assert.equal(gateEnabled(worktree, env, "--disable-review-gate"), false);
  assert.equal(gateEnabled(hub, env), false);
  assert.equal(gateEnabled(worktree, env), false, "turning it off from the worktree clears both");
});
