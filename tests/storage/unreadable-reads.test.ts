/*
 * What a read says of a record of which one stored text cannot be read: the record with the name of the part, and a
 * total with how many it lacks. No such part is given as "none", "not reported" or 0.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { reportPresentationMarkdown } from "../../packages/storage/src/report-presentation-export.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { DamagedWorlds, damageCell, type Column, type Damage } from "../helpers/damaged-cell.js";
import { reportWorksWorld } from "../helpers/report-works-fixture.js";
import { presentationOf, summaryOf } from "../helpers/report-summary-fixture.js";

describe("a record of which one part cannot be read", () => {
  let worlds: DamagedWorlds;
  beforeAll(() => {
    worlds = new DamagedWorlds();
  });
  afterAll(() => worlds.close());

  /** A world with the cell of the first row of `column` that holds a value damaged, and the id of that row. */
  function beside(column: Column, damage: Damage = "not JSON") {
    const { user, ids, root } = worlds.open();
    const hit = damageCell(user.databaseHandle, column, damage, "first");
    return { user, ids, root, id: String(hit!.record.id) };
  }

  /** The records of a recall that name a part. */
  function recalled(user: WorkIntelligenceStore, root: string) {
    const answer = user.recall({ projectRoot: root, q: "zebra first", paths: ["src/first.ts"] });
    if (!("hits" in answer)) throw new Error(JSON.stringify(answer));
    return answer.hits.filter(({ unreadable }) => unreadable);
  }

  it("names the work summary in a search, a recall and a file history, which counts it", () => {
    const { user, root, id } = beside("sessions.work_summary_json");
    const found = user.search("first", root);
    if (!Array.isArray(found)) throw new Error(found.outcome);
    expect(found.find(({ session }) => session.id === id)).toMatchObject({ session: { unreadable: ["workSummary"] } });
    expect(recalled(user, root)).toMatchObject([{ id, unreadable: ["workSummary"] }]);
    const history = user.getFileHistory({ projectRoot: root, paths: ["src/first.ts"] });
    if (history.outcome !== "file_history") throw new Error(history.outcome);
    const { recent, totals } = history.files[0]!;
    expect(recent.items.filter(({ unreadable }) => unreadable)).toMatchObject([{ id, unreadable: ["workSummary"] }]);
    expect(totals).toMatchObject({ unreadableSessions: { workSummary: 1 } });
  });

  it("names the tags of a Knowledge that a recall finds", () => {
    const { user, root, id } = beside("knowledge.tags_json");
    expect(recalled(user, root)).toMatchObject([{ id, unreadable: ["tags"] }]);
  });

  it("names a list of files whose entries are no texts, in a recall", () => {
    const { user, root, id } = beside("sessions.changed_files_json", "members of another type");
    expect(recalled(user, root)).toMatchObject([{ id, unreadable: ["changedFiles"] }]);
  });

  it("counts a verification of a file's history apart from those nobody reported, and names it", () => {
    const totalsIn = (user: WorkIntelligenceStore, root: string) => {
      const answer = user.getFileHistory({ projectRoot: root, paths: ["src/first.ts"] });
      if (answer.outcome !== "file_history") throw new Error(answer.outcome);
      return answer.files[0]!;
    };
    const whole = worlds.open();
    const before = totalsIn(whole.user, whole.root).totals;
    const { user, root, id } = beside("sessions.verification_json");
    const { recent, totals } = totalsIn(user, root);
    expect(before).not.toHaveProperty("unreadableSessions");
    expect(totals).toMatchObject({
      verification: { passed: before.verification.passed! - 1 },
      unreadableSessions: { verification: 1 },
    });
    expect(totals.verification.not_supplied).toBe(before.verification.not_supplied);
    expect(recent.items.find((item) => item.id === id)).toMatchObject({ verificationStatus: "unreadable" });
  });

  it("says that a presentation's list of sources cannot be read, and not that there is none", () => {
    const { user, ids } = beside("report_summaries.source_session_ids_json");
    expect(user.getReportPresentation(ids.summary!)).toMatchObject({ sources: [], unreadable: ["sources"] });
    const whole = worlds.open();
    expect(whole.user.getReportPresentation(ids.summary!)).not.toHaveProperty("unreadable");
  });

  it("counts a verification apart from those nobody reported, in the preview of a backfill and a filtered list", () => {
    const before = worlds.open().user.previewMetadataBackfill({});
    const { user, id } = beside("sessions.verification_json");
    const after = user.previewMetadataBackfill({});
    if (before.outcome !== "backfill_preview" || after.outcome !== "backfill_preview") throw new Error(after.outcome);
    expect(after.totals).toMatchObject({
      verificationMissing: before.totals.verificationMissing,
      verificationUnreadable: 1,
    });
    expect(before.totals).not.toHaveProperty("verificationUnreadable");
    expect(after.items.find(({ sessionId }) => sessionId === id)).toMatchObject({ verificationStatus: "unreadable" });
    expect(user.listSessionsByCursor({ verification: "passed" })).toMatchObject({
      unreadableSessions: { verification: 1 },
    });
  });

  it("says how many pages a search could not read, or names the part of one found by its title", () => {
    const { user } = beside("knowledge_pages.sections_json");
    expect(user.searchKnowledgePages({ q: "shut" })).toMatchObject({ items: [], unreadablePages: 1 });
    const byTitle = user.searchKnowledgePages({ q: "gates" });
    expect(byTitle).toMatchObject({ items: [{ unreadable: ["sections"] }] });
    expect(byTitle).not.toHaveProperty("unreadablePages");
  });

  it("names the drawing of a Session and the page list of a finished review", () => {
    const drawn = beside("session_diagrams.source");
    expect(drawn.user.getSessionDetail(drawn.ids.first!)!.diagrams).toMatchObject([{ unreadable: ["source"] }]);
    const { user, id } = beside("agent_review_requests.completion_pages_json");
    const reviews = user.listAgentReviewRequests();
    if (reviews.outcome !== "agent_review_requests") throw new Error(reviews.outcome);
    expect(reviews.requests.find((request) => request.id === id)).toMatchObject({ unreadable: ["knowledgePages"] });
  });

  it.each(["{broken", "[]", "[5,6]", "[3,2,1]", "[1,2,9e15]"])(
    "refuses the context of a report request by name when its calendar is %s",
    (text) => {
      const { user, ids } = worlds.open();
      const update = user.databaseHandle.prepare("UPDATE report_synthesis_requests SET calendar_json = ? WHERE id = ?");
      expect(update.run(text, ids.report!).changes).toBe(1);
      expect(user.getReportSynthesisContext({ requestId: ids.report! })).toMatchObject({
        outcome: "report_synthesis_request_not_ready",
      });
    },
  );
});

