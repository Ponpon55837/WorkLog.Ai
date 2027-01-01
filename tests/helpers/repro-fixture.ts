// Shared setup of the issue reproductions in tests/redesign. Only calls that exist on the base ref (3028c80a) are used.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach } from "vitest";
import * as core from "../../packages/core/src/index.js";
import type { ProjectDataExportScope } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

export interface Fixture {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  project: (name: string) => { id: string; root: string };
  finalize: (
    owner: { root: string },
    key: string,
    options: { completedAt: string; files: string[]; nextSteps?: string[] },
  ) => string;
}

/** `onDisk`: a database file with a backup folder, which deleting a project needs. */
export function fixture({ onDisk = false } = {}): Fixture {
  const directory = makeTemporaryDirectory("work-intelligence-repro-");
  directories.push(directory);
  const store = onDisk
    ? new WorkIntelligenceStore(join(directory, "work-intelligence.db"), {
        backup: { directory: join(directory, "backups") },
      })
    : new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  return {
    store,
    db,
    project: (name) => {
      const root = join(directory, name);
      mkdirSync(root, { recursive: true });
      const record = store.addProject(`Repro ${name}`, root);
      store.updateProject(record.id, { status: "tracked" });
      return { id: record.id, root };
    },
    finalize: (owner, key, { completedAt, files, nextSteps = [] }) => {
      const result = store.finalizeSession({
        projectRoot: owner.root,
        idempotencyKey: key,
        title: `Session ${key}`,
        summary: `${key} summary.`,
        completedAt,
        workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps },
        changedFiles: files,
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(`Could not finalize ${key}.`);
      return result.session.id;
    },
  };
}

/** One project, as the export of the build under test is asked for it: the base ref has another form of scope. */
export function oneProject(projectId: string): ProjectDataExportScope {
  const scope: unknown =
    "PROJECT_DATA_FORMAT_VERSION" in core ? { projectIds: [projectId] } : { type: "project", projectId };
  return scope as ProjectDataExportScope;
}

/** Inserts copies of `template`; its stamps are left out, as the database assigns them to each copy and refuses them given. */
export function copyRows(db: DatabaseSync, table: string, template: Record<string, unknown>) {
  const columns = Object.keys(template).filter(
    (column) => !["walk_seq", "change_seq", "content_seq", "vv"].includes(column),
  );
  const insert = db.prepare(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  return (change: Record<string, unknown>) => {
    const row = { ...template, ...change };
    insert.run(...(columns.map((column) => row[column]) as never[]));
  };
}

export const at = (day: number, hour = 0) => new Date(Date.UTC(2026, 0, 1 + day, hour)).toISOString();

export function partialOf(result: unknown): boolean {
  return (result as { completeness?: { state?: string } } | undefined)?.completeness?.state === "partial";
}

export function seedKnowledge(f: Fixture, total: number, widgetIsOldest: boolean) {
  const owner = f.project("knowledge");
  const session = f.finalize(owner, "k-0", { completedAt: at(10), files: ["src/seed.ts"] });
  const seeded = f.store.recordKnowledge(
    {
      projectRoot: owner.root,
      idempotencyKey: "template",
      kind: "gotcha",
      title: "Template rule",
      body: "Template rule body.",
      appliesTo: ["src/template.ts"],
    },
    "agent",
  );
  if (seeded.outcome !== "knowledge_recorded") throw new Error("Could not seed Knowledge.");
  const template = f.db.prepare("SELECT * FROM knowledge WHERE project_id = ?").get(owner.id) as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "knowledge", template);
  f.db.exec("BEGIN");
  for (let index = 0; index < total; index += 1) {
    const oldest = widgetIsOldest && index === 0;
    const stamp = oldest ? "2020-01-01T00:00:00.000Z" : new Date(Date.UTC(2026, 0, 1) + index * 1000).toISOString();
    add({
      id: `rk-${index}`,
      idempotency_key: `rk-${index}`,
      title: oldest ? "Widget registry refresh rule" : `Window rule ${index}`,
      body: oldest ? "Refresh the widget registry whenever the schema changes." : `Window rule body ${index}.`,
      created_at: stamp,
      updated_at: stamp,
      applies_to_json: JSON.stringify([oldest ? "src/special/widget.ts" : `src/other/file-${index}.ts`]),
      session_id: session,
    });
  }
  f.db.exec("COMMIT");
  return { owner, oldest: db0(f, "rk-0") };
}

function db0(f: Fixture, id: string) {
  return f.db.prepare("SELECT id, kind, title, body FROM knowledge WHERE id = ?").get(id) as {
    id: string;
    kind: string;
    title: string;
    body: string;
  };
}
