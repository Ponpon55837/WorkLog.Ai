import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedRandomUuids } from "../../packages/storage/bench/lib/work-baseline.mjs";
import { findKnowledgeToReview } from "../../packages/storage/src/knowledge-review-hint.js";
import {
  projectionStanding,
  resetProjection,
  runProjectionSlice,
  type ProjectionRead,
} from "../../packages/storage/src/projector/projector.js";
import { catchUpForRead } from "../../packages/storage/src/projector/read-gate.js";
import { APPLIES_TO_PATHS, CHANGED_PATHS, SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { mulberry32 } from "../helpers/graph-world.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

// #659: a reader of some of a projection's tables is behind only by the types that can change those tables. So while it
// is told it is not behind, those tables are the ones a rebuild from the facts makes. Synthetic data only.

const directories: string[] = [];
const copies: WorkIntelligenceStore[] = [];
let restoreIds: () => void;
// The steps pick records in the order of their ids, so with random ones each run covers something else.
beforeEach(() => {
  restoreIds = seedRandomUuids();
});
afterEach(() => {
  restoreIds();
  for (const copy of copies.splice(0)) copy.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const FILES = ["src/a.ts", "SRC/a.ts", "src/b.ts", "lib/c.ts", "docs/guide.md"];
const SCOPES = [["src/a.ts"], ["src/**"], ["docs"], ["alpha/src/b.ts"], ["lib/*.ts", "src/b.ts"], []];
const TABLES: ReadonlyArray<readonly [ProjectionRead, readonly string[]]> = [
  [CHANGED_PATHS, ["session_path_sets", "session_paths", "path_stats", "graph_file_totals"]],
  [APPLIES_TO_PATHS, ["knowledge_applies"]],
  [{ projection: SESSION_PATHS }, ["knowledge_waiting"]],
];

const handle = (store: WorkIntelligenceStore) => store.databaseHandle;

/** The hint of the last save of a project. */
function review(store: WorkIntelligenceStore, projectId: string) {
  const { name, rootPath } = store.getProjectById(projectId)!;
  const saved = handle(store)
    .prepare("SELECT id, changed_files_json FROM sessions WHERE project_id = ? ORDER BY completed_at DESC LIMIT 1")
    .get(projectId) as { id: string; changed_files_json: string } | undefined;
  const changedFiles = JSON.parse(saved?.changed_files_json ?? "[]") as string[];
  const focus = { projectId, sessionId: saved?.id ?? "none", changedFiles, project: { name, rootPath } };
  return findKnowledgeToReview(handle(store), focus);
}

/** What the facts alone give: a copy of the database with the projection built again. */
function rebuilt(f: Fixture): WorkIntelligenceStore {
  const directory = mkdtempSync(join(tmpdir(), "projection-reads-"));
  directories.push(directory);
  const path = join(directory, "copy.db");
  f.db.prepare("VACUUM INTO ?").run(path);
  const copy = new WorkIntelligenceStore(path);
  copies.push(copy);
  resetProjection(handle(copy), SESSION_PATHS);
  buildProjections(copy);
  return copy;
}

const contents = (db: DatabaseSync, table: string) =>
  db
    .prepare(`SELECT * FROM ${table}`)
    .all()
    .map((row) => JSON.stringify(row))
    .sort();

/** A world of two projects and, by name, every change that a fact can have for the tables of the projection. */
function world(random: () => number) {
  const f = fixture();
  buildProjections(f.store);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "projection-reads-root-")));
  directories.push(root);
  const projects = [f.project("alpha"), f.project("beta")];
  let serial = 0;
  const next = (prefix: string) => `${prefix}-${(serial += 1)}`;
  const idOf = (table: string) =>
    (f.db.prepare(`SELECT id FROM ${table} ORDER BY id`).all() as Array<{ id: string }>).map(({ id }) => id);
  const rootOf = (id: string) => f.store.getProjectById(id)!.rootPath;
  const template = f.store.recordKnowledge(
    {
      projectRoot: projects[0]!.root,
      idempotencyKey: "template",
      kind: "gotcha",
      title: "Template rule",
      body: "Synthetic.",
      appliesTo: ["other/template.md"],
    },
    "agent",
  );
  if (template.outcome !== "knowledge_recorded") throw new Error("Could not seed Knowledge.");
  const copy = copyRows(f.db, "knowledge", { ...f.db.prepare("SELECT * FROM knowledge").get() });
  const setKnowledge = (assignment: string, value: string) =>
    f.db.prepare(`UPDATE knowledge SET ${assignment} WHERE id = ?`).run(value, pick(idOf("knowledge")));
  const steps: Record<string, () => void> = {
    "save a Session": () => {
      const files = FILES.filter(() => random() < 0.5);
      f.finalize({ root: rootOf(pick(projects).id) }, next("s"), { completedAt: at(serial), files });
    },
    "void a Session": () => {
      const [id] = idOf("sessions");
      if (id) f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at(serial), id);
    },
    "delete a Session": () => {
      const id = idOf("sessions").at(-1);
      if (id) f.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
    },
    "add Knowledge": () => {
      const id = next("k");
      copy({
        ...{ id, idempotency_key: id, title: `Rule ${id}`, project_id: pick(projects).id },
        ...{ created_at: at(serial), updated_at: at(serial), applies_to_json: JSON.stringify(pick(SCOPES)) },
      });
    },
    "change a scope": () => setKnowledge("applies_to_json = ?", JSON.stringify(pick(SCOPES))),
    "archive or restore Knowledge": () => setKnowledge("status = ?", pick(["archived", "active", "active"])),
    "move Knowledge": () => setKnowledge("project_id = ?", pick(projects).id),
    "delete Knowledge": () => {
      const ids = idOf("knowledge");
      if (ids.length > 3) f.db.prepare("DELETE FROM knowledge WHERE id = ?").run(pick(ids));
    },
    "rename a project": () => f.store.updateProject(pick(projects).id, { name: next(pick(["alpha", "src", "x"])) }),
    "move a project": () => {
      const moved = join(root, next("moved"), "src");
      mkdirSync(moved, { recursive: true });
      f.store.updateProjectLocation(pick(projects).id, moved, true);
    },
    "run a slice": () => runProjectionSlice(f.db, SESSION_PATHS, "changes", { maxEntities: 2 }),
  };
  return { f, projects, steps, pick };
}

