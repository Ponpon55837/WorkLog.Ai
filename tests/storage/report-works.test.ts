import { afterEach, describe, expect, it } from "vitest";
import { readReportWorkEdges } from "../../packages/storage/src/query/link-candidates.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { toAgentReportContext } from "../../packages/storage/src/report-agent-view.js";
import { reportWorksWorld, type FixtureStatus } from "../helpers/report-works-fixture.js";

const worlds: Array<ReturnType<typeof reportWorksWorld>> = [];
function world() {
  const created = reportWorksWorld();
  worlds.push(created);
  return created;
}
afterEach(() => {
  for (const created of worlds.splice(0)) created.close();
});

describe("the state of one work", () => {
  it("does not call a work done when an earlier failure has no follow-up (F1)", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "failed"),
      b = add("B", 9, "passed"),
      request = ask();
    expect(read(request, [[a, b]]).works[0]).toMatchObject({ state: "failure_left", leftCount: 1 });
  });

  it("does not count a record that is only related as what came after", () => {
    const { store, add, ask, read } = world();
    const a = add("A", 8, "passed"),
      request = ask(),
      b = add("B", 15, "failed");
    store.linkSessions({ sessionId: b, relatedSessionId: a, relation: "related", linked: true }, "agent");
    expect(read(request, [[a]]).works[0]).toMatchObject({ state: "done", later: [] });
  });

  it("does not give a work the failure of another block, and names where it continues (F2)", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "passed"),
      b = add("B", 9, "failed", { continues: a }),
      request = ask();
    const { works } = read(request, [[a], [b]]);
    expect(works.map((work) => work.state)).toEqual(["done", "failed"]);
    expect(works.map((work) => work.continuedIn)).toEqual([1, undefined]);
  });

  it("never names a Session of another project or of a paused one (F3)", () => {
    const { store, projects, add, ask, read } = world();
    const a = add("A", 8, "failed"),
      request = ask(0);
    add("Title of another project", 15, "passed", { project: 1, continues: a });
    expect(read(request, [[a]]).works[0]).toMatchObject({ state: "failed", later: [] });
    const all = ask();
    expect(read(all, [[a]]).works[0]!.since!.title).toBe("Title of another project");
    store.updateProject(projects[1]!.id, { status: "paused" });
    const paused = read(all, [[a]]);
    expect(paused.works[0]).toMatchObject({ state: "failed", later: [] });
    expect(JSON.stringify(paused)).not.toContain("Title of another project");
  });

  it("never calls a work done while something continues it that the report may not show", () => {
    const { store, projects, add, ask, read } = world();
    const passed = add("A", 8, "passed"),
      request = ask(0);
    const hidden = add("Elsewhere", 15, "failed", { project: 1, continues: passed });
    const result = read(request, [[passed]]);
    expect(result.works[0]).toMatchObject({ state: "unknown", later: [] });
    expect(JSON.stringify(result)).not.toContain(hidden);
    expect(read(request, []).others).toMatchObject([{ state: "unknown" }]);
    // A void continuation that is not shown may be continued by one that is not void.
    store.setSessionVoid({ sessionId: hidden, voided: true, reason: "Fictional" });
    expect(read(request, [[passed]]).works[0]!.state).toBe("unknown");
    const all = ask();
    store.updateProject(projects[1]!.id, { status: "paused" });
    expect(read(all, [[passed]]).works[0]!.state).toBe("unknown");
    // Only done is lowered: a failure still reads as a failure.
    store.updateProject(projects[1]!.id, { status: "tracked" });
    const failed = add("B", 9, "failed");
    add("Also elsewhere", 16, "passed", { project: 1, continues: failed });
    expect(read(ask(0), [[failed]]).works[0]!.state).toBe("failed");
  });

  it("reads a continuation it may not show without the id of the Session that wrote it", () => {
    const { db, projects, add } = world();
    const a = add("A", 8, "passed");
    add("Elsewhere", 9, "passed", { project: 1, continues: a });
    expect(readReportWorkEdges(db, [a], projects[0]!.id, 10)).toEqual([{ parent: a, child: null }]);
  });

  it("tells a record made after the report from one changed after it (F4)", () => {
    const { store, add, ask, read } = world();
    const a = add("A", 8, "passed"),
      b = add("B", 14, "failed", { continues: a }),
      request = ask();
    expect(read(request, [[a]]).works[0]!.later).toEqual([]);
    store.updateSessionVerification(b, { status: "passed" }, "agent");
    const c = add("C", 15, "passed", { continues: b });
    expect(read(request, [[a]]).works[0]!.later).toMatchObject([
      { sessionId: c, when: "new" },
      { sessionId: b, when: "changed" },
    ]);
  });

  it("states what the report saw only where that record has not changed since (F5)", () => {
    const { store, add, ask, read } = world();
    const a = add("A", 8, "failed"),
      request = ask();
    add("B", 15, "passed", { continues: a });
    expect(read(request, [[a]]).works[0]!.since).toEqual({ title: "B", when: "new", then: "failed" });
    store.updateSessionVerification(a, { status: "passed" }, "agent");
    expect(read(request, [[a]]).works[0]!.since).toEqual({ title: "B", when: "new" });
  });

  it("keeps the missing verification beside an open item (F6)", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "not_run", { items: ["Try it"] }),
      request = ask();
    expect(read(request, [[a]]).works[0]).toMatchObject({
      state: "open",
      verification: "not_run",
      openItems: ["Try it"],
    });
  });

  it("is in progress or failed by its newest record, and done with its gaps otherwise", () => {
    const { add, ask, read } = world();
    const states: FixtureStatus[] = ["in_progress", "failed", "partial", "not_run"];
    const before = states.map((status, index) => add(`B${index}`, 9, status === "in_progress" ? "passed" : status));
    const request = ask();
    const later = add("Later", 15, "in_progress", { continues: before[0] });
    const { works } = read(
      request,
      before.map((id) => [id]),
    );
    expect(works.map((work) => [work.state, work.verification])).toEqual([
      ["in_progress", "in_progress"],
      ["failed", "failed"],
      ["done", "partial"],
      ["done", "not_run"],
    ]);
    expect(works[0]!.later).toMatchObject([{ sessionId: later, when: "new" }]);
    expect(works[2]).toMatchObject({ gaps: ["Phone not tried"], gapCount: 1, files: [], fileCount: 0 });
    expect(works[2]!.branch).toBeUndefined();
  });

  it("says where an unfinished work stopped: its branch and first three files", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "failed"),
      request = ask();
    expect(read(request, [[a]]).works[0]).toMatchObject({
      branch: "works-branch",
      files: ["src/a.ts", "src/b.ts", "src/c.ts"],
      fileCount: 4,
      projectName: "Fictional 0",
    });
  });

  it("is unknown when the later records were not all read, and never done (F9)", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "passed"),
      request = ask();
    let at = a;
    for (let index = 0; index < 12; index += 1)
      at = add(`C${index}`, 15, index === 11 ? "failed" : "passed", { continues: at });
    const cut = read(request, [[a]], 5);
    expect(cut.works[0]).toMatchObject({ state: "unknown", laterUnread: true });
    expect(cut.unhandled).toEqual([]);
    expect(read(request, [[a]]).works[0]).toMatchObject({ state: "failed", laterUnread: false });
  });

  it("is not told the chain was read by the report's own size (F20)", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "passed");
    for (let index = 0; index < 20; index += 1) add(`S${index}`, 9, "passed");
    const request = ask();
    let at = a;
    for (let index = 0; index < 12; index += 1)
      at = add(`C${index}`, 15, index === 11 ? "failed" : "passed", { continues: at });
    expect(read(request, [[a]], 5).works[0]).toMatchObject({ state: "unknown", laterUnread: true });
  });

  it("does not call a work done while an earlier record has an open item, nor list it as left (F10)", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "passed", { items: ["Do X"] }),
      b = add("B", 9, "passed", { continues: a }),
      request = ask();
    const result = read(request, [[a, b]]);
    expect(result.unhandled).toEqual([]);
    expect(result.works[0]).toMatchObject({ state: "open", openItems: ["Do X"] });
  });

  it("walks through a voided record without showing it (F11)", () => {
    const { store, add, ask, read } = world();
    const a = add("A", 8, "passed"),
      request = ask();
    const b = add("B", 15, "passed", { continues: a });
    const c = add("C", 16, "failed", { continues: b });
    store.setSessionVoid({ sessionId: b, voided: true, reason: "Fictional" });
    expect(read(request, [[a]]).works[0]).toMatchObject({ state: "failed", later: [{ sessionId: c }] });
  });

  it("counts a follow-up cited by another block (F12)", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "failed"),
      b = add("B", 9, "passed"),
      c = add("C", 10, "passed", { continues: a }),
      request = ask();
    expect(read(request, [[a, b], [c]]).works.map((work) => work.state)).toEqual(["done", "done"]);
  });

  it("ends on a cycle of links and answers each work (F14)", () => {
    const { add, link, ask, read } = world();
    const a = add("A", 8, "passed"),
      b = add("B", 9, "passed", { continues: a }),
      c = add("C", 10, "failed", { continues: b }),
      request = ask();
    link(a, c);
    expect(read(request, [[a, b, c]]).works[0]!.state).toBe("failed");
    expect(read(request, [[a], [b], [c]]).works.map((work) => work.state)).toEqual(["done", "done", "failed"]);
  });

  it("follows the links as they are now, not as the report saw them (F16)", () => {
    const { add, link, ask, read } = world();
    const a = add("A", 8, "failed"),
      request = ask();
    const b = add("B", 15, "passed", { continues: a });
    expect(read(request, [[a]]).works[0]!.state).toBe("done");
    link(b, a, false);
    expect(read(request, [[a]]).works[0]!.state).toBe("failed");
  });

  it("is unknown when a record of its block is voided, or cannot be shown", () => {
    const { store, projects, add, ask, read } = world();
    const a = add("A", 8, "passed"),
      hidden = add("Hidden", 8, "failed", { project: 1 }),
      b = add("B", 9, "passed"),
      request = ask();
    store.setSessionVoid({ sessionId: a, voided: true, reason: "Fictional" });
    store.updateProject(projects[1]!.id, { status: "paused" });
    expect(read(request, [[a], [hidden, b]]).works.map((work) => work.state)).toEqual(["unknown", "unknown"]);
  });

  it("cannot say which records came after a report this database did not read", () => {
    const { db, add, ask, read } = world();
    const a = add("A", 8, "passed"),
      request = ask();
    const b = add("B", 15, "passed", { continues: a });
    db.prepare("UPDATE report_synthesis_requests SET read_revision = NULL WHERE id = ?").run(request.id);
    const result = read(request, [[a]]);
    expect(result.laterUnknown).toBe(true);
    expect(result.works[0]).toMatchObject({ later: [], since: { when: "unknown" } });
    expect(result.works[0]!.since).not.toHaveProperty("then");
    expect(result.works[0]!.completedAt).toBeDefined();
    expect(b).toBeDefined();
  });
});

