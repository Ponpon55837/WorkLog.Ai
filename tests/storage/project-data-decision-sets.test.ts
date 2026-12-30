import { Buffer } from "node:buffer";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ProjectDataImportInput,
  ProjectDataImportStrategy,
  ProjectDataRow,
  ProjectDataTable,
  ProjectDataValue,
} from "../../packages/core/src/index.js";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import {
  readProjectDataImportBytes,
  readProjectDataImportFile,
} from "../../packages/storage/src/project-data-import-stream.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { countByTime } from "../helpers/row-versions.js";
import { importChoosing } from "../helpers/import-choices.js";

interface Decision {
  id: string;
  text: string;
  status?: "pending" | "confirmed";
  knowledgeId?: string;
  reviewRequestId?: string;
}

interface Machines {
  a: WorkIntelligenceStore;
  b: WorkIntelligenceStore;
  projectId: string;
  sessionId: string;
}

const OLD = "2026-10-01T00:00:00.000Z";
const NEWER = "2099-01-01T00:00:00.000Z";
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function d(id: string, text: string, status: Decision["status"] = "confirmed"): Decision {
  return { id, text, status };
}

function total(counts: Record<string, number | undefined>): number {
  return Object.values(counts).reduce<number>((sum, count) => sum + (count ?? 0), 0);
}

function row(table: ProjectDataTable, values: Record<string, ProjectDataValue>): ProjectDataRow {
  return Object.fromEntries(projectDataExportTableColumns[table].map((column) => [column, values[column] ?? null]));
}

function run(store: WorkIntelligenceStore, sql: string, ...values: ProjectDataValue[]): void {
  const db = new DatabaseSync(store.databasePath);
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.prepare(sql).run(...values);
  } finally {
    db.close();
  }
}

function insert(store: WorkIntelligenceStore, table: ProjectDataTable, values: ProjectDataRow): void {
  // The database counts the changes of a row itself.
  const columns = projectDataExportTableColumns[table].filter((column) => column !== "vv");
  run(
    store,
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    ...columns.map((column) => values[column] as ProjectDataValue),
  );
}

function read<T>(store: WorkIntelligenceStore, sql: string, ...values: ProjectDataValue[]): T[] {
  const db = new DatabaseSync(store.databasePath, { readOnly: true });
  try {
    return db.prepare(sql).all(...values) as T[];
  } finally {
    db.close();
  }
}

function layout(
  store: WorkIntelligenceStore,
  sessionId: string,
): Array<{ id: string; text: string; position: number }> {
  return read(
    store,
    "SELECT id, text, position FROM session_decisions WHERE session_id = ? AND retired_at IS NULL ORDER BY position",
    sessionId,
  );
}

function retiredIds(store: WorkIntelligenceStore, sessionId: string): string[] {
  return read<{ id: string }>(
    store,
    "SELECT id FROM session_decisions WHERE session_id = ? AND retired_at IS NOT NULL ORDER BY id",
    sessionId,
  ).map((decision) => decision.id);
}

/** Imports `from` into the other machine: both must then hold the same list and the same rows off it. */
function expectConverged(machines: Machines, from: "a" | "b", strategy: ProjectDataImportStrategy = "merge"): void {
  const into = from === "a" ? "b" : "a";
  const result = machines[into].importProjectData(fileOf(machines, from, strategy));
  expect(total(result.conflicts)).toBe(0);
  expect(layout(machines.a, machines.sessionId)).toEqual(layout(machines.b, machines.sessionId));
  expect(retiredIds(machines.a, machines.sessionId)).toEqual(retiredIds(machines.b, machines.sessionId));
}

function createMachines(): Machines {
  const root = mkdtempSync(join(tmpdir(), "wi-decision-sets-"));
  tempDirs.push(root);
  const rootA = join(root, "a-project");
  const rootB = join(root, "b-project");
  mkdirSync(rootA);
  mkdirSync(rootB);
  const a = new WorkIntelligenceStore(join(root, "a.sqlite"));
  const b = new WorkIntelligenceStore(join(root, "b.sqlite"));
  stores.push(a, b);
  const project = a.addProject("Decision sets project", rootA);
  a.updateProject(project.id, { status: "tracked" });
  const finalized = a.finalizeSession({
    projectRoot: rootA,
    idempotencyKey: "decision-sets-session",
    title: "Decision sets session",
    summary: "Synthetic Session for decision sets.",
    completedAt: OLD,
  });
  if (finalized.outcome !== "finalized") throw new Error("The Session must be accepted.");
  b.importProjectData({
    bundle: a.exportProjectData({ projectIds: [project.id] }),
    remap: [{ from: canonicalizeProjectRoot(rootA), to: canonicalizeProjectRoot(rootB) }],
  });
  b.updateProject(project.id, { status: "tracked" });
  return { a, b, projectId: project.id, sessionId: finalized.session.id };
}

