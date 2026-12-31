// The first page of a Session's links, a Knowledge's changes and a report's adjustments says how many all pages hold.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import type { Completeness } from "../../packages/core/src/index.js";
import { seedReportPresentation } from "../helpers/report-presentation-fixture.js";
import { at, copyRows, fixture, seedKnowledge, type Fixture } from "../helpers/repro-fixture.js";

interface Listed {
  items: unknown[];
  total?: number;
  completeness: Completeness;
}

interface List {
  /** As the page of the record itself gives it. */
  first: () => Listed;
  next: (cursor: string) => Listed;
  /** SQL that takes one item off the list, written by another connection. */
  removeOne: string;
}

function listed(answer: object): Listed {
  if (!("items" in answer)) throw new Error(JSON.stringify(answer));
  return answer as Listed;
}

/** `count` links of a Session, one to a voided Session; two more to a paused project and one removed. */
function links(f: Fixture, count: number): List {
  const [owner, paused] = [f.project("orchard"), f.project("harbour")];
  const sessionId = f.finalize(owner, "hub", { completedAt: at(0), files: [] });
  const addSession = copyRows(f.db, "sessions", f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId)!);
  const addLink = copyRows(f.db, "session_links", {
    id: "",
    session_id: "",
    related_session_id: "",
    relation: "continues",
    source: "agent",
    created_at: at(1),
  });
  const link = (id: string, projectId: string) => {
    addSession({ id, idempotency_key: id, project_id: projectId });
    const made = id.endsWith("3");
    addLink({ id: `l-${id}`, session_id: made ? sessionId : id, related_session_id: made ? id : sessionId });
  };
  for (const id of ["p-0", "p-3"]) link(id, paused.id);
  link("gone", owner.id);
  for (let index = 0; index < count; index += 1) link(`s-${index}`, owner.id);
  f.db.prepare("UPDATE session_links SET removed_at = ?, changed_at = ? WHERE id = 'l-gone'").run(at(2), at(2));
  f.db.prepare("UPDATE sessions SET voided_at = ?, void_reason = 'Synthetic' WHERE id = 's-1'").run(at(2));
  f.store.updateProject(paused.id, { status: "paused" });
  return {
    first: () => f.store.getSessionDetail(sessionId)!.links,
    next: (cursor) => listed(f.store.listSessionLinks({ sessionId, cursor })),
    removeOne: "DELETE FROM session_links WHERE id = 'l-s-0'",
  };
}

/** `count` changes of one Knowledge, two of each instant, and three of another. */
function changes(view: "full" | "changes") {
  return (f: Fixture, count: number): List => {
    const { owner } = seedKnowledge(f, 2, false);
    f.db.exec("DELETE FROM knowledge_audit");
    const audit = copyRows(f.db, "knowledge_audit", {
      id: "",
      knowledge_id: "rk-0",
      project_id: owner.id,
      action: "updated",
      before_json: "{}",
      after_json: "{}",
      changed_fields_json: "[]",
      occurred_at: "",
      sequence: 0,
    });
    for (let index = 0; index < count; index += 1) audit({ id: `a-${index}`, occurred_at: at(Math.floor(index / 2)) });
    for (let index = 0; index < 3; index += 1) audit({ id: `b-${index}`, knowledge_id: "rk-1", occurred_at: at(9) });
    const read = (cursor?: string) =>
      f.store.getKnowledgeHistory({ knowledgeId: "rk-0", projectRoot: owner.root, view, cursor });
    return {
      first: () => {
        const answer = read();
        if (answer.outcome === "knowledge_history") return answer.history;
        if (answer.outcome === "knowledge_changes") return answer.changes;
        throw new Error(answer.outcome);
      },
      next: (cursor) => {
        const answer = read(cursor);
        return listed(answer.outcome === "knowledge_changes" ? answer.changes : answer);
      },
      removeOne: "DELETE FROM knowledge_audit WHERE id = 'a-0'",
    };
  };
}

/** `count` saved adjustments of one report, and three of another version of it. */
function adjustments(f: Fixture, count: number): List {
  const { summary } = seedReportPresentation(f.store, f.project("orchard").root);
  copyRows(f.db, "report_summaries", f.db.prepare("SELECT * FROM report_summaries").get()!)({ id: "other" });
  const save = copyRows(f.db, "report_presentations", {
    id: "",
    summary_id: summary.id,
    revision: 0,
    state_json: '{"pinned":[],"hidden":[],"overrides":[]}',
    actor: "web",
    created_at: at(1),
  });
  for (let index = 1; index <= count; index += 1) save({ id: `r-${index}`, revision: index });
  for (let index = 1; index <= 3; index += 1) save({ id: `o-${index}`, summary_id: "other", revision: index });
  return {
    first: () => f.store.getReportPresentation(summary.id).history,
    next: (cursor) => listed(f.store.listReportPresentationHistory({ summaryId: summary.id, cursor })),
    removeOne: "DELETE FROM report_presentations WHERE id = 'r-1'",
  };
}

describe.each([
  ["the links of a Session", 50, links],
  ["the changes of a Knowledge", 100, changes("full")],
  ["the changes an Agent reads", 100, changes("changes")],
  ["the adjustments of a report", 20, adjustments],
] as const)("%s", (_, limit, seed) => {
  it("say how many there are: none, up to the page, and past it", () => {
    for (const count of [0, limit - 1, limit, limit + 1, limit + 3]) {
      const page = seed(fixture(), count).first();
      expect([page.items.length, page.total, page.completeness.state]).toEqual([
        Math.min(count, limit),
        count,
        count > limit ? "partial" : "complete",
      ]);
    }
  });

  it("say it on the first page alone, and all pages hold as many", () => {
    const { first, next } = seed(fixture(), limit + 3);
    const { items, total, completeness } = first();
    const rest = next((completeness as { nextCursor: string }).nextCursor);
    expect(items.length + rest.items.length).toBe(total);
    expect(rest).not.toHaveProperty("total");
  });

  it("count in the snapshot that is listed", () => {
    const f = fixture({ onDisk: true });
    const { first, removeOne } = seed(f, limit + 3);
    first();
    const other = new DatabaseSync(f.db.location()!);
    const prepare = f.db.prepare.bind(f.db);
    let removed = 0;
    const spy = vi.spyOn(f.db, "prepare").mockImplementation((sql) => {
      if (/^SELECT COUNT\(\*\) AS total|^SELECT \(SELECT COUNT/.test(sql) && removed === 0)
        removed = Number(other.prepare(removeOne).run().changes);
      return prepare(sql);
    });
    const { total } = first();
    spy.mockRestore();
    other.close();
    expect([removed, total, first().total]).toEqual([1, limit + 3, limit + 2]);
  });
});