describe("a work read as a whole", () => {
  it("keeps an earlier record's open item and unchecked part beside a newer passing one", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "partial", { items: ["Do X"] }),
      b = add("B", 9, "passed", { continues: a }),
      request = ask();
    const work = read(request, [[a, b]]).works[0]!;
    expect(work).toMatchObject({
      state: "open",
      verification: "partial",
      openItems: ["Do X"],
      gaps: [],
      earlierGaps: ["Phone not tried"],
      earlierGapCount: 1,
    });
  });

  it("drops an unchecked part once its record is corrected, and keeps one the newest repeats as current", () => {
    const { store, add, ask, read } = world();
    const a = add("A", 8, "partial"),
      b = add("B", 9, "passed", { continues: a }),
      c = add("C", 8, "partial"),
      d = add("D", 9, "partial", { continues: c }),
      request = ask();
    store.updateSessionVerification(a, { status: "passed" }, "agent");
    const { works } = read(request, [
      [a, b],
      [c, d],
    ]);
    expect(works[0]).toMatchObject({ verification: "passed", earlierGaps: [], state: "done" });
    expect(works[1]).toMatchObject({ gaps: ["Phone not tried"], gapCount: 1, earlierGaps: [], earlierGapCount: 0 });
  });

  it("never makes a record that was not verified read as better because an earlier one had gaps", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "partial"),
      b = add("B", 9, "not_run", { continues: a }),
      request = ask();
    expect(read(request, [[a, b]]).works[0]).toMatchObject({ verification: "not_run", state: "done" });
  });

  it("names a record of the block that was changed after the report", () => {
    const { store, add, ask, read } = world();
    const a = add("A", 8, "passed"),
      b = add("B", 9, "passed", { continues: a }),
      request = ask();
    store.updateSessionVerification(a, { status: "not_run" }, "agent");
    expect(read(request, [[a, b]]).works[0]!.later).toMatchObject([{ sessionId: a, when: "changed" }]);
  });

  it("still says which block it carries on in once later records follow that block", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "failed"),
      b = add("B", 9, "passed", { continues: a }),
      request = ask();
    add("C", 15, "passed", { continues: b });
    expect(read(request, [[a], [b]]).works[0]!.continuedIn).toBe(1);
  });

  it("answers one block for a record that two blocks continue: the earliest of them", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "failed"),
      c = add("C", 10, "passed", { continues: a }),
      b = add("B", 9, "passed", { continues: a }),
      request = ask();
    expect(read(request, [[a], [c], [b]]).works[0]!.continuedIn).toBe(2);
  });

  it("states each open item once, whichever line states it", () => {
    const { add, link, ask, read } = world();
    const a = add("A", 8, "passed", { items: ["a"] }),
      b = add("B", 9, "passed", { items: ["b"] }),
      other = add("Other", 8, "passed", { items: ["other"] }),
      beyond = add("Beyond", 15, "passed", { items: ["beyond"], continues: other }),
      shared = add("Shared", 10, "passed", { items: ["shared"], continues: a }),
      request = ask();
    link(shared, b);
    const result = read(request, [[a], [b]]);
    const said = [
      ...result.works.flatMap((work) => work.openItems),
      ...result.unhandled.map((item) => item.text),
    ].sort();
    expect(said).toEqual(["a", "b", "shared"]);
    // "Shared" is a source no block cites, but block 0 leads to it and states its item: its own line counts nothing.
    expect(result.others).toMatchObject([
      { sessionId: shared, openItems: 0 },
      { sessionId: other, openItems: 2, state: "open" },
    ]);
    expect(beyond).toBeDefined();
  });

  it("does not let an other source's item vanish when what continues it is not a source", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "passed", { items: ["Left"] }),
      request = ask();
    add("B", 15, "passed", { continues: a });
    const result = read(request, []);
    expect(result.others).toMatchObject([{ openItems: 1, state: "open", next: { title: "B" } }]);
    expect(result.unhandled).toEqual([]);
  });

  it("reads an other source by the records that continue it, and names the block that takes it up", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "failed"),
      b = add("B", 9, "passed", { continues: a }),
      request = ask();
    expect(read(request, [[b]]).others).toMatchObject([
      { sessionId: a, verification: "failed", state: "failed", continuedIn: 0 },
    ]);
  });
});