describe("a report whose records cannot be read whole", () => {
  const open: Array<ReturnType<typeof reportWorksWorld>> = [];
  afterEach(() => {
    for (const world of open.splice(0)) world.close();
  });

  function week() {
    const world = reportWorksWorld();
    open.push(world);
    const damage = (column: "verification_json" | "changed_files_json", id: string) =>
      world.db.prepare(`UPDATE sessions SET ${column} = '{broken' WHERE id = ?`).run(id);
    return { ...world, damage };
  }

  it("calls no work done whose last verification, or an earlier one, nobody can read", () => {
    const { add, ask, read, damage } = week();
    const [last, waiting, earlier, retried, whole] = [
      add("Last", 8, "passed"),
      add("Open", 8, "passed", { items: ["Paint."] }),
      add("Earlier", 8, "failed"),
      add("Retried", 9, "passed"),
      add("Whole", 9, "passed"),
    ];
    for (const id of [last, waiting, earlier]) damage("verification_json", id);
    const { works } = read(ask(), [[last], [waiting], [earlier, retried], [whole]]);
    expect(works.map(({ state, verification }) => [state, verification])).toEqual([
      ["unknown", "unreadable"],
      ["unknown", "unreadable"],
      ["unknown", "passed"],
      ["done", "passed"],
    ]);
  });

  it("names the files of unfinished work and the verification of what came later, in the export too", () => {
    const { add, ask, blocks, read, damage } = week();
    const [failed, continued] = [add("Failed", 8, "failed"), add("Continued", 9, "passed")];
    damage("changed_files_json", failed);
    const request = ask();
    const later = add("Later", 20, "passed", { continues: continued });
    damage("verification_json", later);
    const ids = [[failed], [continued]];
    const works = read(request, ids);
    expect(works.works).toMatchObject([
      { state: "failed", fileCount: 0, unreadable: ["changedFiles"] },
      { later: [{ sessionId: later, verification: "unreadable" }] },
    ]);
    const markdown = (language: "zh-TW" | "en-US") =>
      reportPresentationMarkdown(summaryOf(blocks(...ids), ids.flat()), presentationOf({ works }), language);
    for (const text of ["驗證紀錄已經損壞，讀不出來", "檔案清單已經損壞，讀不出來"])
      expect(markdown("zh-TW")).toContain(text);
    for (const text of [
      "its verification is damaged and cannot be read",
      "the list of files is damaged and cannot be read",
    ])
      expect(markdown("en-US")).toContain(text);
  });

  it("says in the file which parts of the report itself cannot be read", () => {
    const { add, blocks } = week();
    const id = add("One", 8, "passed");
    const summary = { ...summaryOf(blocks([id]), [id]), unreadable: ["risks" as const] };
    const markdown = (language: "zh-TW" | "en-US") =>
      reportPresentationMarkdown(summary, presentationOf({ unreadable: ["state"] }), language);
    expect(markdown("zh-TW")).toMatch(/有一部分已經損壞，讀不出來：.+、你對這份報告的調整。這不代表原本沒有內容/u);
    expect(markdown("en-US")).toMatch(/is damaged and cannot be read: .+, your changes to this report\./u);
  });
});
