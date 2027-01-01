import type { Completeness } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { describe, expect, it } from "vitest";
import { copyRows, fixture, seedKnowledge } from "../helpers/repro-fixture.js";
import { capture, expectBoundedPlan } from "../helpers/query-plan.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";

const ID = "rk-0";

function seeded(audits: number, feedback: number, options: { sequenced?: boolean; reversedEvery?: number } = {}) {
  const f = fixture();
  const { owner } = seedKnowledge(f, 2, false);
  const projectId = (f.db.prepare("SELECT project_id FROM knowledge WHERE id = ?").get(ID) as { project_id: string })
    .project_id;
  const audit = copyRows(f.db, "knowledge_audit", {
    id: "",
    knowledge_id: ID,
    project_id: projectId,
    action: "updated",
    before_json: "{}",
    after_json: "{}",
    changed_fields_json: "[]",
    occurred_at: "",
    sequence: 0,
  });
  const confirm = copyRows(f.db, "knowledge_feedback", {
    id: "",
    knowledge_id: ID,
    project_id: projectId,
    session_id: null,
    kind: "manual_confirm",
    occurred_at: "",
    reversed_at: null,
  });
  // Two person's reports of one record never share a time, so each tie is a person's report and a Session's.
  f.finalize(owner, "reporter", { completedAt: "2026-02-01T00:00:00.000Z", files: [] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE idempotency_key = 'reporter'").get()!;
  const reporter = copyRows(f.db, "sessions", template);
  f.db.exec("BEGIN");
  // Every two rows share its timestamp with the next, so the sequence (or, at 0, the ID) decides the order inside a tie.
  const stamp = (index: number) => new Date(Date.UTC(2026, 1, 1) + Math.floor(index / 2) * 1000).toISOString();
  for (let index = 0; index < audits; index += 1)
    audit({
      id: `au-${String(index).padStart(5, "0")}`,
      occurred_at: stamp(index),
      sequence: options.sequenced ? index + 2 : 0,
    });
  for (let index = 0; index < feedback; index += 1) {
    if (index % 2) reporter({ id: `fs-${index}`, idempotency_key: `fs-${index}` });
    confirm({
      ...(index % 2 ? { session_id: `fs-${index}`, kind: "applied" } : { session_id: null, kind: "manual_confirm" }),
      id: `fb-${String(index).padStart(5, "0")}`,
      occurred_at: stamp(index),
      reversed_at: options.reversedEvery && index % options.reversedEvery === 0 ? stamp(index + 1) : null,
    });
  }
  f.db.exec("COMMIT");
  return { f, root: owner.root };
}

type HistoryResult = ReturnType<WorkIntelligenceStore["getKnowledgeHistory"]>;

function nextOf(completeness: Completeness): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function first(f: ReturnType<typeof fixture>, root: string, limit: number) {
  const result = f.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: ID, limit });
  if (result.outcome !== "knowledge_history") throw new Error(`Expected history: ${result.outcome}`);
  return result;
}

function walkList(
  f: ReturnType<typeof fixture>,
  root: string,
  list: "history" | "feedback",
  limit: number,
): { ids: string[]; pages: number; sizes: number[] } {
  const opening = first(f, root, limit)[list];
  const ids = opening.items.map((item) => item.id);
  const sizes = [opening.items.length];
  let cursor = nextOf(opening.completeness);
  while (cursor) {
    const page: HistoryResult = f.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: ID, limit, cursor });
    if (page.outcome !== "knowledge_history_page" || page.list !== list) throw new Error(`Expected a ${list} page.`);
    ids.push(...page.items.map((item) => item.id));
    sizes.push(page.items.length);
    cursor = nextOf(page.completeness);
  }
  return { ids, pages: sizes.length, sizes };
}

const expected = (prefix: string, count: number, keep: (index: number) => boolean = () => true) =>
  Array.from({ length: count }, (_, index) => index)
    .filter(keep)
    .map((index) => `${prefix}-${String(index).padStart(5, "0")}`)
    .reverse();

