import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ProjectGrant, ProjectRecord } from "@work-intelligence/core";

/*
 * What a project's row said when Git was read for it (#706 A4):
 *
 *   stamp(p) = sha256(id, root_path, status, git_checkout_root, follow_worktrees)
 *   held(o)  ⟺ o.stamp = stamp(p) inside the write transaction
 *
 * Git runs before the transaction, so the user can end the grant, move the project or pause it while Git runs. Each
 * observation carries the stamp it was read under, and one that is not held is not a fact: the write itself goes on,
 * with what the Agent said. Only equality is asked, so the stamp is a digest and no path leaves the store in it.
 * Cost: one read of one row by its key, and only for a write that brings an observation.
 */
export interface Stamped {
  /** Absent for an observation made for no project, which is held by none. */
  readonly stamp?: string;
}

export function stampOf(project: Pick<ProjectRecord, "id" | "rootPath" | "status">, grant: ProjectGrant): string {
  return createHash("sha256")
    .update(JSON.stringify([project.id, project.rootPath, project.status, grant.checkoutRoot, grant.followWorktrees]))
    .digest("hex");
}

type StampRow = {
  root_path: string;
  status: ProjectRecord["status"];
  git_checkout_root: string | null;
  follow_worktrees: number;
};

function readStamp(db: DatabaseSync, projectId: string): string | undefined {
  const row = db
    .prepare("SELECT root_path, status, git_checkout_root, follow_worktrees FROM projects WHERE id = ?")
    .get(projectId) as StampRow | undefined;
  return (
    row &&
    stampOf(
      { id: projectId, rootPath: row.root_path, status: row.status },
      { checkoutRoot: row.git_checkout_root, followWorktrees: row.follow_worktrees === 1 },
    )
  );
}

/** Lets an observation through while it is held; for use inside the write transaction. */
export function heldObservations(
  db: DatabaseSync,
  projectId: string,
): <T extends Stamped>(observation: T | undefined) => T | undefined {
  let current: { stamp: string | undefined } | undefined;
  return (observation) => {
    if (observation?.stamp === undefined) return undefined;
    current ??= { stamp: readStamp(db, projectId) };
    return observation.stamp === current.stamp ? observation : undefined;
  };
}
