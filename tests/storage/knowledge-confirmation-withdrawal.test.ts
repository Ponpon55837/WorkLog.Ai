import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeRecord, ProjectDataExport } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import type { KnowledgeService } from "../../packages/storage/src/knowledge-service.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

interface Machine {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  root: string;
  projectId: string;
}

interface FeedbackRow {
  id: string;
  kind: string;
  occurred_at: string;
  reversed_at: string | null;
}

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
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

function machine(name: string, projectId?: string): Machine {
  const parent = makeTemporaryDirectory("wi-withdrawal-");
  tempDirs.push(parent);
  const root = join(parent, `${name}-project`);
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  if (projectId) return { store, db, root, projectId };
  const project = store.addProject("Withdrawal fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, db, root, projectId: project.id };
}

function record(m: Machine, title = "Shared rule"): string {
  const recorded = m.store.recordKnowledge(
    {
      projectRoot: m.root,
      idempotencyKey: `record-${title}`,
      kind: "gotcha",
      title,
      body: `${title} body.`,
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
  return recorded.knowledge.id;
}

function confirm(m: Machine, knowledgeId: string): string {
  const at = tick();
  m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, confirm: true }, "agent");
  return at;
}

function withdraw(m: Machine, knowledgeId: string, since: string): boolean {
  tick();
  const service = (m.store as unknown as { knowledgeService: KnowledgeService }).knowledgeService;
  return service.withdrawConfirmation(m.projectId, knowledgeId, since)?.withdrawn ?? false;
}

function feedback(m: Machine, knowledgeId: string): FeedbackRow[] {
  return m.db
    .prepare(
      "SELECT id, kind, occurred_at, reversed_at FROM knowledge_feedback WHERE knowledge_id = ? ORDER BY occurred_at",
    )
    .all(knowledgeId) as unknown as FeedbackRow[];
}

function knowledgeOf(m: Machine, knowledgeId: string): KnowledgeRecord {
  const history = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId });
  if (history.outcome !== "knowledge_history") throw new Error(`Expected history, got ${history.outcome}.`);
  return history.knowledge;
}

function exportOf(m: Machine): ProjectDataExport {
  return m.store.exportProjectData({ projectIds: [m.projectId] });
}

function remap(from: Machine, to: Machine) {
  return [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
}

/** A records and confirms a Knowledge item, B receives it, then A withdraws the confirmation. */
function withdrawnOnA(path: (typeof IMPORT_PATHS)[number] = "bundle") {
  const a = machine("a");
  const knowledgeId = record(a);
  const confirmedAt = confirm(a, knowledgeId);
  const b = machine("b", a.projectId);
  tick();
  importThrough(path, b.store, exportOf(a), { remap: remap(a, b) });
  b.store.updateProject(a.projectId, { status: "tracked" });
  expect(withdraw(a, knowledgeId, confirmedAt)).toBe(true);
  return { a, b, knowledgeId, confirmedAt };
}

describe("withdrawing a Knowledge confirmation", () => {
  it("keeps the row as reversed and counts it for nothing", () => {
    const m = machine("unit");
    const knowledgeId = record(m);
    const confirmedAt = confirm(m, knowledgeId);
    expect(knowledgeOf(m, knowledgeId)).toMatchObject({ lastConfirmedAt: confirmedAt, evidence: { confirmed: 1 } });

    expect(withdraw(m, knowledgeId, confirmedAt)).toBe(true);

    expect(feedback(m, knowledgeId)).toEqual([
      expect.objectContaining({ kind: "manual_confirm", occurred_at: confirmedAt, reversed_at: expect.any(String) }),
    ]);
    const after = knowledgeOf(m, knowledgeId);
    expect(after.lastConfirmedAt).toBeUndefined();
    expect(after.evidence?.confirmed ?? 0).toBe(0);
    const history = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId });
    expect(history.outcome === "knowledge_history" && history.feedback.items).toEqual([
      expect.objectContaining({ kind: "manual_confirm", occurredAt: confirmedAt, reversedAt: expect.any(String) }),
    ]);
  });

  it("lists a withdrawn confirmation in the history with reversedAt while the counts stay valid-only", () => {
    const m = machine("listed");
    const knowledgeId = record(m);
    const first = confirm(m, knowledgeId);
    const second = confirm(m, knowledgeId);
    const third = confirm(m, knowledgeId);
    expect(withdraw(m, knowledgeId, third)).toBe(true);

    const history = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId });
    if (history.outcome !== "knowledge_history") throw new Error(`Expected history, got ${history.outcome}.`);
    expect(history.feedback.items.map((item) => [item.occurredAt, item.reversedAt !== undefined])).toEqual([
      [third, true],
      [second, false],
      [first, false],
    ]);
    expect(history.knowledge.evidence?.confirmed).toBe(2);
  });

  it("pages three feedback rows at limit 2 as 2 + 1, each once, the withdrawn one included", () => {
    const m = machine("paged");
    const knowledgeId = record(m);
    const first = confirm(m, knowledgeId);
    confirm(m, knowledgeId);
    const third = confirm(m, knowledgeId);
    withdraw(m, knowledgeId, third);

    const opening = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId, limit: 2 });
    if (opening.outcome !== "knowledge_history") throw new Error(`Expected history, got ${opening.outcome}.`);
    const cursor = (opening.feedback.completeness as { nextCursor?: string }).nextCursor;
    expect(opening.feedback.items).toHaveLength(2);
    expect(cursor).toBeDefined();
    const next = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId, limit: 2, cursor });
    if (next.outcome !== "knowledge_history_page") throw new Error(`Expected a page, got ${next.outcome}.`);
    const ids = [...opening.feedback.items, ...next.items].map((item) => item.id);
    expect(next.items).toHaveLength(1);
    expect(new Set(ids).size).toBe(3);
    expect(next.items[0]?.occurredAt).toBe(first);
  });

  it("keeps the reversed row next to a later confirmation, which stands", () => {
    const m = machine("again");
    const knowledgeId = record(m);
    const first = confirm(m, knowledgeId);
    withdraw(m, knowledgeId, first);
    const second = confirm(m, knowledgeId);

    expect(feedback(m, knowledgeId).map((row) => [row.occurred_at, row.reversed_at === null])).toEqual([
      [first, false],
      [second, true],
    ]);
    expect(knowledgeOf(m, knowledgeId)).toMatchObject({ lastConfirmedAt: second, evidence: { confirmed: 1 } });
  });

  it("refuses while a later confirmation stands, and a reversed one does not count as confirmed again", () => {
    const m = machine("latest");
    const knowledgeId = record(m);
    const first = confirm(m, knowledgeId);
    const second = confirm(m, knowledgeId);
    expect(withdraw(m, knowledgeId, first)).toBe(false);

    expect(withdraw(m, knowledgeId, second)).toBe(true);
    expect(knowledgeOf(m, knowledgeId).lastConfirmedAt).toBe(first);
    expect(withdraw(m, knowledgeId, first)).toBe(true);
    expect(knowledgeOf(m, knowledgeId).lastConfirmedAt).toBeUndefined();
    expect(feedback(m, knowledgeId).every((row) => row.reversed_at !== null)).toBe(true);
  });
});

