// #706 A4: a correction writes only what it was sent, computed from the row the write transaction reads.
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { UpdateSessionMetadataInput } from "../../packages/core/src/index.js";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const gitEnvironment = () =>
  Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));

function git(cwd: string, ...args: string[]): string {
  return execFileSync(
    "git",
    ["-C", cwd, "-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args],
    { encoding: "utf8", env: gitEnvironment(), stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}

function setup({ path }: { path?: string } = {}) {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-reread-")));
  directories.push(directory);
  const root = join(directory, "orchard");
  execFileSync("git", ["init", "-q", "-b", "main", root], { env: gitEnvironment() });
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.txt"), "a\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "first");
  const store = new WorkIntelligenceStore(path ? join(directory, path) : ":memory:");
  stores.push(store);
  const projectId = store.addProject("orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  const db = (store as unknown as { db: DatabaseSync }).db;
  const finalize = (key: string, extra: Record<string, unknown> = {}) => {
    const done = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: key,
      summary: `${key} summary.`,
      changedFiles: ["wrong.ts"],
      verification: { status: "passed" },
      ...extra,
    });
    if (done.outcome !== "finalized") throw new Error("expected finalized");
    return done.session.id;
  };
  const update = (input: UpdateSessionMetadataInput) => store.updateSessionMetadata(input);
  const row = (sessionId: string) =>
    db
      .prepare("SELECT changed_files_json, commit_sha, git_branch, checkout FROM sessions WHERE id = ?")
      .get(sessionId) as {
      changed_files_json: string;
      commit_sha: string | null;
      git_branch: string | null;
      checkout: string | null;
    };
  const files = (sessionId: string) => (JSON.parse(row(sessionId).changed_files_json) as string[]).sort();
  return { directory, root, store, db, projectId, finalize, update, row, files };
}

/**
 * `other` runs once between the read this call makes of the record and its write transaction: `checkProjectById` is
 * the last thing before it.
 */
function between(store: WorkIntelligenceStore, other: () => void): { ran: () => boolean } {
  const seam = store as unknown as { checkProjectById(projectId: string): unknown };
  const original = seam.checkProjectById.bind(store);
  let ran = false;
  seam.checkProjectById = (projectId: string) => {
    const decision = original(projectId);
    if (!ran) {
      ran = true;
      other();
    }
    return decision;
  };
  return { ran: () => ran };
}

const updated = { outcome: "updated" };

describe("a correction rereads the record inside its write", () => {
  it("leaves the changed files another writer stored when it sends none", () => {
    const { store, finalize, update, files } = setup();
    const id = finalize("files");
    const race = between(store, () => expect(update({ sessionId: id, changedFiles: ["a.ts"] })).toMatchObject(updated));
    expect(update({ sessionId: id, verification: { status: "failed" } })).toMatchObject(updated);
    expect(race.ran()).toBe(true);
    expect(files(id)).toEqual(["a.ts"]);
  });

  it("merges with the changed files another writer stored", () => {
    const { store, finalize, update, files } = setup();
    const id = finalize("merge");
    between(store, () =>
      expect(update({ sessionId: id, changedFiles: ["theirs.ts"], changedFilesMode: "merge" })).toMatchObject(updated),
    );
    expect(update({ sessionId: id, changedFiles: ["mine.ts"], changedFilesMode: "merge" })).toMatchObject(updated);
    expect(files(id)).toEqual(["mine.ts", "theirs.ts", "wrong.ts"]);
  });

  it("answers not_found and writes nothing for a record deleted meanwhile", () => {
    // Deleting a Session takes a backup first, which a database in memory has none of.
    const { store, db, finalize, update } = setup({ path: "work.sqlite" });
    const id = finalize("deleted");
    const events = () => Number((db.prepare("SELECT COUNT(*) AS n FROM work_events").get() as { n: number }).n);
    let before = 0;
    between(store, () => {
      store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional duplicate." });
      expect(store.deleteSession(id)).toMatchObject({ outcome: "session_deleted" });
      before = events();
    });
    expect(update({ sessionId: id, changedFiles: ["a.ts"], startedAt: "2030-01-01T00:00:00.000Z" })).toEqual({
      outcome: "not_found",
      sessionId: id,
    });
    expect(events()).toBe(before);
  });

  it("does not take the prefix of a commit that was replaced meanwhile for the held one", () => {
    const { store, finalize, update, row } = setup();
    const id = finalize("replaced");
    expect(update({ sessionId: id, git: { commitSha: "a".repeat(40) } })).toMatchObject(updated);
    between(store, () => expect(update({ sessionId: id, git: { commitSha: "b".repeat(40) } })).toMatchObject(updated));
    expect(update({ sessionId: id, git: { commitSha: "a".repeat(8) } })).toMatchObject({
      outcome: "rejected",
      code: "commit_unresolvable",
    });
    expect(row(id).commit_sha).toBe("b".repeat(40));
  });

  it("completes a record that was started meanwhile without a HEAD it never read", () => {
    const { store, finalize, update, row } = setup();
    const id = finalize("reopened", { verification: { status: "passed" } });
    between(store, () =>
      expect(update({ sessionId: id, verification: { status: "in_progress" } })).toMatchObject(updated),
    );
    expect(update({ sessionId: id, verification: { status: "passed" }, completedAtNow: true })).toMatchObject({
      outcome: "updated",
      gitOmitted: "unreadable",
    });
    expect(row(id)).toMatchObject({ commit_sha: null, checkout: null });
  });

  it("does not use the HEAD of a record another writer completed meanwhile", () => {
    const { store, finalize, update, row } = setup();
    const id = finalize("completed", { verification: { status: "in_progress" }, git: { branch: "theirs" } });
    between(store, () =>
      expect(update({ sessionId: id, verification: { status: "failed" }, git: { branch: "kept" } })).toMatchObject(
        updated,
      ),
    );
    const before = () => ({ ...row(id), changed_files_json: undefined });
    expect(update({ sessionId: id, verification: { status: "passed" }, completedAtNow: true })).toMatchObject(updated);
    expect(before()).toMatchObject({ git_branch: "kept", checkout: null });
  });

  /** A record whose checkout label says it was made in the linked worktree `wt`, with a commit only that one has. */
  function inWorktree() {
    const world = setup();
    const { directory, root, db } = world;
    const wt = join(directory, "wt");
    git(root, "worktree", "add", "-q", "-b", "wt", wt);
    writeFileSync(join(wt, "b.txt"), "b\n");
    git(wt, "add", ".");
    git(wt, "commit", "-q", "-m", "second");
    const relabel = (id: string, checkout: string | null) =>
      db.prepare("UPDATE sessions SET checkout = ? WHERE id = ?").run(checkout, id);
    return { ...world, wt, relabel };
  }

  it("drops a commit prefix resolved in the folder the record no longer names", () => {
    const { root, store, finalize, update, row, relabel } = inWorktree();
    const id = finalize("moved-prefix");
    const prefix = git(root, "rev-parse", "HEAD").slice(0, 8);
    between(store, () => relabel(id, "linked:wt"));
    expect(update({ sessionId: id, git: { commitSha: prefix } })).toMatchObject({
      outcome: "rejected",
      code: "commit_unresolvable",
    });
    expect(row(id).commit_sha).not.toBe(git(root, "rev-parse", "HEAD"));
  });

  it("keeps a complete commit id, which no folder was asked about", () => {
    const { root, store, finalize, update, row, relabel } = inWorktree();
    const id = finalize("moved-full");
    const head = git(root, "rev-parse", "HEAD");
    between(store, () => relabel(id, "linked:wt"));
    expect(update({ sessionId: id, git: { commitSha: head } })).toMatchObject(updated);
    expect(row(id).commit_sha).toBe(head);
  });

  it("drops the HEAD read in the folder the record no longer names", () => {
    const { wt, store, finalize, update, row, relabel } = inWorktree();
    const id = finalize("moved-head", { changedFiles: [], verification: { status: "in_progress" } });
    relabel(id, "linked:wt");
    between(store, () => relabel(id, null));
    expect(update({ sessionId: id, verification: { status: "passed" }, completedAtNow: true })).toMatchObject(updated);
    expect(row(id).commit_sha).not.toBe(git(wt, "rev-parse", "HEAD"));
    expect(row(id).checkout).toBeNull();
  });

  it("keeps the complete commit id sent with a completion whose folder moved", () => {
    const { root, store, finalize, update, row, relabel } = inWorktree();
    const id = finalize("moved-both", { changedFiles: [], verification: { status: "in_progress" } });
    const head = git(root, "rev-parse", "HEAD");
    relabel(id, "linked:wt");
    between(store, () => relabel(id, null));
    expect(
      update({ sessionId: id, verification: { status: "passed" }, completedAtNow: true, git: { commitSha: head } }),
    ).toMatchObject(updated);
    expect(row(id)).toMatchObject({ commit_sha: head, checkout: null });
  });
});

describe("deciding a knowledge candidate", () => {
  it.each(["accept", "reject"] as const)(
    "holds the write lock from the status read to the last write (%s)",
    (decision) => {
      const { directory, store, db, projectId, finalize } = setup({ path: "work.sqlite" });
      const sessionId = finalize("candidate");
      const request = store.requestKnowledgeCandidates(join(directory, "orchard"));
      if (!("request" in request)) throw new Error("expected a request");
      const submitted = store.submitKnowledgeCandidates({
        requestId: request.request.id,
        candidates: [
          { kind: "gotcha", title: "Ladder", body: "One picker.", rationale: "Met twice.", sourceSessionId: sessionId },
        ],
      });
      expect(submitted).toMatchObject({ outcome: "knowledge_candidates_submitted" });
      const candidate = db.prepare("SELECT id FROM knowledge_candidates").get() as { id: string };
      const other = new DatabaseSync(join(directory, "work.sqlite"), { timeout: 0 });
      let blocked: string | undefined;
      const race = between(store, () => {
        try {
          other.exec("BEGIN IMMEDIATE");
          other.exec("ROLLBACK");
        } catch (error) {
          blocked = (error as Error).message;
        }
      });
      expect(store.decideKnowledgeCandidate({ candidateId: candidate.id, decision })).toMatchObject({
        outcome: "knowledge_candidate_decided",
      });
      other.close();
      expect(race.ran()).toBe(true);
      expect(blocked).toMatch(/locked|busy/i);
      expect(db.prepare("SELECT COUNT(*) AS n FROM knowledge WHERE project_id = ?").get(projectId)).toEqual({
        n: decision === "accept" ? 1 : 0,
      });
    },
  );
});