describe("the edges of a read", () => {
  it("counts a record written or changed exactly at the read point as already there", () => {
    const { db, store, add, ask, read } = world();
    const a = add("A", 8, "passed"),
      b = add("B", 14, "passed", { continues: a }),
      request = ask();
    store.updateSessionVerification(b, { status: "not_run" }, "agent");
    const seq = db.prepare("SELECT walk_seq, content_seq FROM sessions WHERE id = ?").get(b) as {
      walk_seq: number;
      content_seq: number;
    };
    const at = (revision: number) => {
      db.prepare("UPDATE report_synthesis_requests SET read_revision = ? WHERE id = ?").run(revision, request.id);
      return read(request, [[a]]).works[0]!.later.map((record) => record.when);
    };
    expect([at(seq.walk_seq - 1), at(seq.walk_seq), at(seq.content_seq)]).toEqual([["new"], ["changed"], []]);
  });

  it("is cut by the number of links too, with every record read", () => {
    const { add, link, ask, read } = world();
    const a = add("A", 8, "passed"),
      b = add("B", 9, "passed"),
      c = add("C", 10, "passed"),
      d = add("D", 11, "passed", { items: ["x"] }),
      request = ask();
    for (const [from, to] of [
      [c, a],
      [c, b],
      [d, a],
      [d, b],
      [d, c],
    ] as const)
      link(from, to);
    // Four sources, so five links are one more than a meter of zero allows, and no record beyond them is reached.
    const cut = read(request, [[a, b, c]], 0);
    expect(cut.works[0]).toMatchObject({ laterUnread: true, state: "open" });
    expect(cut.unhandled).toEqual([]);
    expect(read(request, [[a, b, c]], 1).works[0]!.laterUnread).toBe(false);
  });

  it("names nobody's open items while the read is cut", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "passed"),
      other = add("Other", 8, "passed"),
      request = ask();
    const b = add("B", 15, "passed", { continues: a });
    add("C", 16, "passed", { continues: b, items: ["x"] });
    expect(read(request, [[a]], 1).unhandled).toEqual([]);
    expect(other).toBeDefined();
  });

  it("states once the item of the older of two unlinked records of one block", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "passed", { items: ["Old"] }),
      b = add("B", 9, "passed"),
      request = ask();
    const result = read(request, [[a, b]]);
    expect(result.works[0]!.openItems).toEqual(["Old"]);
    expect(result.unhandled).toEqual([]);
  });
});