describe("what a reader of the path projection is behind by", () => {
  it("leaves out no type that changes its tables, and the hint of a save is the one the facts give", () => {
    const random = mulberry32(20_261);
    const seen = { hints: 0, alone: 0 };
    const { f, projects, steps, pick } = world(random);
    const names = Object.keys(steps);
    for (let step = 0; step < 220; step += 1) {
      const name = step < names.length * 2 ? names[step % names.length]! : pick(names);
      steps[name]!();
      const facts = rebuilt(f);
      for (const [read, tables] of TABLES) {
        if (projectionStanding(f.db, read)!.behind) continue;
        for (const table of tables) {
          expect(contents(f.db, table), `${table} after ${step}: ${name}`).toEqual(contents(handle(facts), table));
        }
      }
      // A save of each project, asked before anything else has caught the projection up.
      if (random() < 0.6) {
        for (const { id } of projects) {
          if (projectionStanding(f.db, CHANGED_PATHS)!.behind) seen.alone += 1;
          const hint = review(f.store, id);
          expect(hint, `the hint after ${step}: ${name}`).toEqual(review(facts, id));
          seen.hints += hint.hints.length;
        }
      }
      copies.pop()!.close();
    }
    expect(seen.hints).toBeGreaterThan(50);
    expect(seen.alone).toBeGreaterThan(20);
  }, 60_000);

  it("applies the Session just saved for its hint, and then writes nothing more for the same answer", () => {
    const { f, projects, steps } = world(mulberry32(1));
    steps["add Knowledge"]!();
    buildProjections(f.store);
    f.finalize({ root: projects[0]!.root }, "saved", { completedAt: at(700), files: FILES });
    const written = () => (f.db.prepare("SELECT total_changes() AS n").get() as { n: number }).n;
    const before = written();
    expect(projectionStanding(f.db, { projection: SESSION_PATHS })!.behind).toBe(false);
    expect(review(f.store, projects[0]!.id)).toMatchObject({ truncated: false });
    expect(written()).toBe(before);
  });

  it("catches a projection up when either of two reads of it is behind", () => {
    const { f, projects } = world(mulberry32(2));
    for (const reads of [
      [APPLIES_TO_PATHS, CHANGED_PATHS],
      [CHANGED_PATHS, APPLIES_TO_PATHS],
      [APPLIES_TO_PATHS, { projection: SESSION_PATHS }],
    ]) {
      buildProjections(f.store);
      // A project without Knowledge: its save asks for no hint, so the Session waits.
      f.finalize({ root: projects[1]!.root }, `either-${reads.indexOf(CHANGED_PATHS)}`, {
        completedAt: at(800),
        files: ["src/a.ts"],
      });
      catchUpForRead(f.db, [APPLIES_TO_PATHS], { readOnly: false });
      expect(projectionStanding(f.db, CHANGED_PATHS)!.behind).toBe(true);
      catchUpForRead(f.db, reads, { readOnly: false });
      expect(projectionStanding(f.db, { projection: SESSION_PATHS })!.behind).toBe(false);
    }
  });
});