function setDecisions(
  store: WorkIntelligenceStore,
  { projectId, sessionId }: Machines,
  decisions: Decision[],
  summary: string[],
  updatedAt: string,
): void {
  run(store, "DELETE FROM session_decisions WHERE session_id = ?", sessionId);
  decisions.forEach((decision, position) => {
    const reviewed = decision.status !== "pending";
    insert(
      store,
      "session_decisions",
      row("session_decisions", {
        id: decision.id,
        session_id: sessionId,
        project_id: projectId,
        position,
        text: decision.text,
        origin: "agent_autonomous",
        review_status: decision.status ?? "confirmed",
        reviewed_at: reviewed ? OLD : null,
        reviewed_by: reviewed ? "user" : null,
        knowledge_id: decision.knowledgeId ?? null,
        review_request_id: decision.reviewRequestId ?? null,
      }),
    );
  });
  run(
    store,
    "UPDATE sessions SET work_summary_json = ?1, updated_at = ?2, content_updated_at = ?2 WHERE id = ?3",
    JSON.stringify({ outcomes: [], scope: [], decisions: summary, verification: [], nextSteps: [] }),
    updatedAt,
    sessionId,
  );
}

const staleLocal = [d("w0", "W0"), d("w1", "W1"), d("x2", "X2"), d("x3", "X3")];
const rewritten = [d("m0", "M0"), d("m1", "M1"), d("x2", "X2"), d("x3", "X3")];
const texts = (decisions: Decision[]) => decisions.map((decision) => decision.text);

/** Both Sessions carry the rewritten summary, so the rows are identical and only A's decisions are stale. */
function staleMachines(): Machines {
  const machines = createMachines();
  setDecisions(machines.a, machines, staleLocal, texts(rewritten), OLD);
  setDecisions(machines.b, machines, rewritten, texts(rewritten), OLD);
  return machines;
}

/** B rewrote the decisions and updated the Session, so the import updates A's row. */
function newerMachines(local: Decision[], remote: Decision[]): Machines {
  const machines = createMachines();
  setDecisions(machines.a, machines, local, texts(local), OLD);
  setDecisions(machines.b, machines, remote, texts(remote), NEWER);
  return machines;
}

function fileOf(machines: Machines, from: "a" | "b", strategy: ProjectDataImportStrategy): ProjectDataImportInput {
  countByTime(machines.a, machines.b);
  return {
    bundle: machines[from].exportProjectData({ projectIds: [machines.projectId] }),
    strategy,
  };
}

