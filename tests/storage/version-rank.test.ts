import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataRow } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import {
  advancedAtSql,
  VERSION_TIME_FIELDS,
  versionColumns,
  versionRank,
} from "../../packages/storage/src/version-rank.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { RANKED_TABLES } from "../helpers/version-rank.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const NOW = "2030-01-01T00:00:00.000Z";
const LATER = "2031-01-01T00:00:00.000Z";
const LAST = "9999-12-31T23:59:59.999Z";

interface Machine {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  root: string;
  projectId: string;
}

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function tick(): string {
  vi.setSystemTime(Date.now() + 60_000);
  return new Date().toISOString();
}

/** A machine with one tracked project; a second machine takes the project from the first one's export. */
function machine(name: string, projectId?: string): Machine {
  const parent = makeTemporaryDirectory("wi-version-rank-");
  tempDirs.push(parent);
  const root = join(parent, name);
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  if (projectId) return { store, db, root, projectId };
  const project = store.addProject("Rank fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, db, root, projectId: project.id };
}

function exportOf(m: Machine) {
  return m.store.exportProjectData({ projectIds: [m.projectId] });
}

function importInto(to: Machine, from: Machine, path: ImportPath, bundle = exportOf(from)) {
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const result = importThrough(path, to.store, bundle, { remap, strategy: "newer-wins" });
  to.store.updateProject(to.projectId, { status: "tracked" });
  return result;
}

function finalize(m: Machine, key: string, extra: { completedAt?: string; nextSteps?: string[] } = {}) {
  const result = m.store.finalizeSession({
    projectRoot: m.root,
    idempotencyKey: key,
    title: `Session ${key}`,
    summary: `Fictional summary of ${key}.`,
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: extra.nextSteps ?? [] },
    changedFiles: [],
    verification: { status: "passed" },
    ...(extra.completedAt ? { completedAt: extra.completedAt } : {}),
  });
  if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session, got ${result.outcome}.`);
  return result.session.id;
}

function advance(table: (typeof RANKED_TABLES)[number], values: (string | null)[]): string {
  const db = new DatabaseSync(":memory:");
  const fields = VERSION_TIME_FIELDS[table]!;
  // A Session's content time is read from `updated_at` while it is NULL.
  const others = table === "sessions" ? ", updated_at TEXT" : "";
  db.exec(`CREATE TABLE ${table} (${fields.join(" TEXT, ")} TEXT${others})`);
  db.prepare(`INSERT INTO ${table} (${fields.join(", ")}) VALUES (${fields.map(() => "?").join(", ")})`).run(...values);
  const row = db
    .prepare(`UPDATE ${table} SET ${fields[0]} = ${advancedAtSql(table)} RETURNING ${fields[0]} AS value`)
    .get(NOW) as { value: string };
  db.close();
  return row.value;
}

describe("the advanced version time", () => {
  it("covers the 17 tables that have a version time", () => {
    expect(RANKED_TABLES).toHaveLength(17);
  });

  it.each(RANKED_TABLES)("of %s is now, or one millisecond after the rank the row had", (table) => {
    const fields = VERSION_TIME_FIELDS[table]!;
    expect(
      advance(
        table,
        fields.map(() => null),
      ),
    ).toBe(NOW);
    fields.forEach((_, index) => {
      const values = fields.map((__, other) => (other === index ? LATER : null));
      const next = advance(table, values);
      expect(next).toBe("2031-01-01T00:00:00.001Z");
      const after: ProjectDataRow = Object.fromEntries(fields.map((field, other) => [field, values[other]!]));
      after[fields[0]!] = next;
      const before: ProjectDataRow = Object.fromEntries(fields.map((field, other) => [field, values[other]!]));
      expect(versionRank(table, after)!).toBeGreaterThan(versionRank(table, before)!);
    });
  });

  it("is one millisecond after a rank of this instant", () => {
    expect(advance("session_decisions", [NOW])).toBe("2030-01-01T00:00:00.001Z");
  });

  it.each(["session_decisions", "knowledge"] as const)(
    "fails the write of %s at the last representable time",
    (table) => {
      const values = VERSION_TIME_FIELDS[table]!.map(() => LAST);
      expect(() => advance(table, values)).toThrow(/integer overflow/);
    },
  );
});

describe("a corrected completion time", () => {
  it.each(IMPORT_PATHS)("is not undone by an older copy, and travels to the other machine (%s path)", (path) => {
    const a = machine("a");
    const ahead = new Date(Date.now() + 4 * 60_000).toISOString();
    const sessionId = finalize(a, "ahead", { completedAt: ahead });
    const b = machine("b", a.projectId);
    importInto(b, a, path);
    const older = exportOf(b);
    tick();
    const corrected = new Date(Date.parse(ahead) - 3_600_000).toISOString();
    a.store.updateSessionMetadata({ sessionId, completedAt: corrected });

    importInto(a, b, path, older);
    expect(a.store.getSessionById(sessionId)?.completedAt).toBe(corrected);
    importInto(b, a, path);
    expect(b.store.getSessionById(sessionId)?.completedAt).toBe(corrected);
    for (const m of [a, b]) {
      expect(() => m.store.getReport({ language: "zh-TW", projectId: m.projectId, period: "day" })).not.toThrow();
    }
  });
});

describe("a version time that is not stored yet", () => {
  const row = { created_at: "2030-01-01T00:00:00.000Z", updated_at: "2030-01-02T00:00:00.000Z", voided_at: null };

  it("reads a Session's content time from updated_at only while it is empty", () => {
    const at = (value: string) => Date.parse(value);
    expect(versionRank("sessions", { ...row, content_updated_at: null })).toBe(at(row.updated_at));
    expect(versionRank("sessions", row)).toBe(at(row.updated_at));
    expect(versionRank("sessions", { ...row, content_updated_at: "2030-01-01T12:00:00.000Z" })).toBe(
      at("2030-01-01T12:00:00.000Z"),
    );
  });

  it("names every column a caller has to select", () => {
    expect(versionColumns("sessions")).toEqual(["created_at", "content_updated_at", "updated_at", "voided_at"]);
    for (const table of RANKED_TABLES.filter((name) => name !== "sessions"))
      expect(versionColumns(table)).toEqual(VERSION_TIME_FIELDS[table]);
  });
});