describe("a withdrawn confirmation across computers", () => {
  it.each(IMPORT_PATHS)("stays withdrawn on A when B's export still has it (%s path)", (path) => {
    const { a, b, knowledgeId } = withdrawnOnA(path);
    tick();

    importThrough(path, a.store, exportOf(b), { remap: remap(b, a), strategy: "newer-wins" });

    expect(feedback(a, knowledgeId)[0]?.reversed_at).not.toBeNull();
    expect(knowledgeOf(a, knowledgeId).lastConfirmedAt).toBeUndefined();
  });

  it.each(IMPORT_PATHS)("becomes withdrawn on B from A's export (%s path)", (path) => {
    const { a, b, knowledgeId } = withdrawnOnA(path);
    const reversedAt = feedback(a, knowledgeId)[0]?.reversed_at;
    tick();
    const preview = b.store.previewProjectDataImport({
      bundle: exportOf(a),
      remap: remap(a, b),
      strategy: "newer-wins",
    });
    expect(preview.updates.knowledge_feedback).toBe(1);

    importThrough(path, b.store, exportOf(a), { remap: remap(a, b), strategy: "newer-wins" });

    expect(feedback(b, knowledgeId)[0]?.reversed_at).toBe(reversedAt);
    const onB = knowledgeOf(b, knowledgeId);
    expect(onB.lastConfirmedAt).toBeUndefined();
    expect(onB.evidence?.confirmed ?? 0).toBe(0);
  });

  it.each(IMPORT_PATHS)("withdraws on B even when B's Knowledge row is the newer one (%s path)", (path) => {
    const { a, b, knowledgeId } = withdrawnOnA(path);
    tick();
    b.store.updateKnowledge(
      { projectRoot: b.root, knowledgeId, body: "Edited on B after the withdrawal on A." },
      "agent",
    );
    tick();

    importThrough(path, b.store, exportOf(a), { remap: remap(a, b), strategy: "newer-wins" });

    const onB = knowledgeOf(b, knowledgeId);
    expect(onB.body).toBe("Edited on B after the withdrawal on A.");
    expect(onB.lastConfirmedAt).toBeUndefined();
    expect(feedback(b, knowledgeId)[0]?.reversed_at).not.toBeNull();
    const again = b.store.previewProjectDataImport({ bundle: exportOf(a), remap: remap(a, b), strategy: "newer-wins" });
    expect(again.writesData).toBe(false);
  });

  it.each(IMPORT_PATHS)(
    "stays withdrawn on A when B's newer Knowledge row still shows it confirmed (%s path)",
    (path) => {
      const { a, b, knowledgeId } = withdrawnOnA(path);
      tick();
      b.store.updateKnowledge(
        { projectRoot: b.root, knowledgeId, body: "Edited on B after the withdrawal on A." },
        "agent",
      );
      tick();

      importThrough(path, a.store, exportOf(b), { remap: remap(b, a), strategy: "newer-wins" });

      const onA = knowledgeOf(a, knowledgeId);
      expect(onA.body).toBe("Edited on B after the withdrawal on A.");
      expect(onA.lastConfirmedAt).toBeUndefined();
      expect(onA.evidence?.confirmed ?? 0).toBe(0);
    },
  );

  it.each(IMPORT_PATHS)("revives nothing from a file written before this change (%s path)", (path) => {
    const { a, b, knowledgeId } = withdrawnOnA(path);
    const legacy = exportOf(b);
    legacy.formatVersion = 1;
    for (const row of legacy.tables.knowledge_feedback) delete row.reversed_at;
    tick();

    importThrough(path, a.store, legacy, { remap: remap(b, a), strategy: "newer-wins" });

    expect(feedback(a, knowledgeId)[0]?.reversed_at).not.toBeNull();
    expect(knowledgeOf(a, knowledgeId).lastConfirmedAt).toBeUndefined();
  });

  it.each(IMPORT_PATHS)("round-trips a reversed row into a fresh database (%s path)", (path) => {
    const { a, knowledgeId } = withdrawnOnA(path);
    const fresh = machine("fresh", a.projectId);

    importThrough(path, fresh.store, exportOf(a));

    expect(feedback(fresh, knowledgeId)).toEqual(feedback(a, knowledgeId));
  });
});
