import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { maintainDatabase } from "../../packages/storage/src/database-maintenance.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { PROJECTIONS, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { SessionDeletionService } from "../../packages/storage/src/session-deletion-service.js";
import { buildProjections } from "../helpers/build-projections.js";

/*
 * Deleted content does not stay in the database file (#659). Every case first counts what it looks for and finds it, so
 * a zero afterwards is not an empty measure.
 */

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A word made at run time: letters only, so the index holds it as one term. */
const word = () => Array.from(randomBytes(36), (byte) => String.fromCharCode(97 + (byte % 26))).join("");

/** The index stores a term without the prefix it shares with the one before, so a word is looked for by its end. */
const endOf = (text: string) => text.slice(-20);

function occurrences(databasePath: string, text: string): number {
  return [databasePath, `${databasePath}-wal`]
    .filter((file) => existsSync(file))
    .reduce((sum, file) => sum + readFileSync(file).toString("latin1").split(text).length - 1, 0);
}

const inIndex = (db: DatabaseSync, text: string): number =>
  (
    db.prepare("SELECT count(*) AS n FROM search_fts_data WHERE instr(block, CAST(? AS BLOB)) > 0").get(text) as {
      n: number;
    }
  ).n;

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "wi-deleted-content-"));
  directories.push(directory);
  const databasePath = join(directory, "work-intelligence.sqlite");
  const backup = { directory: join(directory, "backups") };
  const store = new WorkIntelligenceStore(databasePath, { backup });
  stores.push(store);
  let serial = 0;
  const project = (name: string) => {
    const root = join(directory, name);
    mkdirSync(root);
    const added = store.addProject(name, root);
    store.updateProject(added.id, { status: "tracked" });
    return { id: added.id, root, name };
  };
  const finalize = (root: string, text: string, handoffCopies = 1) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s${(serial += 1)}`,
      title: `Title ${text}`,
      summary: `Summary ${text}`,
      handoffContent: `Handoff ${Array<string>(handoffCopies).fill(text).join(" ")}`,
      changedFiles: ["src/fixture.ts"],
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const close = () => {
    store.close();
    stores.splice(stores.indexOf(store), 1);
  };
  return { store, databasePath, backup, project, finalize, close };
}

/** A project's Session holding `marker` among others, indexed, and the Session voided as a deletion requires. */
function withMarkedSession(handoffCopies = 1) {
  const made = fixture();
  const marker = word();
  const kept = made.project("kept");
  for (let i = 0; i < 5; i += 1) made.finalize(kept.root, word());
  const doomed = made.project("doomed");
  const sessionId = made.finalize(doomed.root, marker, handoffCopies);
  buildProjections(made.store);
  return { ...made, marker, kept, doomed, sessionId };
}

describe("deleted content and the database file", () => {
  it.each([
    [
      "a Session is deleted",
      (made: ReturnType<typeof withMarkedSession>) => {
        made.store.setSessionVoid({ sessionId: made.sessionId, voided: true, reason: "Synthetic." });
        // As the sweep does between the two: the rows of a voided Session are gone before it is deleted.
        buildProjections(made.store);
        expect(made.store.deleteSession(made.sessionId)).toMatchObject({ outcome: "session_deleted" });
      },
    ],
    [
      "a project is deleted and another stays",
      (made: ReturnType<typeof withMarkedSession>) => {
        expect(made.store.deleteProject(made.doomed.id, made.doomed.name)).toMatchObject({
          outcome: "project_deleted",
        });
      },
    ],
  ])("holds nothing of it once %s", (_, remove) => {
    const made = withMarkedSession();
    const { store, databasePath, marker } = made;
    expect(inIndex(store.databaseHandle, endOf(marker))).toBeGreaterThan(0);
    expect(occurrences(databasePath, marker)).toBeGreaterThan(0);
    // Another connection that stays open, as the App and an Agent's MCP server do.
    const other = new DatabaseSync(databasePath, { readOnly: true });
    try {
      other.prepare("SELECT COUNT(*) FROM sessions").get();
      remove(made);
      expect(occurrences(databasePath, marker)).toBe(0);
      expect(occurrences(databasePath, endOf(marker))).toBe(0);
    } finally {
      other.close();
    }
    expect(inIndex(store.databaseHandle, endOf(marker))).toBe(0);
    // A write after the deletion, on the same connection.
    made.finalize(made.kept.root, word());
    made.close();
    expect(occurrences(databasePath, marker)).toBe(0);
    expect(occurrences(databasePath, endOf(marker))).toBe(0);
  });

  /** A word left in space that a connection freed without zeroing it: what only a rewrite of the file removes. */
  function freedWithoutZeroing(databasePath: string) {
    const marker = word();
    const earlier = new DatabaseSync(databasePath);
    earlier.exec("PRAGMA secure_delete = OFF; CREATE TABLE scratch (text TEXT)");
    const insert = earlier.prepare("INSERT INTO scratch (text) VALUES (?)");
    for (let i = 0; i < 200; i += 1) insert.run(`${marker} `.repeat(20));
    earlier.exec("DROP TABLE scratch; PRAGMA wal_checkpoint(TRUNCATE)");
    earlier.close();
    expect(occurrences(databasePath, marker)).toBeGreaterThan(0);
    return marker;
  }

  const voided = (made: ReturnType<typeof withMarkedSession>, sessionId = made.sessionId) => {
    made.store.setSessionVoid({ sessionId, voided: true, reason: "Synthetic." });
    buildProjections(made.store);
  };

  it.each([
    [
      "a Session",
      (made: ReturnType<typeof withMarkedSession>) => {
        voided(made);
        return { marker: made.marker, remove: () => made.store.deleteSession(made.sessionId) };
      },
    ],
    [
      "a project",
      (made: ReturnType<typeof withMarkedSession>) => ({
        marker: made.marker,
        remove: () => made.store.deleteProject(made.doomed.id, made.doomed.name),
      }),
    ],
    [
      "a Knowledge page",
      (made: ReturnType<typeof withMarkedSession>) => {
        const marker = word();
        const page = made.store.requestKnowledgePageUpdate({
          projectRoot: made.kept.root,
          slug: "frames",
          title: `Page ${marker}`,
          question: `Which ${marker}?`,
        });
        if (page.outcome !== "knowledge_page_update_requested") throw new Error(page.outcome);
        buildProjections(made.store);
        return { marker, remove: () => made.store.deleteKnowledgePage(page.page.id) };
      },
    ],
  ])("rewrites the file after deleting %s", (_, prepare) => {
    const made = withMarkedSession();
    const { marker, remove } = prepare(made);
    const earlier = freedWithoutZeroing(made.databasePath);
    expect(occurrences(made.databasePath, marker)).toBeGreaterThan(0);
    expect(remove()).toMatchObject({ fileRewritten: true });
    expect(occurrences(made.databasePath, earlier)).toBe(0);
    expect(occurrences(made.databasePath, marker)).toBe(0);
    expect(occurrences(made.databasePath, endOf(marker))).toBe(0);
  });

  it("does not wait for a reader, and finishes with the next deletion once it has gone", { timeout: 90_000 }, () => {
    const made = withMarkedSession();
    const second = made.finalize(made.kept.root, word());
    voided(made);
    voided(made, second);
    // Long, so that a wait for the reader cannot pass as a slow machine.
    made.store.databaseHandle.exec("PRAGMA busy_timeout = 30000");
    const reader = new DatabaseSync(made.databasePath, { readOnly: true });
    try {
      reader.exec("BEGIN");
      reader.prepare("SELECT COUNT(*) FROM sessions").get();
      const started = performance.now();
      expect(made.store.deleteSession(made.sessionId)).toMatchObject({
        outcome: "session_deleted",
        fileRewritten: false,
      });
      expect(performance.now() - started).toBeLessThan(10_000);
      expect(occurrences(made.databasePath, made.marker)).toBeGreaterThan(0);
    } finally {
      reader.close();
    }
    expect(made.store.deleteSession(second)).toMatchObject({ fileRewritten: true });
    expect(occurrences(made.databasePath, made.marker)).toBe(0);
  });

  it("answers that the file was not rewritten, with the Session deleted, when the rewrite fails", () => {
    const made = withMarkedSession();
    voided(made);
    const page = made.store.requestKnowledgePageUpdate({
      projectRoot: made.kept.root,
      slug: "rewrite",
      title: "Rewrite",
      question: "Which rewrite?",
    });
    if (page.outcome !== "knowledge_page_update_requested") throw new Error(page.outcome);
    const wal = `${made.databasePath}-wal`;
    /** At each VACUUM: the size of the WAL, and how long the connection waits for a writer. */
    const found: unknown[] = [];
    const exec = DatabaseSync.prototype.exec;
    const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (sql === "VACUUM") {
        found.push([statSync(wal).size, this.prepare("PRAGMA busy_timeout").get()?.["timeout"]]);
        // What a VACUUM that fails part-way leaves in the WAL.
        exec.call(this, "UPDATE projects SET name = name");
        throw new Error("database or disk is full");
      }
      return exec.call(this, sql);
    });
    try {
      expect(made.store.deleteKnowledgePage(page.page.id)).toMatchObject({ fileRewritten: false });
      expect(statSync(wal).size).toBe(0);
      expect(made.store.deleteSession(made.sessionId)).toMatchObject({
        outcome: "session_deleted",
        fileRewritten: false,
      });
    } finally {
      spy.mockRestore();
    }
    // Nothing waits in the WAL for room in the main file, so a VACUUM that fills the disk can be undone.
    expect(found).toEqual([
      [0, 5000],
      [0, 5000],
    ]);
    expect(made.store.databaseHandle.prepare("SELECT id FROM sessions WHERE id = ?").get(made.sessionId)).toBe(
      undefined,
    );
  });

  it("answers that the file was not rewritten when the WAL cannot be emptied", () => {
    const made = withMarkedSession();
    voided(made);
    const prepare = DatabaseSync.prototype.prepare;
    const spy = vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql) {
      if (sql === "PRAGMA wal_checkpoint(TRUNCATE)") throw new Error("database or disk is full");
      return prepare.call(this, sql);
    });
    try {
      expect(made.store.deleteSession(made.sessionId)).toMatchObject({
        outcome: "session_deleted",
        fileRewritten: false,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("rewrites the file after a graph read that stopped at its page limit", () => {
    const made = withMarkedSession();
    voided(made);
    // The kept project has five live Sessions, so a page of one leaves the walk's statement part-way.
    const graph = made.store.getGraph({ projectId: made.kept.id, limit: 1 });
    expect(graph).toMatchObject({ outcome: "graph", pageInfo: { hasNext: true } });
    expect(made.store.deleteSession(made.sessionId)).toMatchObject({ fileRewritten: true });
  });

  it("deletes nothing when the search index cannot be merged", () => {
    const made = withMarkedSession();
    voided(made);
    const failing = PROJECTIONS.map((projection) =>
      projection.name === "search"
        ? {
            ...projection,
            afterDeletions: () => {
              throw new Error("merge failed");
            },
          }
        : projection,
    );
    const service = new SessionDeletionService(
      made.store.databaseHandle,
      made.databasePath,
      made.backup,
      { cleanup: () => undefined, review: () => undefined },
      failing,
    );
    expect(() => service.deleteSession(made.sessionId)).toThrow("session_delete_failed");
    expect(made.store.databaseHandle.prepare("SELECT id FROM sessions WHERE id = ?").get(made.sessionId)).toBeDefined();
  });

  /** A stored secret: in a row, and in space freed without zeroing. */
  function withStoredSecret() {
    const made = fixture();
    const secret = `ghp_${word()}`;
    const sessionId = made.finalize(made.project("secret").root, word());
    buildProjections(made.store);
    made.close();
    const earlier = new DatabaseSync(made.databasePath);
    earlier.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(`Note ${secret}`, sessionId);
    earlier.exec("CREATE TABLE scratch (text TEXT)");
    const insert = earlier.prepare("INSERT INTO scratch (text) VALUES (?)");
    for (let i = 0; i < 200; i += 1) insert.run(`${secret} `.repeat(20));
    earlier.exec("DROP TABLE scratch");
    earlier.close();
    expect(occurrences(made.databasePath, secret)).toBeGreaterThan(1);
    expect(occurrences(made.databasePath, endOf(secret))).toBeGreaterThan(1);
    return { ...made, secret };
  }

  it("holds nothing of a secret once it is redacted", () => {
    const { databasePath, backup, secret } = withStoredSecret();
    // A preview writes nothing.
    const before = readFileSync(databasePath);
    expect(redactDatabase({ databasePath })).not.toHaveProperty("fileRewritten");
    expect(readFileSync(databasePath).equals(before)).toBe(true);
    // The size of `-wal` when the connection that rewrote the file is closed; closing removes the file.
    let rewriting: DatabaseSync | undefined;
    let walAtClose: number | undefined;
    const exec = DatabaseSync.prototype.exec;
    const close = DatabaseSync.prototype.close;
    const spies = [
      vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
        if (sql === "VACUUM") rewriting = this;
        return exec.call(this, sql);
      }),
      vi.spyOn(DatabaseSync.prototype, "close").mockImplementation(function (this: DatabaseSync) {
        if (this === rewriting) walAtClose = statSync(`${databasePath}-wal`).size;
        return close.call(this);
      }),
    ];
    let result;
    try {
      result = redactDatabase({ databasePath, apply: true, backup });
    } finally {
      spies.forEach((spy) => spy.mockRestore());
    }
    expect(result).toMatchObject({ redactions: { total: 1 }, fileRewritten: true });
    expect(walAtClose).toBe(0);
    expect(occurrences(databasePath, secret)).toBe(0);
    expect(occurrences(databasePath, endOf(secret))).toBe(0);
  });

  it("answers that the file was not rewritten, with the rows masked, when the rewrite fails", () => {
    const { databasePath, backup, secret } = withStoredSecret();
    const exec = DatabaseSync.prototype.exec;
    const spy = vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql) {
      if (sql === "VACUUM") throw new Error("database or disk is full");
      return exec.call(this, sql);
    });
    try {
      expect(redactDatabase({ databasePath, apply: true, backup })).toMatchObject({
        mode: "applied",
        redactions: { total: 1 },
        fileRewritten: false,
      });
    } finally {
      spy.mockRestore();
    }
    const after = new DatabaseSync(databasePath, { readOnly: true });
    try {
      expect(after.prepare("SELECT summary FROM sessions").get()?.["summary"]).not.toContain(secret);
    } finally {
      after.close();
    }
    // What the failure left is what the next run, with nothing to mask, is for.
    expect(occurrences(databasePath, secret)).toBeGreaterThan(0);
    expect(redactDatabase({ databasePath, apply: true, backup })).toMatchObject({
      redactions: { total: 0 },
      fileRewritten: true,
    });
    expect(occurrences(databasePath, secret)).toBe(0);
  });

  it("holds nothing of what an earlier connection removed once the database is maintained", () => {
    // Large enough that the index built again does not fill every page the old one leaves free.
    const made = withMarkedSession(1_000);
    const { databasePath, backup, marker, sessionId } = made;
    made.close();
    // A connection that frees without zeroing.
    const earlier = new DatabaseSync(databasePath);
    earlier.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    earlier.close();
    expect(occurrences(databasePath, endOf(marker))).toBeGreaterThan(0);
    maintainDatabase({ databasePath, backup });
    expect(occurrences(databasePath, marker)).toBe(0);
    expect(occurrences(databasePath, endOf(marker))).toBe(0);
  });
});