describe("the sources no work cites", () => {
  it("lists or counts every source exactly once (F15)", () => {
    const { store, add, ask, read } = world();
    const voided = add("Voided", 8, "passed");
    const many = Array.from({ length: 120 }, (_, index) => add(`M${index}`, 9, "passed"));
    const request = ask();
    store.setSessionVoid({ sessionId: voided, voided: true, reason: "Fictional" });
    expect(read(request, [[voided]]).works[0]!.state).toBe("unknown");
    const none = read(request, []);
    expect(none.others.length + none.othersOmitted[0]!.count + none.voided).toBe(121);
    expect(none.sourceCount).toBe(121);
    expect(read(request, [many.slice(0, 100), many.slice(100)]).works.map((work) => work.state)).toEqual([
      "done",
      "done",
    ]);
  });

  it("lists the unfinished ones first and counts what is over the line limits (F18)", () => {
    const { add, ask, read } = world();
    const ids = Array.from({ length: 130 }, (_, index) =>
      add(`S${index}`, 9, index === 0 ? "failed" : "passed", index % 2 ? { items: ["x"] } : {}),
    );
    const request = ask();
    const result = read(request, [[ids[5]!]]);
    expect(result.others).toHaveLength(50);
    expect(result.others.every((other) => other.openItems > 0 || other.verification === "failed")).toBe(true);
    expect(1 + result.others.length + result.othersOmitted.reduce((sum, line) => sum + line.count, 0)).toBe(130);
    expect(result.othersOmitted[0]!.unfinished).toBe(15);
    // 64 records outside the block have an item; a listed line counts its own, the rest are named as left.
    const counted = result.others.reduce((sum, other) => sum + other.openItems, 0);
    expect(result.unhandled.length + result.unhandledOmitted + counted).toBe(64);
  });

  it("says what continued an unplaced record, and what it left open", () => {
    const { add, ask, read } = world();
    const a = add("A", 8, "failed"),
      b = add("B", 9, "passed", { continues: a }),
      c = add("C", 10, "passed", { items: ["Left"] }),
      request = ask();
    const result = read(request, []);
    expect(result.others).toMatchObject([
      { sessionId: c, openItems: 1 },
      { sessionId: b },
      { sessionId: a, verification: "failed", next: { title: "B", verification: "passed" }, openItems: 0 },
    ]);
    // The line of C counts its item, so it is not listed a second time among those left.
    expect(result.unhandled).toEqual([]);
  });
});

