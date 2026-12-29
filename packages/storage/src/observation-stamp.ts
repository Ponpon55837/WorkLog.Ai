import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { AllowedDecision, PolicyDecision, ProjectGrant, ProjectRecord } from "@work-intelligence/core";
import { ProjectPolicyGate } from "@work-intelligence/project-policy";
import { refusal, type Refusal } from "./policy-helper.js";
import { ProjectRepository } from "./project-repository.js";
import { databaseUnavailableReason } from "./sqlite-errors.js";
import { runImmediateTransaction, runReadTransaction } from "./sqlite-transaction.js";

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
 * so the stamp is a digest and no path leaves the store in it. The row is read once for a write (`atWrite`), together
 * with the question whether the write may happen at all.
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

type StampRow = {
  root_path: string;
  status: ProjectRecord["status"];
  git_checkout_root: string | null;
  follow_worktrees: number;
};

/** The project's status, folder and stamp as its row says now. */
function readRow(
  db: DatabaseSync,
  projectId: string,
): { status: ProjectRecord["status"]; rootPath: string; stamp: string } | undefined {
  const row = db
    .prepare("SELECT root_path, status, git_checkout_root, follow_worktrees FROM projects WHERE id = ?")
    .get(projectId) as StampRow | undefined;
  return (
    row && {
      status: row.status,
      rootPath: row.root_path,
      stamp: stampOf(
        { id: projectId, rootPath: row.root_path, status: row.status },
        { checkoutRoot: row.git_checkout_root, followWorktrees: row.follow_worktrees === 1 },
      ),
    }
  );
}

/*
 *   Commit(s → p) ⟹ ω is written as p is registered ∨ ( Decide(ω, F_txn) = Allowed(p) ∧ stamp_gate(p) = stamp_txn(p) )
 *
 * Which project a member folder, or one registered by another name of it, records in is read from what can change (the
 * repository's checkouts, what is registered at them and the follow grants), and registering the folder itself or a
 * second follower changes the answer without touching p's row. So a write for such a folder takes the gate's own
 * decision again inside its transaction, over the database as it is then and the names the first decision found: no Git
 * and no file is read, and the cost is one read by the folder and one indexed batch of those names (at most 256
 * checkouts, and the other names projects are registered under). A folder written as it is registered is what the
 * request says, so only its row is read (`atWrite`).
 */

/** The refusal to answer with when the membership a decision rests on no longer holds; for use inside the transaction. */
function movedOn(
  db: DatabaseSync,
  { project, grant, canonicalRoot, member = [], registeredAs }: AllowedDecision,
): Moved | undefined {
  const projects = new ProjectRepository(db);
  const now = new ProjectPolicyGate({
    readProjectByRootPath: (root) => projects.readByRootPath(root),
    readRepositoryProjects: () => ({
      same: registeredAs === undefined ? [] : projects.readByRootPaths([registeredAs]),
      checkouts: member,
      projects: projects.readByRootPaths(member),
    }),
  }).checkCanonical(canonicalRoot);
  if (now.allowed && stampOf(now.project, now.grant) === stampOf(project, grant)) return undefined;
  return changedSince(readRow(db, project.id)?.status);
}

type Moved = Pick<PolicyDecision, "projectStatus" | "reason" | "cause">;

/** What a write answers when the decision it rests on no longer holds. */
function changedSince(status: ProjectRecord["status"] | undefined): Moved {
  return {
    cause: "project_changed",
    projectStatus: status ?? "unregistered",
    reason: "The project's settings changed while this request ran. No work data was stored.",
  };
}

/** Lets an observation through while it was read under the stamp `current` gives; the stamp is asked once. */
function holdingUnder(current: () => string | undefined): Holds {
  let read: { stamp: string | undefined } | undefined;
  return <T extends Stamped>(observation: T | undefined): Held<T> | undefined => {
    if (observation?.stamp === undefined) return undefined;
    read ??= { stamp: current() };
    return observation.stamp === read.stamp ? (observation as Held<T>) : undefined;
  };
}

/*
 *   Commit(s → p) ⟹ Decide(ω, F_txn) = Allowed(p)
 *   registered folder, or by a Session id:  ⟺ row_txn(p) exists ∧ status = tracked ∧ root_path = root_gate(p)
 *   member folder, another name of ω:       the gate's own decision taken again (`movedOn`)
 *
 * For a write whose gate ran before its transaction, a time in which the user can pause, ignore, move or delete the
 * project. It is the first thing the transaction asks, before any answer from the store, so a repeated call
 * is not answered from a project the gate would now refuse. A grant that ends alone does not refuse a registered
 * folder: `holds` then drops what Git showed and the request's own values are written. Cost: a registered folder reads
 * the project's row once, which `holds` shares; a member folder reads what `movedOn` reads.
 */
function atWrite(db: DatabaseSync, decision: AllowedDecision): { readonly moved: Moved } | { readonly holds: Holds } {
  const { member, registeredAs, project } = decision;
  if (member || registeredAs !== undefined) {
    const moved = movedOn(db, decision);
    return moved ? { moved } : { holds: holdingUnder(() => readRow(db, project.id)?.stamp) };
  }
  const row = readRow(db, project.id);
  if (row?.status === "tracked" && row.rootPath === project.rootPath) return { holds: holdingUnder(() => row.stamp) };
  return { moved: changedSince(row?.status) };
}

