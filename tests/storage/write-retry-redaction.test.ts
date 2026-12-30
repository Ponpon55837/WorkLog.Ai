/*
 * The database cleanup of sensitive values opens its own connection, so it is swept here rather than as a row of
 * `write-retry-flows.ts`: the connection it opens is watched. The same contract holds.
 */
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { redactDatabase, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";
import { fingerprintConnection } from "../helpers/database-fingerprint.js";
import { sweepSteps, TemplateDatabase } from "../helpers/retry-facts.js";
import { FAULTS, watchWrites, type Fault, type WatchedWrites } from "../helpers/write-faults.js";
import { session } from "../helpers/write-retry-flows.js";

const plan = vi.hoisted(() => ({ watch: undefined as ((db: import("node:sqlite").DatabaseSync) => void) | undefined }));

vi.mock("../../packages/storage/src/database-connection.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../packages/storage/src/database-connection.js")>();
  return {
    ...original,
    openDatabaseConnection: (...args: Parameters<typeof original.openDatabaseConnection>) => {
      const db = original.openDatabaseConnection(...args);
      plan.watch?.(db);
      return db;
    },
  };
});

const SECRET = `ghp_${"Fiction0".repeat(5)}`;

class RedactionBase extends TemplateDatabase {
  public constructor() {
    super("work-intelligence-write-retry-redaction-");
    const store = new WorkIntelligenceStore(this.template);
    try {
      const { id: projectId } = store.addProject("Fictional orchard", this.directory);
      store.updateProject(projectId, { status: "tracked" });
      session({ store, root: this.directory, projectId, directory: this.directory }, "source");
      // Stored as an older version would have: no write masks it now.
      store.databaseHandle.prepare("UPDATE sessions SET summary = ?").run(`Token ${SECRET} in the shed.`);
    } finally {
      store.close();
    }
  }
}

let base: RedactionBase;

beforeAll(() => {
  base = new RedactionBase();
});
afterAll(() => base.remove());
afterEach(() => {
  plan.watch = undefined;
});

const clean = (path: string) =>
  redactDatabase({ databasePath: path, apply: true, backup: { directory: `${path}.backups` } });

function readAt<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path);
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/** The facts in `path`: what is derived from them is dropped by the cleanup and built again. */
const factsAt = (path: string) =>
  readAt(path, (db) => fingerprintConnection(db, { excludeTables: DERIVED_TABLES }));

/** The revisions of `path`; `database_id` is left out, each file having its template's. */
const revisionsAt = (path: string) =>
  readAt(
    path,
    (db) =>
      db.prepare("SELECT data_revision, audit_revision, rewrite_owed_revision FROM change_revisions").get() as {
        data_revision: number;
        audit_revision: number;
        rewrite_owed_revision: number | null;
      },
  );

/** One cleanup of a fresh copy, its `step`-th write failing when `step` is given. */
function cleanCopy(step = Infinity, fault: Fault = "statement") {
  const path = base.copy();
  const before = factsAt(path);
  let watched: WatchedWrites | undefined;
  // The first connection the cleanup opens is its own; the backup it takes opens others.
  plan.watch = (db) => {
    plan.watch = undefined;
    watched = watchWrites(db, step, fault);
  };
  let result: ReturnType<typeof clean> | undefined;
  try {
    result = clean(path);
  } catch {
    // Refused: the caller reads what is left.
  }
  plan.watch = undefined;
  return { path, before, result, watched: watched! };
}

describe("the database cleanup, cut off and sent again", () => {
  it.each(FAULTS)("leaves nothing or everything when any write step fails (%s)", { timeout: 60_000 }, async (fault) => {
    const once = cleanCopy();
    const cleaned = factsAt(once.path);
    const revisions = revisionsAt(once.path);
    expect(revisions.rewrite_owed_revision).toBeNull();
    expect(cleaned.sessions).not.toEqual(once.before.sessions);
    const failed = await sweepSteps(async (step) => {
      const attempt = cleanCopy(step, fault);
      if (!attempt.watched.fired) return false;
      const at = `${fault} at step ${step} of ${attempt.watched.steps.join(" | ")}`;
      if (!attempt.result) {
        expect(factsAt(attempt.path), at).toEqual(attempt.before);
      } else {
        // A step that fails after the commit is in the clearing of the rewrite's debt, so the debt stays.
        const { change_revisions: _left, ...left } = factsAt(attempt.path);
        const { change_revisions: _wanted, ...wanted } = cleaned;
        expect(left, at).toEqual(wanted);
        expect(revisionsAt(attempt.path), at).toEqual({
          ...revisions,
          rewrite_owed_revision: revisions.data_revision,
        });
      }
      expect(clean(attempt.path).fileRewritten, at).toBe(true);
      expect(factsAt(attempt.path), at).toEqual(cleaned);
      return true;
    });
    expect(once.watched.uncounted()).toBe(0);
    expect(failed).toBe(once.watched.steps.length);
  });

  it("changes nothing when it is sent again", () => {
    const { path } = cleanCopy();
    const cleaned = factsAt(path);
    expect(clean(path)).toMatchObject({ redactions: { total: 0 } });
    expect(factsAt(path)).toEqual(cleaned);
  });
});