describe("works on a stored presentation", () => {
  const save = (created: ReturnType<typeof world>, promptVersion: string) => {
    const a = created.add("A", 8, "passed"),
      request = created.ask();
    const saved = created.store.saveReportSummary({
      requestId: request.id,
      title: "Week",
      executiveSummary: "Fictional.",
      highlights: created.blocks([a]),
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [a],
      generatedByAgent: "fixture",
      promptVersion,
    });
    if (saved.outcome !== "report_summary_saved") throw new Error(saved.outcome);
    return { a, summary: saved.summary };
  };

  it("are answered for a report written by work, on read, update and a repeated update", () => {
    const created = world();
    const { a, summary } = save(created, "report-synthesis-v5");
    expect(created.store.getReportPresentation(summary.id).works).toMatchObject({
      sourceCount: 1,
      works: [{ ordinal: 0, state: "done" }],
    });
    created.add("B", 15, "failed", { continues: a });
    const state = { pinned: [], hidden: ["highlights" as const], overrides: [] };
    for (const expectedRevision of [0, 1])
      expect(
        created.store.updateReportPresentation({ summaryId: summary.id, expectedRevision, state }).works!.works[0]!
          .state,
      ).toBe("failed");
  });

  it("leave the answer of any other report as it was", () => {
    const created = world();
    const { summary } = save(created, "report-synthesis-v4");
    expect(created.store.getReportPresentation(summary.id)).not.toHaveProperty("works");
  });
});