describe("decision sets on import", () => {
  it("replaces the stale local decisions with the file's and then skips everything", () => {
    const machines = staleMachines();
    const input = fileOf(machines, "b", "merge");

    const preview = machines.a.previewProjectDataImport(input);
    expect(preview.skipped.sessions).toBe(1);
    expect(preview.additions.session_decisions).toBe(2);
    expect(preview.skipped.session_decisions).toBe(2);
    expect(preview.replacedLocal).toEqual({ session_decisions: 2 });
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.writesData).toBe(true);

    const result = machines.a.importProjectData(input);
    expect(result.changed).toBe(preview.writesData);
    expect(result.backupFileName).toBeDefined();
    expect(result.additions.session_decisions).toBe(preview.additions.session_decisions);
    expect(result.replacedLocal).toEqual(preview.replacedLocal);
    expect(layout(machines.a, machines.sessionId)).toEqual(layout(machines.b, machines.sessionId));

    const idle = machines.a.previewProjectDataImport(input);
    expect(idle.writesData).toBe(false);
    const again = machines.a.importProjectData(input);
    expect(again.changed).toBe(idle.writesData);
    expect(again.replacedLocal).toEqual({});
    expect(total(again.additions) + total(again.updates) + total(again.conflicts)).toBe(0);
  });

  it("still replaces when the shared decisions were reviewed later on this machine", () => {
    const machines = createMachines();
    setDecisions(machines.a, machines, staleLocal, texts(rewritten), OLD);
    setDecisions(
      machines.b,
      machines,
      [d("m0", "M0"), d("m1", "M1", "pending"), d("x2", "X2", "pending"), d("x3", "X3", "pending")],
      texts(rewritten),
      OLD,
    );
    const input = fileOf(machines, "b", "newer-wins");

    const preview = machines.a.previewProjectDataImport(input);
    expect(preview.replacedLocal).toEqual({ session_decisions: 2 });
    expect(preview.keptLocal.session_decisions).toBe(2);
    expect(total(preview.conflicts)).toBe(0);

    machines.a.importProjectData(input);
    expect(layout(machines.a, machines.sessionId).map((decision) => decision.id)).toEqual(["m0", "m1", "x2", "x3"]);
    expect(
      read<{ review_status: string }>(
        machines.a,
        "SELECT review_status FROM session_decisions WHERE id IN ('x2', 'x3')",
      ).map((decision) => decision.review_status),
    ).toEqual(["confirmed", "confirmed"]);
  });

  it("keeps the local decisions when the file is the stale side", () => {
    const machines = staleMachines();
    const before = layout(machines.b, machines.sessionId);
    const input = fileOf(machines, "a", "merge");

    const preview = machines.b.previewProjectDataImport(input);
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.additions.session_decisions).toBe(2);
    expect(preview.skipped.session_decisions).toBe(2);
    expect(preview.replacedLocal).toEqual({});

    const result = machines.b.importProjectData(input);
    expect(result.changed).toBe(true);
    expect(layout(machines.b, machines.sessionId)).toEqual(before);
    expect(retiredIds(machines.b, machines.sessionId)).toEqual(["w0", "w1"]);
    expect(machines.b.importProjectData(input).changed).toBe(false);
    expectConverged(machines, "b");
  });

  it("takes a newer review of a shared decision from a stale file", () => {
    const machines = createMachines();
    setDecisions(machines.a, machines, staleLocal, texts(rewritten), OLD);
    setDecisions(
      machines.b,
      machines,
      [d("m0", "M0"), d("m1", "M1"), d("x2", "X2", "pending"), d("x3", "X3", "pending")],
      texts(rewritten),
      OLD,
    );
    const input = fileOf(machines, "a", "newer-wins");

    const preview = machines.b.previewProjectDataImport(input);
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.additions.session_decisions).toBe(2);
    expect(preview.updates.session_decisions).toBe(2);

    machines.b.importProjectData(input);
    expect(layout(machines.b, machines.sessionId).map((decision) => decision.id)).toEqual(["m0", "m1", "x2", "x3"]);
    expect(
      read<{ review_status: string }>(
        machines.b,
        "SELECT review_status FROM session_decisions WHERE id IN ('x2', 'x3')",
      ).map((decision) => decision.review_status),
    ).toEqual(["confirmed", "confirmed"]);
    expect(retiredIds(machines.b, machines.sessionId)).toEqual(["w0", "w1"]);
    expectConverged(machines, "b", "newer-wins");
  });

  it("counts nothing on a Session taken in with its list, whatever left the list here", () => {
    const machines = newerMachines([d("w0", "W0", "pending"), d("w1", "W1")], [d("m0", "M0"), d("m1", "M1")]);
    machines.a.importProjectData(fileOf(machines, "b", "newer-wins"));

    expect(layout(machines.a, machines.sessionId).map(({ id }) => id)).toEqual(["m0", "m1"]);
    expect(retiredIds(machines.a, machines.sessionId)).toEqual(["w1"]);
    const [here, there] = [machines.a, machines.b].map((store) => read(store, "SELECT vv FROM sessions"));
    expect(here).toEqual(there);
  });

  it("replaces under newer-wins when the Session row is updated, and leaves the decisions alone under merge", () => {
    const machines = newerMachines(staleLocal, rewritten);

    const merge = machines.a.previewProjectDataImport(fileOf(machines, "b", "merge"));
    expect(merge.conflicts.sessions).toBe(1);
    expect(merge.conflictDetails).toContainEqual(
      expect.objectContaining({ table: "sessions", category: "newer_content" }),
    );
    expect(merge.additions.session_decisions ?? 0).toBe(0);
    expect(merge.replacedLocal).toEqual({});
    machines.a.importProjectData(fileOf(machines, "b", "merge"));
    expect(texts(layout(machines.a, machines.sessionId))).toEqual(texts(staleLocal));

    const input = fileOf(machines, "b", "newer-wins");
    const preview = machines.a.previewProjectDataImport(input);
    expect(preview.updates.sessions).toBe(1);
    expect(preview.replacedLocal).toEqual({ session_decisions: 2 });
    expect(total(preview.conflicts)).toBe(0);
    machines.a.importProjectData(input);
    expect(layout(machines.a, machines.sessionId)).toEqual(layout(machines.b, machines.sessionId));
  });

  it("removes the surplus when the file has fewer decisions under the same ids", () => {
    const local = [d("a0", "T0"), d("a1", "T1"), d("a2", "T2"), d("a3", "T3")];
    const machines = newerMachines(local, local.slice(0, 2));
    const input = fileOf(machines, "b", "newer-wins");

    const result = machines.a.importProjectData(input);
    expect(result.replacedLocal).toEqual({ session_decisions: 2 });
    expect(result.backupFileName).toBeDefined();
    expect(layout(machines.a, machines.sessionId).map((decision) => decision.id)).toEqual(["a0", "a1"]);
  });

  it("pairs duplicate texts in order and moves the survivor without a position collision", () => {
    const local = [d("a0", "D"), d("a1", "E"), d("a2", "D"), d("a3", "F")];
    const machines = newerMachines(local, [d("a0", "D"), d("a2", "D")]);
    const input = fileOf(machines, "b", "newer-wins");

    const preview = machines.a.previewProjectDataImport(input);
    expect(preview.replacedLocal).toEqual({ session_decisions: 2 });
    expect(preview.updates.session_decisions).toBe(1);
    expect(preview.skipped.session_decisions).toBe(1);
    machines.a.importProjectData(input);
    expect(layout(machines.a, machines.sessionId)).toEqual([
      { id: "a0", text: "D", position: 0 },
      { id: "a2", text: "D", position: 1 },
    ]);
  });

  it("turns a moved position into an update, also when rows swap places", () => {
    const machines = newerMachines([d("a0", "X"), d("a1", "Y")], [d("a1", "Y"), d("a0", "X")]);
    const input = fileOf(machines, "b", "newer-wins");

    const preview = machines.a.previewProjectDataImport(input);
    expect(preview.updates.session_decisions).toBe(2);
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.replacedLocal).toEqual({});
    expect(preview.writesData).toBe(true);
    expect(machines.a.importProjectData(input).changed).toBe(true);
    expect(layout(machines.a, machines.sessionId)).toEqual([
      { id: "a1", text: "Y", position: 0 },
      { id: "a0", text: "X", position: 1 },
    ]);
  });

  it("takes the same row for the same words on both machines, whichever imports first", () => {
    const machines = createMachines();
    setDecisions(machines.a, machines, [d("l0", "Q", "pending")], ["Q"], OLD);
    setDecisions(machines.b, machines, [d("i0", "Q", "pending")], ["Q"], OLD);
    const input = fileOf(machines, "b", "merge");

    const preview = machines.a.previewProjectDataImport(input);
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.replacedLocal).toEqual({ session_decisions: 1 });
    expect(preview.additions.session_decisions).toBe(1);
    expect(machines.a.importProjectData(input).changed).toBe(true);
    expect(layout(machines.a, machines.sessionId).map((decision) => decision.id)).toEqual(["i0"]);
    expectConverged(machines, "a");
  });

  it("takes the reviewed copy over a pending one and re-points its attention preference", () => {
    const machines = createMachines();
    setDecisions(machines.a, machines, [d("l0", "D", "pending"), d("l1", "D", "pending")], ["D", "D"], OLD);
    setDecisions(machines.b, machines, [d("i0", "D"), d("i1", "D", "pending")], ["D", "D"], OLD);
    insert(
      machines.a,
      "attention_preferences",
      row("attention_preferences", {
        id: "preference-l0",
        project_id: machines.projectId,
        kind: "decision",
        source_id: "l0",
        source_revision: "r1",
        state: "hidden",
        revision: 1,
        updated_at: OLD,
      }),
    );
    const input = fileOf(machines, "b", "merge");

    const preview = machines.a.previewProjectDataImport(input);
    expect(preview.replacedLocal).toEqual({ session_decisions: 2 });
    expect(preview.additions.session_decisions).toBe(2);
    machines.a.importProjectData(input);

    expect(layout(machines.a, machines.sessionId).map((decision) => decision.id)).toEqual(["i0", "i1"]);
    expect(read(machines.a, "SELECT id, source_id, state FROM attention_preferences")).toEqual([
      { id: "preference-l0", source_id: "i0", state: "hidden" },
    ]);
    // The hand-made preference is not one a file may carry, so it stays out of the way back.
    run(machines.a, "DELETE FROM attention_preferences");
    expectConverged(machines, "a");
  });

  const TOKEN = `ghp_${"A1b2".repeat(9)}`;

  it.each(
    IMPORT_PATHS.flatMap((path) =>
      [
        ["ordinary words", "Use the queue"],
        ["words stored before a masking rule", `Use ${TOKEN}`],
      ].map(([name, text]) => [name!, path, text!] as const),
    ),
  )("re-points the attention preference of a decision a newer Session replaces: %s (%s)", (_name, path, text) => {
    const machines = newerMachines(
      [d("l0", text, "pending"), d("l1", "Other", "pending")],
      [d("i1", "Other", "pending"), d("i0", text, "pending")],
    );
    for (const id of ["l0", "l1"]) {
      insert(
        machines.a,
        "attention_preferences",
        row("attention_preferences", {
          id: `preference-${id}`,
          project_id: machines.projectId,
          kind: "decision",
          source_id: id,
          source_revision: "r1",
          state: "hidden",
          revision: 1,
          updated_at: OLD,
        }),
      );
    }

    importThrough(path, machines.a, fileOf(machines, "b", "newer-wins").bundle, { strategy: "newer-wins" });

    expect(read(machines.a, "SELECT id, source_id, state FROM attention_preferences ORDER BY id")).toEqual([
      { id: "preference-l0", source_id: "i0", state: "hidden" },
      { id: "preference-l1", source_id: "i1", state: "hidden" },
    ]);
    expect(JSON.stringify(layout(machines.a, machines.sessionId))).not.toContain(TOKEN);
  });

  it.each(IMPORT_PATHS)("keeps the place of a reviewed decision stored before a masking rule (%s)", (path) => {
    const machines = newerMachines([d("l0", `Use ${TOKEN}`)], [d("i0", `Use ${TOKEN}`, "pending")]);

    importThrough(path, machines.a, fileOf(machines, "b", "newer-wins").bundle, { strategy: "newer-wins" });

    // The file says what is here, read under the rule, so the words stay as they are stored.
    expect(layout(machines.a, machines.sessionId)).toEqual([{ id: "l0", position: 0, text: `Use ${TOKEN}` }]);
    expect(retiredIds(machines.a, machines.sessionId)).toEqual([]);
  });

  it.each(IMPORT_PATHS)(
    "takes a later time of the same content, its decisions from before a masking rule (%s)",
    (path) => {
      const machines = createMachines();
      const before = [d("x0", `Use ${TOKEN}`, "pending")];
      setDecisions(machines.a, machines, before, texts(before), OLD);
      setDecisions(machines.b, machines, before, texts(before), NEWER);

      const strategy = "newer-wins";
      const result = importThrough(path, machines.a, fileOf(machines, "b", strategy).bundle, { strategy });

      expect(total(result.conflicts)).toBe(0);
      expect(read(machines.a, "SELECT content_updated_at FROM sessions")).toEqual([{ content_updated_at: NEWER }]);
    },
  );

  it("keeps the Knowledge item and the review request a replaced decision cites", () => {
    const machines = createMachines();
    insert(
      machines.a,
      "knowledge",
      row("knowledge", {
        id: "knowledge-1",
        project_id: machines.projectId,
        session_id: machines.sessionId,
        idempotency_key: "knowledge-1-key",
        kind: "pattern",
        title: "Cited Knowledge",
        body: "Kept when its decision is replaced.",
        tags_json: "[]",
        references_json: "[]",
        status: "active",
        created_at: OLD,
        updated_at: OLD,
        applies_to_json: "[]",
      }),
    );
    insert(
      machines.a,
      "agent_review_requests",
      row("agent_review_requests", {
        id: "request-1",
        project_id: machines.projectId,
        idempotency_key: "request-1-key",
        status: "completed",
        requested_at: OLD,
        item_count: 1,
        omitted_count: 0,
      }),
    );
    setDecisions(
      machines.a,
      machines,
      [{ ...d("w0", "W0"), knowledgeId: "knowledge-1", reviewRequestId: "request-1" }, d("x1", "X1")],
      ["M0", "X1"],
      OLD,
    );
    setDecisions(machines.b, machines, [d("m0", "M0"), d("x1", "X1")], ["M0", "X1"], OLD);

    const result = machines.a.importProjectData(fileOf(machines, "b", "merge"));

    expect(result.replacedLocal).toEqual({ session_decisions: 1 });
    expect(read(machines.a, "SELECT id FROM knowledge")).toEqual([{ id: "knowledge-1" }]);
    expect(read(machines.a, "SELECT id FROM agent_review_requests")).toEqual([{ id: "request-1" }]);
    expect(layout(machines.a, machines.sessionId).map((decision) => decision.id)).toEqual(["m0", "x1"]);
  });

  it("keeps the attention preferences of the decisions that leave the local list, reviewed or not", () => {
    const machines = createMachines();
    setDecisions(machines.a, machines, [d("w0", "W0", "pending"), ...staleLocal.slice(1)], texts(rewritten), OLD);
    setDecisions(machines.b, machines, rewritten, texts(rewritten), OLD);
    insert(
      machines.a,
      "attention_preferences",
      row("attention_preferences", {
        id: "preference-w1",
        project_id: machines.projectId,
        kind: "decision",
        source_id: "w1",
        source_revision: "r1",
        state: "hidden",
        revision: 1,
        updated_at: OLD,
      }),
    );
    insert(
      machines.a,
      "attention_preferences",
      row("attention_preferences", {
        id: "preference-w0",
        project_id: machines.projectId,
        kind: "decision",
        source_id: "w0",
        source_revision: "r1",
        state: "hidden",
        revision: 1,
        updated_at: OLD,
      }),
    );

    machines.a.importProjectData(fileOf(machines, "b", "merge"));

    expect(read(machines.a, "SELECT id FROM attention_preferences ORDER BY id")).toEqual([
      { id: "preference-w0" },
      { id: "preference-w1" },
    ]);
    expect(retiredIds(machines.a, machines.sessionId)).toEqual(["w0", "w1"]);
  });

  describe.each(IMPORT_PATHS)("more local decisions than the list that stays (%s)", (path) => {
    const columns = "id, text, origin, review_status, reviewed_at, reviewed_by, knowledge_id";
    const contents = (store: WorkIntelligenceStore, ids: string[]) =>
      read(
        store,
        `SELECT ${columns} FROM session_decisions WHERE id IN (SELECT value FROM json_each(?)) ORDER BY id`,
        JSON.stringify(ids),
      );

    it.each<{ name: string; local: Decision[]; list: string[]; listed: string[]; retired: string[] }>([
      {
        name: "none of its words listed",
        local: [d("w0", "W", "pending"), d("k0", "K", "pending")],
        list: ["K"],
        listed: ["k0"],
        retired: ["w0"],
      },
      {
        name: "one more than listed",
        local: [d("w0", "W", "pending"), d("w1", "W", "pending"), d("k0", "K", "pending")],
        list: ["W", "K"],
        listed: ["w0", "k0"],
        retired: ["w1"],
      },
      {
        name: "the reviewed one stays listed",
        local: [d("w0", "W", "pending"), d("w1", "W"), d("w2", "W", "pending")],
        list: ["W"],
        listed: ["w1"],
        retired: ["w0", "w2"],
      },
      {
        name: "all of them, for an empty list",
        local: [d("w0", "W", "pending"), d("k0", "K")],
        list: [],
        listed: [],
        retired: ["k0", "w0"],
      },
    ])("retires the surplus unchanged: $name", ({ local, list, listed, retired }) => {
      const machines = createMachines();
      setDecisions(machines.a, machines, local, list, OLD);
      // The file holds a decision of its own, so there is something to place.
      setDecisions(machines.b, machines, [d("f0", "F", "pending")], list, OLD);
      const input = fileOf(machines, "b", "merge");
      const ids = local.map((decision) => decision.id);
      const before = contents(machines.a, ids);

      const preview = machines.a.previewProjectDataImport(input);
      expect(preview.replacedLocal).toEqual({ session_decisions: retired.length });
      expect(preview.writesData).toBe(true);
      const result = importThrough(path, machines.a, input.bundle, { strategy: "merge" });

      expect(result.replacedLocal).toEqual(preview.replacedLocal);
      expect(result.changed).toBe(true);
      expect(layout(machines.a, machines.sessionId).map((decision) => decision.id)).toEqual(listed);
      expect(retiredIds(machines.a, machines.sessionId)).toEqual(retired);
      expect(contents(machines.a, ids)).toEqual(before);
      expect(importThrough(path, machines.a, input.bundle, { strategy: "merge" }).changed).toBe(false);
    });

    it("keeps a retired decision through later imports that leave the local list", () => {
      const machines = createMachines();
      setDecisions(machines.a, machines, [d("w0", "W", "pending"), d("k0", "K", "pending")], ["K"], OLD);
      setDecisions(machines.b, machines, [d("f0", "F", "pending")], ["K"], OLD);
      importThrough(path, machines.a, fileOf(machines, "b", "merge").bundle, { strategy: "merge" });

      setDecisions(machines.b, machines, [d("f1", "F")], ["K"], OLD);
      importThrough(path, machines.a, fileOf(machines, "b", "merge").bundle, { strategy: "merge" });

      expect(retiredIds(machines.a, machines.sessionId)).toEqual(["f1", "w0"]);
      expect(layout(machines.a, machines.sessionId).map((decision) => decision.id)).toEqual(["k0"]);
    });
  });

  it("keeps today's conflicts when neither side matches the summary, and removes nothing for an empty file set", () => {
    const neither = createMachines();
    setDecisions(neither.a, neither, staleLocal, ["M0", "M1", "S2", "S3"], OLD);
    setDecisions(neither.b, neither, rewritten, ["M0", "M1", "S2", "S3"], OLD);
    const preview = neither.a.previewProjectDataImport(fileOf(neither, "b", "merge"));
    expect(preview.conflicts.session_decisions).toBe(2);
    expect(preview.replacedLocal).toEqual({});

    const freeSlot = createMachines();
    setDecisions(freeSlot.a, freeSlot, staleLocal.slice(0, 2), ["S0", "S1", "S2", "S3"], OLD);
    setDecisions(freeSlot.b, freeSlot, [...rewritten.slice(0, 3)], ["S0", "S1", "S2", "S3"], OLD);
    const freePreview = freeSlot.a.previewProjectDataImport(fileOf(freeSlot, "b", "merge"));
    expect(freePreview.additions.session_decisions).toBe(1);
    expect(freePreview.conflicts.session_decisions).toBe(2);

    const empty = staleMachines();
    setDecisions(empty.b, empty, [], texts(rewritten), OLD);
    const emptyPreview = empty.a.previewProjectDataImport(fileOf(empty, "b", "merge"));
    expect(emptyPreview.replacedLocal).toEqual({});
    // Only one side lists rows, so a person is asked about the Session, and nothing is written while nobody answers.
    const joined = importChoosing(empty.a, fileOf(empty, "b", "merge"));
    expect(total(joined.additions) + total(joined.updates)).toBe(0);
    expect(importChoosing(empty.a, fileOf(empty, "b", "merge")).changed).toBe(false);
    expect(layout(empty.a, empty.sessionId)).toHaveLength(4);
  });

  it("takes a redacted imported text as the list and retires the reviewed row it replaces", () => {
    const machines = newerMachines([d("w0", "W0")], [d("m0", "Use gh" + "p_abcdefghijklmnopqrstuvwxyz0123456789")]);
    const input = fileOf(machines, "b", "newer-wins");

    const preview = machines.a.previewProjectDataImport(input);
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.replacedLocal).toEqual({ session_decisions: 1 });
    machines.a.importProjectData(input);
    expect(input.bundle.tables.session_decisions[0]?.text).toContain("[REDACTED:");
    const after = layout(machines.a, machines.sessionId);
    expect(after.map((decision) => decision.id)).toEqual(["m0"]);
    expect(after[0]?.text).toContain("[REDACTED:");
    expect(retiredIds(machines.a, machines.sessionId)).toEqual(["w0"]);
  });

  it("keeps a stale file's rows, shared ids included, when the sets differ in length", () => {
    const machines = createMachines();
    setDecisions(machines.a, machines, [d("w0", "W0"), d("w1", "W1"), d("x2", "X2")], ["M0", "X2"], OLD);
    setDecisions(machines.b, machines, [d("m0", "M0"), d("x2", "X2")], ["M0", "X2"], OLD);

    for (const [target, from] of [
      [machines.b, "a"],
      [machines.a, "b"],
    ] as const) {
      const preview = target.previewProjectDataImport(fileOf(machines, from, "merge"));
      expect(total(preview.conflicts)).toBe(0);
    }
    const intoB = machines.b.importProjectData(fileOf(machines, "a", "merge"));
    expect(intoB.changed).toBe(true);
    const intoA = machines.a.importProjectData(fileOf(machines, "b", "merge"));
    expect(intoA.replacedLocal).toEqual({ session_decisions: 2 });
    expect(layout(machines.a, machines.sessionId)).toEqual(layout(machines.b, machines.sessionId));
    expect(retiredIds(machines.a, machines.sessionId)).toEqual(retiredIds(machines.b, machines.sessionId));
    expectConverged(machines, "a");
  });

  it("takes the reviewed rows over pending ones across a position gap", () => {
    const machines = createMachines();
    setDecisions(machines.a, machines, [d("la", "A", "pending"), d("lq", "Q", "pending")], ["A", "Q"], OLD);
    run(machines.a, "UPDATE session_decisions SET position = 2 WHERE id = 'lq'");
    setDecisions(machines.b, machines, [d("ia", "A"), d("iq", "Q")], ["A", "Q"], OLD);

    const result = importChoosing(machines.a, fileOf(machines, "b", "merge"));

    expect(result.replacedLocal).toEqual({ session_decisions: 2 });
    expect(layout(machines.a, machines.sessionId)).toEqual([
      { id: "ia", text: "A", position: 0 },
      { id: "iq", text: "Q", position: 1 },
    ]);
    expectConverged(machines, "a");
  });

  it("leaves the local rows alone when an imported id belongs to another Session", () => {
    const machines = newerMachines([d("w0", "W0"), d("w1", "W1")], [d("m0", "M0")]);
    const other = machines.a.finalizeSession({
      projectRoot: machines.a.listProjects()[0]?.rootPath ?? "",
      idempotencyKey: "other-session",
      title: "Other session",
      summary: "Holds the id.",
      completedAt: OLD,
    });
    if (other.outcome !== "finalized") throw new Error("The Session must be accepted.");
    insert(
      machines.a,
      "session_decisions",
      row("session_decisions", {
        id: "m0",
        session_id: other.session.id,
        project_id: machines.projectId,
        position: 0,
        text: "Elsewhere",
        origin: "agent_autonomous",
        review_status: "confirmed",
      }),
    );
    const input = fileOf(machines, "b", "newer-wins");

    const preview = machines.a.previewProjectDataImport(input);
    expect(preview.replacedLocal).toEqual({});
    machines.a.importProjectData(input);
    expect(texts(layout(machines.a, machines.sessionId))).toEqual(["W0", "W1"]);
  });

  it("behaves the same for a streamed file whose long values are spilled", () => {
    const machines = staleMachines();
    const directory = mkdtempSync(join(tmpdir(), "wi-decision-sets-spill-"));
    tempDirs.push(directory);
    const streamed = readProjectDataImportBytes(Buffer.from(JSON.stringify(fileOf(machines, "b", "merge"))), {
      envelope: "request",
      spillPath: join(directory, "import.spill"),
    });
    try {
      const preview = machines.a.previewProjectDataImport(streamed);
      expect(preview.replacedLocal).toEqual({ session_decisions: 2 });
      expect(total(preview.conflicts)).toBe(0);
      machines.a.importProjectData(streamed);
    } finally {
      streamed.dispose();
    }
    expect(layout(machines.a, machines.sessionId)).toEqual(layout(machines.b, machines.sessionId));
  });

  it("reports the same counts in the preview, the result and the audit", () => {
    const machines = staleMachines();
    const input = fileOf(machines, "b", "merge");
    const preview = machines.a.previewProjectDataImport(input);

    const result = machines.a.importProjectData(input);

    expect(result.replacedLocal).toEqual(preview.replacedLocal);
    expect(result.additions).toEqual(preview.additions);
    expect(result.skipped).toEqual(preview.skipped);
    const [audit] = read<{ remapped_paths_json: string }>(
      machines.a,
      "SELECT remapped_paths_json FROM project_data_import_audits",
    );
    expect(JSON.parse(audit?.remapped_paths_json ?? "{}")).toMatchObject({ replacedLocal: { session_decisions: 2 } });
  });

  it("replans when the data changes between planning and the write lock", () => {
    const machines = staleMachines();
    const input = fileOf(machines, "b", "merge");
    const exec = DatabaseSync.prototype.exec;
    let injected = false;
    vi.spyOn(DatabaseSync.prototype, "exec").mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql === "BEGIN IMMEDIATE" && !injected) {
        injected = true;
        run(machines.a, "DELETE FROM session_decisions WHERE id = 'w1'");
      }
      return exec.call(this, sql);
    });

    // The Session lists one row fewer now, which the first plan had not asked about.
    expect(() => machines.a.importProjectData(input)).toThrow(
      expect.objectContaining({ code: "import_choices_required" }),
    );
    expect(layout(machines.a, machines.sessionId).map(({ id }) => id)).toEqual(["w0", "x2", "x3"]);
    const result = importChoosing(machines.a, input);

    expect(result.replacedLocal).toEqual({ session_decisions: 1 });
    expect(layout(machines.a, machines.sessionId)).toEqual(layout(machines.b, machines.sessionId));
  });
  describe("decisions both machines hold that differ only in content follow their Session", () => {
    const origins = (store: WorkIntelligenceStore, sessionId: string) =>
      read<{ origin: string }>(
        store,
        "SELECT origin FROM session_decisions WHERE session_id = ? ORDER BY position",
        sessionId,
      ).map((decision) => decision.origin);

    /** The same decisions on both machines; only the origin differs, and one side's Session is newer. */
    function originMachines(localNewer: boolean): Machines {
      const machines = createMachines();
      const same = [d("o0", "O0"), d("o1", "O1")];
      setDecisions(machines.a, machines, same, texts(same), localNewer ? NEWER : OLD);
      setDecisions(machines.b, machines, same, texts(same), localNewer ? OLD : NEWER);
      run(machines.a, "UPDATE session_decisions SET origin = 'user_requested' WHERE id = 'o0'");
      run(machines.b, "UPDATE session_decisions SET origin = 'unspecified' WHERE session_id = ?", machines.sessionId);
      return machines;
    }

    /** Runs the same input as an object and as a file read back through the streaming reader. */
    function inputs(machines: Machines, strategy: ProjectDataImportStrategy) {
      const directory = mkdtempSync(join(tmpdir(), "wi-decision-origin-"));
      tempDirs.push(directory);
      const path = join(directory, "import.json");
      const input = fileOf(machines, "b", strategy);
      writeFileSync(path, JSON.stringify(input));
      return {
        object: () => ({ input, dispose: () => undefined }),
        file: () => {
          const validated = readProjectDataImportFile(path, {
            envelope: "request",
            spillPath: join(directory, "import.spill"),
          });
          return { input: validated, dispose: () => validated.dispose() };
        },
      };
    }

    for (const path of ["object", "file"] as const) {
      it(`keeps the local decisions without a conflict when the local Session is newer (${path})`, () => {
        const machines = originMachines(true);
        const { input, dispose } = inputs(machines, "merge")[path]();
        try {
          const preview = machines.a.previewProjectDataImport(input);
          expect(total(preview.conflicts)).toBe(0);
          expect(preview.keptLocal.session_decisions).toBe(2);
          // Who made a decision is part of what its Session says.
          expect(preview.keptLocal.sessions).toBe(1);
          machines.a.importProjectData(input);
        } finally {
          dispose();
        }
        expect(origins(machines.a, machines.sessionId)).toEqual(["user_requested", "agent_autonomous"]);
      });

      it(`updates the decisions from the import without a conflict when the imported Session is newer (${path})`, () => {
        const machines = originMachines(false);
        const { input, dispose } = inputs(machines, "newer-wins")[path]();
        try {
          const preview = machines.a.previewProjectDataImport(input);
          expect(total(preview.conflicts)).toBe(0);
          expect(preview.updates.sessions).toBe(1);
          expect(preview.updates.session_decisions).toBe(2);
          machines.a.importProjectData(input);
        } finally {
          dispose();
        }
        expect(origins(machines.a, machines.sessionId)).toEqual(["unspecified", "unspecified"]);
        expect(total(machines.a.previewProjectDataImport(fileOf(machines, "b", "newer-wins")).conflicts)).toBe(0);
      });

      it(`keeps the local decisions when the newer local Session also added a decision (${path})`, () => {
        const machines = createMachines();
        const local = [d("o0", "O0"), d("o1", "O1"), d("o2", "O2", "pending")];
        const other = [d("o0", "O0"), d("o1", "O1")];
        setDecisions(machines.a, machines, local, texts(local), NEWER);
        setDecisions(machines.b, machines, other, texts(other), OLD);
        run(machines.a, "UPDATE session_decisions SET origin = 'unspecified' WHERE id IN ('o0', 'o1')");
        run(machines.b, "UPDATE session_decisions SET origin = 'user_requested' WHERE id = 'o0'");
        const { input, dispose } = inputs(machines, "newer-wins")[path]();
        try {
          const preview = machines.a.previewProjectDataImport(input);
          expect(total(preview.conflicts)).toBe(0);
          expect(preview.keptLocal.sessions).toBe(1);
          machines.a.importProjectData(input);
        } finally {
          dispose();
        }
        expect(origins(machines.a, machines.sessionId)).toEqual(["unspecified", "unspecified", "agent_autonomous"]);
      });

      it(`takes the imported decisions when the newer imported Session also added a decision (${path})`, () => {
        const machines = createMachines();
        const local = [d("o0", "O0"), d("o1", "O1")];
        const other = [d("o0", "O0"), d("o1", "O1"), d("o2", "O2", "pending")];
        setDecisions(machines.a, machines, local, texts(local), OLD);
        setDecisions(machines.b, machines, other, texts(other), NEWER);
        run(machines.a, "UPDATE session_decisions SET origin = 'user_requested' WHERE id = 'o0'");
        run(machines.b, "UPDATE session_decisions SET origin = 'unspecified' WHERE id IN ('o0', 'o1')");
        const { input, dispose } = inputs(machines, "newer-wins")[path]();
        try {
          const preview = machines.a.previewProjectDataImport(input);
          expect(total(preview.conflicts)).toBe(0);
          expect(preview.updates.sessions).toBe(1);
          machines.a.importProjectData(input);
        } finally {
          dispose();
        }
        expect(origins(machines.a, machines.sessionId)).toEqual(["unspecified", "unspecified", "agent_autonomous"]);
      });

      it(`keeps a local decision reviewed later and lists it when the imported Session is newer (${path})`, () => {
        const machines = originMachines(false);
        run(
          machines.a,
          "UPDATE session_decisions SET review_status = 'rejected', reviewed_at = ?, reviewed_by = 'user' WHERE id = 'o1'",
          "2099-01-01T00:00:00.000Z",
        );
        const { input, dispose } = inputs(machines, "newer-wins")[path]();
        try {
          const preview = machines.a.previewProjectDataImport(input);
          // The list was changed there and the review here.
          expect(preview.conflictDetails).toEqual([]);
          expect(preview.updates.session_decisions).toBe(1);
          expect(importChoosing(machines.a, input).asked).toMatchObject([
            { table: "session_decisions", id: "o1", origin: "both_changed", newer: "local" },
          ]);
        } finally {
          dispose();
        }
        expect(
          read<{ origin: string; review_status: string }>(
            machines.a,
            "SELECT origin, review_status FROM session_decisions WHERE session_id = ? ORDER BY position",
            machines.sessionId,
          ),
        ).toEqual([
          { origin: "unspecified", review_status: "confirmed" },
          { origin: "agent_autonomous", review_status: "rejected" },
        ]);
      });
    }
  });
});
