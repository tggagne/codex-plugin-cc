import { ensureGitRepository, resolveMainWorktreeRoot } from "./git.mjs";

export function resolveWorkspaceRoot(cwd) {
  try {
    return ensureGitRepository(cwd);
  } catch {
    return cwd;
  }
}

/**
 * Where a repository's settings live: its main checkout, so that every linked worktree
 * (`git worktree add`) shares them. Outside a linked worktree this is the same folder as
 * `resolveWorkspaceRoot`, so a normal checkout keeps the settings it already has.
 */
export function resolveSettingsRoot(cwd) {
  return resolveMainWorktreeRoot(cwd) ?? resolveWorkspaceRoot(cwd);
}