describe("Knowledge history cursors (knowledge.auditHistory, knowledge.feedbackHistory)", () => {
  it("walks every audit and feedback row once, newest first, each list on its own cursor", () => {
    const { f, root } = seeded(450, 301);
    const audits = walkList(f, root, "history", 200);
    const feedback = walkList(f, root, "feedback", 100);
    expect(audits.ids).toEqual(expected("au", 450));
    expect(new Set(audits.ids).size).toBe(audits.ids.length);
    expect(audits.pages).toBe(3);
    expect(feedback.ids).toEqual(expected("fb", 301));
    expect(feedback.pages).toBe(4);
  });

  it("orders audit rows of one millisecond by sequence before the ID", () => {
    const { f, root } = seeded(6, 0, { sequenced: true });
    // Reverse the IDs inside each tie, so only the sequence can keep insertion order.
    f.db.exec("UPDATE knowledge_audit SET id = 'z' || id WHERE id IN ('au-00000', 'au-00002', 'au-00004')");
    const ids = walkList(f, root, "history", 2).ids.filter((id) => id.includes("au-"));
    expect(ids).toEqual(["au-00005", "zau-00004", "au-00003", "zau-00002", "au-00001", "zau-00000"]);
  });

  it("orders audit rows of one millisecond by arrival here (walk_seq) when they carry sequence 0 from a format-1 import", () => {
    const { f, root } = seeded(6, 0);
    f.db.exec("UPDATE knowledge_audit SET id = 'z' || id WHERE id IN ('au-00000', 'au-00002', 'au-00004')");
    const ids = walkList(f, root, "history", 2).ids.filter((id) => id.includes("au-"));
    // The IDs no longer decide: the rows keep the order they were written in.
    expect(ids).toEqual(["au-00005", "zau-00004", "au-00003", "zau-00002", "au-00001", "zau-00000"]);
  });

  it("lists withdrawn feedback too, inside the keyset query, so no page comes back short", () => {
    const { f, root } = seeded(0, 300, { reversedEvery: 3 });
    const feedback = walkList(f, root, "feedback", 50);
    expect(feedback.ids).toEqual(expected("fb", 300));
    expect(feedback.sizes).toEqual([50, 50, 50, 50, 50, 50]);
  });

  it.each([1, 50, 500])(
    "tells how many reports there are, withdrawn ones too, with the first page only (%i)",
    (count) => {
      const { f, root } = seeded(0, count, { reversedEvery: 3 });
      const { value: opening, totals } = withReadProbe(f.db, () => first(f, root, 100));
      const listed = Math.min(count, 100);
      expect([opening.feedback.total, opening.feedback.items.length]).toEqual([count, listed]);
      const counting = [...totals.bySql].filter(([sql]) =>
        /^SELECT COUNT\(\*\) AS total FROM knowledge_feedback/.test(sql),
      );
      // A page that holds every report is its own count.
      expect(counting.map(([, read]) => read.unboundedSteps)).toEqual(count > listed ? [[]] : []);
      const cursor = nextOf(opening.feedback.completeness);
      if (!cursor) return;
      const next = f.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: ID, limit: 100, cursor });
      expect(next).toMatchObject({ outcome: "knowledge_history_page", list: "feedback" });
      expect(next).not.toHaveProperty("total");
    },
  );

  it.each([0, 1, 2, 5])(
    "reads limit + 1 feedback rows per page whatever the withdrawn count (reversedEvery %i)",
    (reversedEvery) => {
      const { f, root } = seeded(0, 300, { reversedEvery });
      const probed = withReadProbe(f.db, () => first(f, root, 50));
      const feedbackReads = [...probed.totals.bySql].filter(([sql]) => /^SELECT f\.id, f\.kind/.test(sql));
      expect(feedbackReads.reduce((sum, [, read]) => sum + read.rows, 0)).toBe(51);
      expect(feedbackReads.flatMap(([, read]) => read.unboundedSteps)).toEqual([]);
    },
  );

  it.each([1, 5, 6, 7, 39, 40, 41, 200])(
    "counts the reports as the record read by itself does, on one walk of them (limit %i)",
    (limit) => {
      const f = fixture();
      const { owner } = seedKnowledge(f, 1, false);
      const session = (index: number) =>
        f.finalize(owner, `said-${index}`, {
          completedAt: new Date(Date.UTC(2026, 2, 1 + ((index * 7) % 13))).toISOString(),
          files: [],
        });
      const report = copyRows(f.db, "knowledge_feedback", {
        ...f.db.prepare("SELECT id AS knowledge_id, project_id FROM knowledge WHERE id = ?").get(ID)!,
        id: "",
        session_id: null,
        kind: "",
        occurred_at: "",
        reversed_at: null,
      });
      let reports = 0;
      const add = (index: number, said: string | null, kind: string) =>
        report({
          id: `r-${(reports += 1)}`,
          session_id: said,
          kind,
          occurred_at: new Date(Date.UTC(2026, 3, 1, 0, 0, index)).toISOString(),
          reversed_at: index % 9 === 4 ? "2026-05-01T00:00:00.000Z" : null,
        });
      for (let index = 0; index < 36; index += 1) {
        const said = index % 6 === 0 ? null : session(index);
        const kind = index % 4 === 1 ? "contradicted" : "applied";
        add(index, said, said ? kind : "manual_confirm");
        // One Session that says both counts for neither.
        if (said && index % 8 === 5) add(index, said, kind === "applied" ? "contradicted" : "applied");
        if (index % 7 === 3) f.db.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(said);
      }
      const { value: opening, totals } = withReadProbe(f.db, () => first(f, owner.root, limit));
      const alone = f.store.getKnowledgeHistory({ projectRoot: owner.root, knowledgeId: ID, view: "current" });
      if (alone.outcome !== "knowledge_current") throw new Error(`Expected the record: ${alone.outcome}`);
      expect(reports).toBe(40);
      expect(alone.knowledge.evidence).toMatchObject({ confirmed: 22, contradicted: 4 });
      expect(opening.knowledge).toEqual(alone.knowledge);
      const counting = [...totals.bySql.keys()].filter((sql) => / AS (older|totals)\b/.test(sql));
      expect(counting).toHaveLength(limit < reports ? 1 : 0);
    },
  );

  it("counts a report once when the page ends among those of its time", () => {
    const { f, root } = seeded(1, 9);
    const evidence = Array.from({ length: 9 }, (_, index) => first(f, root, index + 1).knowledge.evidence?.confirmed);
    expect(evidence).toEqual(Array(9).fill(9));
  });

  it("refuses a cursor of another record or a malformed one", () => {
    const { f, root } = seeded(150, 150);
    const cursor = nextOf(first(f, root, 100).history.completeness);
    expect(cursor).toBeDefined();
    expect(f.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: "rk-1", cursor })).toMatchObject({
      outcome: "invalid_cursor",
      reason: "other_query",
    });
    expect(f.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: ID, cursor: "not-a-cursor" })).toMatchObject({
      outcome: "invalid_cursor",
    });
  });

  it("reads each page through its keyset index without sorting", () => {
    const { f, root } = seeded(600, 600, { sequenced: true });
    const opening = first(f, root, 50);
    const historyCursor = nextOf(opening.history.completeness);
    const feedbackCursor = nextOf(opening.feedback.completeness);
    const calls = capture(f.db, /FROM knowledge_(audit|feedback) [af]\b/, () => {
      first(f, root, 50);
      f.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: ID, limit: 50, cursor: historyCursor });
      f.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: ID, limit: 50, cursor: feedbackCursor });
    });
    // The first read pages both lists and counts both, and each cursor reads its own. The trust counts read the feedback from an ID
    // list (`json_each ... CROSS JOIN`), not as a page; read-budgets.test.ts checks them.
    expect(calls).toHaveLength(6);
    for (const call of calls) {
      const index = /^idx_knowledge_(audit_knowledge_occurred|feedback_knowledge_occurred_walk)$/;
      expectBoundedPlan(f.db, call, { index, columns: ["knowledge_id"] });
    }
  });

  const DAMAGED = ["not json", "null", "[1]", '"text"', "7"];
  const SNAPSHOT = '{"title":"Fictional rule","body":"Made up."}';

  function damage(f: ReturnType<typeof fixture>, at: number, column: string, stored: string): void {
    f.db.exec("UPDATE knowledge_audit SET after_json = '{}', before_json = '{}' WHERE id LIKE 'au-%'");
    f.db
      .prepare(
        `UPDATE knowledge_audit SET before_json = ?, after_json = ?, changed_fields_json = '["title"]' WHERE id = ?`,
      )
      .run(SNAPSHOT, SNAPSHOT, `au-0000${at}`);
    f.db.prepare(`UPDATE knowledge_audit SET ${column} = ? WHERE id = ?`).run(stored, `au-0000${at}`);
  }

  // Newest first in pages of 3: row 7 stands inside the first page, 6 ends it, 5 begins the next.
  it.each(DAMAGED.flatMap((stored) => [7, 6, 5].map((at) => [stored, at] as const)))(
    "lists a change whose record reads as %s in its place, row %i, and says that it cannot be read",
    (stored, at) => {
      const { f, root } = seeded(9, 0);
      damage(f, at, "after_json", stored);
      expect(walkList(f, root, "history", 3)).toMatchObject({ ids: expected("au", 9), sizes: [3, 3, 3] });
      const { history } = first(f, root, 200);
      expect(history.total).toBe(9);
      const id = `au-0000${at}`;
      const named = { id, action: "updated", changedFields: ["title"] };
      expect(history.items.filter((item) => item.unreadable)).toEqual([
        { ...named, unreadable: true, knowledgeId: ID, projectId: expect.any(String), occurredAt: expect.any(String) },
      ]);
      const changes = f.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: ID, view: "changes" });
      if (changes.outcome !== "knowledge_changes") throw new Error("Expected the changes");
      expect(changes.changes.total).toBe(9);
      expect(changes.changes.items.filter((item) => item.unreadable)).toEqual([
        { ...named, unreadable: true, occurredAt: expect.any(String) },
      ]);
    },
  );

  it.each(DAMAGED)("leaves out only what stood before when that reads as %s, and says so", (stored) => {
    const { f, root } = seeded(3, 0);
    damage(f, 1, "before_json", stored);
    const changed = f.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: ID, view: "changes" });
    if (changed.outcome !== "knowledge_changes") throw new Error("Expected the changes");
    for (const item of [first(f, root, 200).history.items[1]!, changed.changes.items[1]!]) {
      expect(item).toMatchObject({ id: "au-00001", after: { title: "Fictional rule" } });
      expect(item).not.toHaveProperty("before");
      expect(item.unreadable).toEqual(stored === "null" ? undefined : ["before"]);
    }
  });

  it.each(["not json", "null", "{}", '"title"'])(
    "names no field when the stored names read as %s, and says that they cannot be read",
    (stored) => {
      const { f, root } = seeded(3, 0);
      damage(f, 1, "changed_fields_json", stored);
      const changed = f.store.getKnowledgeHistory({ projectRoot: root, knowledgeId: ID, view: "changes" });
      if (changed.outcome !== "knowledge_changes") throw new Error("Expected the changes");
      expect(first(f, root, 200).history.items[1]).toMatchObject({
        changedFields: [],
        after: { title: "Fictional rule" },
        unreadable: ["changedFields"],
      });
      expect(changed.changes.items[1]).toMatchObject({
        id: "au-00001",
        changedFields: [],
        unreadable: ["changedFields"],
      });
    },
  );
});
