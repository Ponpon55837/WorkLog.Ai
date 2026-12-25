import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { maintainDatabase } from "../../packages/storage/src/database-maintenance.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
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

  it("holds nothing of what an earlier connection removed once the database is maintained", () => {
    // Large enough that the index built again does not fill every page the old one leaves free.
    const made = withMarkedSession(1_000);
    const { databasePath, backup, marker, sessionId } = made;
    made.close();
    // A connection that frees without zeroing, as earlier versions did.
    const earlier = new DatabaseSync(databasePath);
    earlier.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    earlier.close();
    expect(occurrences(databasePath, endOf(marker))).toBeGreaterThan(0);
    maintainDatabase({ databasePath, backup });
    expect(occurrences(databasePath, marker)).toBe(0);
    expect(occurrences(databasePath, endOf(marker))).toBe(0);
  });
});