/** Names the one project a write is for, as the gate allowed it, and what a refusal says was asked for. */
export interface OneProject<Identity extends object> {
  readonly decision: AllowedDecision;
  readonly identity: Identity;
}

/**
 * The scope of a request that names no project (a report or a backfill of all of them): no single row can refuse it, so
 * its write tests each Session's project itself, under the lock.
 */
export const EVERY_PROJECT = { projects: "every" } as const;

export type WriteScope<Identity extends object> = OneProject<Identity> | typeof EVERY_PROJECT;

/** A write for the folder the request named. */
export function forFolder(decision: AllowedDecision): OneProject<{ projectRoot: string }> {
  return { decision, identity: { projectRoot: decision.canonicalRoot } };
}

/** A write for the project the request, or the record it names, belongs to. */
export function forProject(decision: AllowedDecision): OneProject<{ projectId: string }> {
  return { decision, identity: { projectId: decision.project.id } };
}

/**
 * What a call sent before was answered, read from its key; undefined when no such call is stored, or when answering it
 * takes a write. It writes nothing.
 */
export type Replay<Found, Written> = (found: Found) => Written | undefined;

/** For a write whose repeated call, if it has one, is answered by the write itself: only under the lock. */
export const UNDER_LOCK: Replay<unknown, never> = () => undefined;

/** What a write may go on with, or the answer that turns it away; read inside the write's own transaction. */
export type Admission<Found, Refused> = { readonly found: Found } | { readonly refused: Refused };

/** The gate's decision as an admission. */
export function admission<const Identity extends object>(
  decision: PolicyDecision,
  identity: Identity,
): Admission<AllowedDecision, Refusal<Identity>> {
  return decision.allowed ? { found: decision } : { refused: refusal(decision, identity) };
}

/** Whether the scope's project still takes the request, for use inside the transaction. */
function admitted<Identity extends object>(
  db: DatabaseSync,
  scope: WriteScope<Identity>,
): Admission<Holds, Refusal<Identity>> {
  if (!("decision" in scope)) return { found: holdingUnder(() => undefined) };
  const gate = atWrite(db, scope.decision);
  return "moved" in gate ? { refused: refusal(gate.moved, scope.identity) } : { found: gate.holds };
}

/** The scope's project asked, then what the write and its replay both begin by reading. */
export function admitting<Read, Identity extends object>(
  db: DatabaseSync,
  scope: WriteScope<Identity>,
  read: () => Read,
): Admission<{ readonly holds: Holds; readonly read: Read }, Refusal<Identity>> {
  const gate = admitted(db, scope);
  return "refused" in gate ? gate : { found: { holds: gate.found, read: read() } };
}

/** `writeFor` for an answer that writes nothing: the same project check, in one read transaction and without the lock. */
export function readFor<Answer, Identity extends object>(
  db: DatabaseSync,
  scope: WriteScope<Identity>,
  read: () => Answer,
): Answer | Refusal<Identity> {
  return runReadTransaction(db, () => {
    const gate = admitted(db, scope);
    return "refused" in gate ? gate.refused : read();
  });
}

/*
 *   write = one transaction { Allowed_txn(p) ; replay ?? UPDATE ... WHERE state ; the rows the answer shows }
 *   the lock not taken (busy, read-only) = one read transaction { Allowed_txn(p) ∧ replay }, else that error
 *   committed ⟹ the answer is made       refused ⟹ nothing is written
 *
 * The one way a write that a project can refuse runs. `replay` comes before every statement that writes: on a full disk
 * the lock is taken and the first of those fails. A stale request is recovered before it without waiting, or inside
 * `write`, so a call waits for the lock once; a projection is caught up before this call, never inside `write`; what can
 * only be read after the commit is a `supplement`. `admit` is where a write asks the gate itself, or refuses for more
 * than the project (a void Session, a batch of several projects); a write whose project was decided before its
 * transaction goes through `writeFor`.
 */
export function writeAdmitted<Found, Refused, Written>(
  db: DatabaseSync,
  admit: () => Admission<Found, Refused>,
  replay: Replay<Found, Written>,
  write: (found: Found) => Written,
): Written | Refused {
  let locked = false;
  try {
    return runImmediateTransaction(db, () => {
      locked = true;
      const gate = admit();
      return "refused" in gate ? gate.refused : (replay(gate.found) ?? write(gate.found));
    });
  } catch (error) {
    if (locked || replay === UNDER_LOCK || db.isTransaction || !databaseUnavailableReason(error)) throw error;
    const answer = runReadTransaction(db, () => {
      const gate = admit();
      return "found" in gate ? replay(gate.found) : undefined;
    });
    if (answer === undefined) throw error;
    return answer;
  }
}

/**
 * `writeAdmitted` for a write whose project was decided before its transaction. Only an allowed decision, or the
 * explicit `EVERY_PROJECT`, is a scope, so a caller that has not decided does not compile.
 */
export function writeFor<Written, Identity extends object>(
  db: DatabaseSync,
  scope: WriteScope<Identity>,
  replay: Replay<Holds, Written>,
  write: (holds: Holds) => Written,
): Written | Refusal<Identity> {
  return writeAdmitted(db, () => admitted(db, scope), replay, write);
}
