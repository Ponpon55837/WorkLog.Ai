/**
 * The root of a placeholder project, the row an upgrade adds for a project that rows refer to and the database no
 * longer holds (#736), followed by that project's id. No project can have it: nothing exists under `/dev/null`, Windows
 * allows no `:` in a folder name, and it is absolute, so no reader resolves it against the current folder.
 */
export const MISSING_PROJECT_ROOT = "/dev/null/missing-project:";

/** Whether a root stands for a project that is gone: there is no folder to look for, ask about or move. */
export function isMissingProjectRoot(root: string): boolean {
  return root.startsWith(MISSING_PROJECT_ROOT);
}
