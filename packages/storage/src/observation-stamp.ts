import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { PolicyDecision, ProjectGrant, ProjectRecord } from "@work-intelligence/core";
import { ProjectPolicyGate } from "@work-intelligence/project-policy";
import { refusal, type Refusal } from "./policy-helper.js";
import { ProjectRepository } from "./project-repository.js";
import { runImmediateTransaction } from "./sqlite-transaction.js";

/*
 * What a project's row said when Git was read for it (#706 A4):
 *
 *   given(v)  v is computed from the request alone
 *   read(v)   v is computed from what can change and is not the request (what a Git process printed)
 *   stamp(p)  = sha256(id, root_path, status, git_checkout_root, follow_worktrees)
 *   stored(v) ⟹ given(v) ∨ ( read(v) ∧ stamp(v) = stamp_txn(p) )
 *
 * Git runs before the transaction, so the user can end the grant, move the project or pause it while Git runs. Each
 * value read from Git carries the stamp it was read under, and `holds` is the only way to `Held<T>`, the type a writer
 * asks of such a value. This is optimistic concurrency control with a read set of one row: the transaction is `BEGIN
 * IMMEDIATE`, so no writer can change the row between the comparison and the commit. A value that is not held is dropped;
 * only a commit the Agent sent as a prefix cannot be stored without it, and the call is refused. Only equality is asked,
 * so the stamp is a digest and no path leaves the store in it. Cost: one read of one row by its key, and only for a
 * write that brings a value read from Git.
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

declare const held: unique symbol;

/** A value read from Git that the write transaction found still current. */
export type Held<T> = T & { readonly [held]: true };

export type Holds = <T extends Stamped>(observation: T | undefined) => Held<T> | undefined;

type MemberDecision = Pick<PolicyDecision, "member" | "project" | "grant" | "canonicalRoot">;

type StampRow = {
  root_path: string;
  status: ProjectRecord["status"];
  git_checkout_root: string | null;
  follow_worktrees: number;
};

/** The project's status and stamp as its row says now. */
function readRow(db: DatabaseSync, projectId: string): { status: ProjectRecord["status"]; stamp: string } | undefined {
  const row = db
    .prepare("SELECT root_path, status, git_checkout_root, follow_worktrees FROM projects WHERE id = ?")
    .get(projectId) as StampRow | undefined;
  return (
    row && {
      status: row.status,
      stamp: stampOf(
        { id: projectId, rootPath: row.root_path, status: row.status },
        { checkoutRoot: row.git_checkout_root, followWorktrees: row.follow_worktrees === 1 },
      ),
    }
  );
}

/*
 *   Commit(s → p) ⟹ p was decided by its registered folder ∨ ( Decide(ω, F_txn) = Allowed(p) ∧ stamp_gate(p) = stamp_txn(p) )
 *
 * Which project a member folder records in is read from what can change (the repository's checkouts, what is registered
 * at them and the follow grants), and registering the folder itself or a second follower changes the answer without
 * touching p's row. So a write for a member folder takes the gate's own decision again inside its transaction, over the
 * database as it is then and the checkouts the first decision verified: no Git and no file is read, and the cost is one
 * read by the folder and one indexed batch of at most 256 paths. A registered folder is what the request says, so it
 * reads nothing here.
 */

/** The refusal to answer with when the membership a decision rests on no longer holds; for use inside the transaction. */
export function movedOn(
  db: DatabaseSync,
  { member, project, grant, canonicalRoot }: MemberDecision,
): Pick<PolicyDecision, "projectStatus" | "reason"> | undefined {
  if (!member || !project || !grant) return undefined;
  const projects = new ProjectRepository(db);
  const now = new ProjectPolicyGate({
    readProjectByRootPath: (root) => projects.readByRootPath(root),
    readRepositoryProjects: () => ({ checkouts: member, projects: projects.readByRootPaths(member) }),
  }).checkCanonical(canonicalRoot);
  if (now.allowed && stampOf(now.project!, now.grant!) === stampOf(project, grant)) return undefined;
  return {
    projectStatus: readRow(db, project.id)?.status ?? "unregistered",
    reason: "The project's settings changed while this request ran. No work data was stored.",
  };
}

/** Lets an observation through while it is held; for use inside the write transaction. */
export function heldObservations(db: DatabaseSync, projectId: string): Holds {
  let current: { stamp: string | undefined } | undefined;
  return <T extends Stamped>(observation: T | undefined): Held<T> | undefined => {
    if (observation?.stamp === undefined) return undefined;
    current ??= { stamp: readRow(db, projectId)?.stamp };
    return observation.stamp === current.stamp ? (observation as Held<T>) : undefined;
  };
}

/**
 * Runs a write of a request that names a project by a folder: as it is when the folder is the registered one (no added
 * read), and for a member folder in one transaction that first asks `movedOn`, answering `refuse` with nothing written.
 */
export function writeFor<Written>(
  db: DatabaseSync,
  decision: MemberDecision | undefined,
  write: () => Written,
): Written | Refusal<{ projectRoot: string }> {
  if (!decision?.member) return write();
  return runImmediateTransaction(db, () => {
    const moved = movedOn(db, decision);
    return moved ? refusal(moved, { projectRoot: decision.canonicalRoot }) : write();
  });
}