describe("saving a report written by work", () => {
  const input = (requestId: string, a: string, b: string, promptVersion = "report-synthesis-v5") => ({
    requestId,
    title: "Week",
    executiveSummary: "Fictional.",
    highlights: [
      { title: "One", detail: "Fictional.", sourceSessionIds: [a] },
      { title: "Two", detail: "Fictional.", sourceSessionIds: [b] },
    ],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [a, b],
    generatedByAgent: "fixture",
    promptVersion,
  });
  const fresh = () => {
    const created = world();
    const a = created.add("A", 8, "passed"),
      b = created.add("B", 9, "passed"),
      request = created.ask();
    return { ...created, a, b, request };
  };

  it("refuses a source in two blocks, stores nothing and leaves the request open (F7)", () => {
    const { store, a, b, request } = fresh();
    const shared = input(request.id, a, b);
    shared.highlights[1]!.sourceSessionIds = [a, b];
    expect(store.saveReportSummary(shared)).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      requestId: request.id,
      problems: [{ code: "shared_source", blockIndex: 1 }],
    });
    expect(store.listReportSummaries({})).toMatchObject({ summaries: [] });
    expect(store.saveReportSummary(input(request.id, a, b)).outcome).toBe("report_summary_saved");
  });

  it("says the rule it applies, so blocks fixed as the reason says are saved", () => {
    const { store, add, ask } = world();
    const [a, b, c] = [add("A", 8, "passed"), add("B", 9, "passed"), add("C", 10, "passed")];
    const request = ask();
    const overlapping = input(request.id, a, b);
    overlapping.highlights[0]!.sourceSessionIds = [a, b];
    overlapping.highlights[1]!.sourceSessionIds = [b, c];
    overlapping.sourceSessionIds = [a, b, c];
    const refused = store.saveReportSummary(overlapping);
    // Each block has a source of its own, and it is still refused: the reason has to name the shared one.
    expect(refused).toMatchObject({ problems: [{ code: "shared_source", blockIndex: 1 }] });
    expect(refused).toHaveProperty(
      "reason",
      expect.stringContaining(
        "every highlights block cites at least one source, and no source appears in two highlights blocks",
      ),
    );
    overlapping.highlights[1]!.sourceSessionIds = [c];
    expect(store.saveReportSummary(overlapping).outcome).toBe("report_summary_saved");
  });

  it("names a section that must be empty and a block without a source (F21)", () => {
    const { store, a, b, request } = fresh();
    const filled = input(request.id, a, b);
    filled.highlights[0]!.sourceSessionIds = [];
    expect(
      store.saveReportSummary({ ...filled, nextSteps: [{ title: "N", detail: "N", sourceSessionIds: [b] }] }),
    ).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      problems: [
        { code: "section_not_empty", section: "nextSteps" },
        { code: "no_source", blockIndex: 0 },
      ],
    });
  });

  it("lists every problem and every unusable source at once, and saves the answer corrected as it says", () => {
    const { store, projects, add, ask } = world();
    const [a, b, gone, running] = [
      add("A", 8, "passed"),
      add("B", 9, "passed"),
      add("Gone", 9, "passed"),
      add("Running", 9, "passed"),
    ];
    const paused = add("Paused", 9, "passed", { project: 1 });
    const request = ask();
    store.setSessionVoid({ sessionId: gone, voided: true, reason: "Fictional" });
    store.updateSessionVerification(running, { status: "in_progress" }, "agent");
    store.updateProject(projects[1]!.id, { status: "paused" });
    const later = add("Later", 15, "passed");
    const bad = {
      ...input(request.id, a, b),
      highlights: [
        { title: "One", detail: "Fictional.", sourceSessionIds: [a, gone, running, paused, later] },
        { title: "Two", detail: "Fictional.", sourceSessionIds: [a, b] },
        { title: "Three", detail: "Fictional.", sourceSessionIds: [] },
      ],
      nextSteps: [{ title: "N", detail: "N", sourceSessionIds: [b] }],
      sourceSessionIds: [a, gone, running, paused, later],
    };
    const refused = store.saveReportSummary(bad);
    expect(refused).toMatchObject({
      outcome: "report_summary_blocks_invalid",
      problems: [
        { code: "section_not_empty", section: "nextSteps" },
        { code: "shared_source", blockIndex: 1 },
        { code: "no_source", blockIndex: 2 },
      ],
      invalidSources: [
        { sessionId: gone, problem: "voided" },
        { sessionId: running, problem: "in_progress" },
        { sessionId: paused, problem: "not_available" },
        { sessionId: later, problem: "not_in_request" },
        { sessionId: a, problem: "in_two_blocks" },
      ],
      incompleteBlocks: [
        { section: "highlights", blockIndex: 1, missingSessionIds: [b] },
        { section: "nextSteps", blockIndex: 0, missingSessionIds: [b] },
      ],
    });
    // As the reason says: unusable ids out, "a" in one block, the block left empty dropped, the named ids listed.
    expect(
      store.saveReportSummary({
        ...bad,
        highlights: [
          { title: "One", detail: "Fictional.", sourceSessionIds: [a] },
          { title: "Two", detail: "Fictional.", sourceSessionIds: [b] },
        ],
        nextSteps: [],
        sourceSessionIds: [a, b],
      }).outcome,
    ).toBe("report_summary_saved");
  });

  it("does not check the blocks of any other prompt version", () => {
    const { store, a, b, request } = fresh();
    const shared = input(request.id, a, b, "report-synthesis-v4");
    shared.highlights[1]!.sourceSessionIds = [a, b];
    expect(store.saveReportSummary(shared).outcome).toBe("report_summary_saved");
  });
});

