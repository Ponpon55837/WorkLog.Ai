import type { WorkSessionRecord } from "@work-intelligence/core";

/** The files a record changed, each once: a renamed file counts under its new name only. */
export function changedPaths(session: Pick<WorkSessionRecord, "changedFiles" | "changedFileChanges">): string[] {
  const renamedFrom = new Set(
    (session.changedFileChanges ?? []).flatMap((change) => (change.previousPath ? [change.previousPath] : [])),
  );
  return session.changedFiles.filter((path) => !renamedFrom.has(path));
}