describe("the continuation hint of a synthesis context", () => {
  it("numbers linked Sessions the same on every page and leaves the others without one", () => {
    const { store, add, ask } = world();
    const a = add("A", 8, "passed"),
      b = add("B", 9, "passed", { continues: a }),
      c = add("C", 10, "passed"),
      request = ask();
    const seen = new Map<string, number | undefined>();
    let cursor: string | undefined;
    do {
      const page = store.getReportSynthesisContext({ requestId: request.id, limit: 1, ...(cursor ? { cursor } : {}) });
      if (page.outcome !== "report_context") throw new Error(page.outcome);
      // The Agent's answer is what the hint is for.
      const answer = toAgentReportContext(page, 24_000, store.sessionSources());
      if (!("sessions" in answer)) throw new Error(answer.outcome);
      for (const session of answer.sessions) seen.set(session.id!, session.continuation);
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    } while (cursor);
    expect(Object.fromEntries(seen)).toEqual({ [a]: 1, [b]: 1, [c]: undefined });
  });

  it("reads the links of the whole request only for a page with a linked Session", () => {
    const { store, db, add, ask } = world();
    const a = add("A", 8, "passed"),
      b = add("B", 9, "passed", { continues: a });
    add("C", 10, "passed");
    const request = ask();
    const pageOf = (cursor?: string) => {
      const read = () => store.getReportSynthesisContext({ requestId: request.id, limit: 1, cursor });
      const { value, totals } = withReadProbe(db, read);
      if (value.outcome !== "report_context") throw new Error(value.outcome);
      const whole = [...totals.bySql].filter(([sql]) => sql.startsWith("SELECT l.session_id AS later"));
      return {
        id: value.sessions[0]!.id,
        whole: whole.reduce((sum, [, { executions }]) => sum + executions, 0),
        next: "nextCursor" in value.completeness ? value.completeness.nextCursor : undefined,
      };
    };
    const first = pageOf();
    const second = pageOf(first.next);
    const third = pageOf(second.next);
    const read = new Map([first, second, third].map(({ id, whole }) => [id, whole]));
    expect([read.get(a), read.get(b), read.size]).toEqual([1, 1, 3]);
    expect([...read.values()].reduce((sum, whole) => sum + whole, 0)).toBe(2);
  });
});
