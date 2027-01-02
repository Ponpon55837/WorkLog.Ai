import { afterEach, describe, expect, it } from "vitest";
import {
  emptyReportPresentation,
  type ReportPresentation,
  type ReportSummary,
  type ReportSummaryBlock,
} from "../../packages/core/src/index.js";
import { reportPresentationMarkdown } from "../../packages/storage/src/report-presentation-export.js";
import { presentationOf, summaryOf } from "../helpers/report-summary-fixture.js";
import { laterListed, reportWorksWorld } from "../helpers/report-works-fixture.js";

const worlds: Array<ReturnType<typeof reportWorksWorld>> = [];
function world() {
  const created = reportWorksWorld();
  worlds.push(created);
  return created;
}
afterEach(() => {
  for (const created of worlds.splice(0)) created.close();
});

const rows = (markdown: string) => markdown.split("\n").filter((line) => /^\| (?!---|做了什麼|What)/.test(line));

describe("a report written by work, as Markdown", () => {
  function weekOf(created: ReturnType<typeof world>, ids: string[][]) {
    const request = created.ask();
    const highlights = created.blocks(...ids);
    const works = created.read(request, ids);
    const summary = summaryOf(highlights, ids.flat());
    return { request, summary, presentation: presentationOf({ works }) };
  }

  it("leaves every source id and the version's out, and says how often the layout was adjusted", () => {
    const created = world();
    const a = created.add("A", 8, "failed"),
      b = created.add("B", 9, "passed");
    const { summary, presentation } = weekOf(created, [[a]]);
    summary.decisions = created.blocks([a]);
    summary.risks = created.blocks([b]);
    const counted = reportPresentationMarkdown(summary, presentation, "zh-TW");
    expect(counted).not.toContain(a);
    expect(counted).not.toContain(b);
    expect(counted).not.toContain("report-1");
    expect(counted).toContain("根據 2 筆工作記錄 · 狀態以");
    expect(counted).not.toContain("版面調整");
    expect(reportPresentationMarkdown(summary, { ...presentation, revision: 2 }, "zh-TW")).toContain("版面調整第 2 次");
  });

  it("says in words that an earlier record did not pass, in both languages", () => {
    const created = world();
    const a = created.add("A", 8, "failed"),
      b = created.add("B", 9, "partial"),
      c = created.add("C", 9, "failed"),
      d = created.add("D", 10, "failed"),
      e = created.add("E", 11, "passed");
    const one = weekOf(created, [
      [a, b],
      [c, d, e],
    ]);
    const zh = reportPresentationMarkdown(one.summary, one.presentation, "zh-TW");
    expect(zh).toContain("最後一次通過（有沒驗到的），但之前有 1 筆沒通過，沒看到後來怎麼處理");
    expect(zh).toContain("最後一次通過，但之前有 2 筆沒通過，沒看到後來怎麼處理");
    const en = reportPresentationMarkdown(one.summary, one.presentation, "en-US");
    expect(en).toContain(
      "The last run passed with gaps, but 1 earlier record did not pass and nothing later picks it up",
    );
    expect(en).toContain("The last run passed, but 2 earlier records did not pass and nothing later picks them up");
  });

  it("says in words that the last check did not pass, and marks what only an earlier record left unchecked", () => {
    const created = world();
    const a = created.add("A", 8, "failed"),
      b = created.add("B", 8, "partial"),
      c = created.add("C", 9, "passed", { continues: b });
    const { summary, presentation } = weekOf(created, [[a], [b, c]]);
    const zh = reportPresentationMarkdown(summary, presentation, "zh-TW");
    expect(zh).toContain("最後一次驗證沒通過");
    expect(zh).toContain("較早的紀錄寫過沒驗到、之後沒再提：Phone not tried");
    const en = reportPresentationMarkdown(summary, presentation, "en-US");
    expect(en).toContain("The last check did not pass");
    expect(en).toContain("An earlier record left this unchecked and nothing later mentions it: Phone not tried");
  });

  it("says where only an unfinished work stopped", () => {
    const created = world();
    const a = created.add("A", 8, "passed"),
      b = created.add("B", 9, "failed");
    const { summary, presentation } = weekOf(created, [[a], [b]]);
    const markdown = reportPresentationMarkdown(summary, presentation, "zh-TW");
    expect(markdown.match(/最後停在/g)).toHaveLength(1);
    expect(markdown.indexOf("最後停在")).toBeGreaterThan(markdown.indexOf("## Work 1"));
    expect(markdown).toContain("`works-branch`、`src/a.ts`、`src/b.ts`、`src/c.ts` 等 4 個檔案");
  });

  it("says that the files an unfinished work stopped at cannot be read", () => {
    const created = world();
    const a = created.add("A", 8, "passed"),
      b = created.add("B", 9, "failed");
    created.db.prepare("UPDATE sessions SET changed_files_json = '[\"src/a.ts' WHERE id = ?").run(b);
    const { summary, presentation } = weekOf(created, [[a], [b]]);
    expect(reportPresentationMarkdown(summary, presentation, "zh-TW")).toContain(
      "最後停在：`works-branch`、檔案清單已經損壞，讀不出來",
    );
  });

  it("keeps the missing verification beside an unfinished work (F6)", () => {
    const created = world();
    const a = created.add("A", 8, "not_run", { items: ["Try it"] });
    const { summary, presentation } = weekOf(created, [[a]]);
    expect(reportPresentationMarkdown(summary, presentation, "zh-TW")).toContain("還沒接完，沒有驗證");
  });

  it("keeps the table whole for a title with a line break or a pipe (F13)", () => {
    const created = world();
    const a = created.add("A", 8, "passed");
    const { summary, presentation } = weekOf(created, [[a]]);
    summary.highlights = [{ ...summary.highlights[0]!, title: "第一行\n第二行 | x" }];
    expect(reportPresentationMarkdown(summary, presentation, "zh-TW")).toContain("| 第一行 第二行 \\| x | 完成 |");
  });

  it("keeps what the agent named first on the top, and lists a single extra one instead of counting it (F17)", () => {
    const created = world();
    const ids = [8, 9, 10, 11, 12].map((day) => created.add(`S${day}`, day, "passed"));
    const five = weekOf(
      created,
      ids.map((id) => [id]),
    );
    const top = rows(reportPresentationMarkdown(five.summary, five.presentation, "zh-TW"));
    expect(top.map((line) => line.split("|")[1]!.trim())).toEqual(["Work 0", "Work 1", "Work 2"]);
    const four = weekOf(
      created,
      ids.slice(0, 4).map((id) => [id]),
    );
    const markdown = reportPresentationMarkdown(four.summary, four.presentation, "zh-TW");
    expect(rows(markdown)).toHaveLength(4);
    expect(markdown).not.toContain("另有 1 件");
  });

  it("has no top for a day of a few works", () => {
    const created = world();
    const a = created.add("A", 8, "passed");
    const { summary, presentation } = weekOf(created, [[a]]);
    summary.range = { from: "2026-09-08", to: "2026-09-08" };
    expect(rows(reportPresentationMarkdown(summary, presentation, "zh-TW"))).toEqual([]);
  });

  it("keeps the order the agent wrote, unfinished or not, and says what came after the report", () => {
    const created = world();
    const done = created.add("Done", 12, "passed"),
      older = created.add("Older", 8, "failed"),
      newer = created.add("Newer", 9, "passed", { items: ["x"] }),
      followed = created.add("Followed", 9, "failed");
    const request = created.ask();
    const after = created.add("Follow up", 15, "passed", { continues: followed });
    const ids = [[done], [older], [newer], [followed]];
    const summary = summaryOf(created.blocks(...ids), ids.flat());
    const presentation = presentationOf({ works: created.read(request, ids) });
    const markdown = reportPresentationMarkdown(summary, presentation, "zh-TW");
    expect(rows(markdown).map((line) => line.split("|")[1]!.trim())).toEqual(["Work 0", "Work 1", "Work 2", "Work 3"]);
    expect(markdown).toContain("當時：驗證失敗 → 之後「Follow up」：完成");
    expect(markdown).toContain("**報告之後才發生的**\n\n- Follow up（通過）");
    created.store.updateSessionVerification(after, { status: "failed" }, "agent");
    const changed = presentationOf({ works: created.read(request, ids) });
    expect(reportPresentationMarkdown(summary, changed, "zh-TW")).toContain("- Follow up（驗證失敗）");
  });

  it("keeps results first where a work still being planned is written last, on the top and below", () => {
    const created = world();
    const ids = [7, 8, 9, 10, 11].map((day) => created.add(`R${day}`, day, "passed"));
    const planned = created.add("Planned", 12, "failed");
    const { summary, presentation } = weekOf(
      created,
      [...ids, planned].map((id) => [id]),
    );
    const markdown = reportPresentationMarkdown(summary, presentation, "zh-TW");
    // Three finished and the unfinished one, each where the agent put it.
    expect(rows(markdown).map((line) => line.split("|")[1]!.trim())).toEqual(["Work 0", "Work 1", "Work 2", "Work 5"]);
    expect(markdown.indexOf("## Work 5")).toBeGreaterThan(markdown.indexOf("## Work 4"));
  });

  it("marks a record changed after the report apart from a new one", () => {
    const created = world();
    const a = created.add("A", 8, "passed"),
      b = created.add("B", 14, "passed", { continues: a });
    const request = created.ask();
    created.store.updateSessionVerification(b, { status: "failed" }, "agent");
    const summary = summaryOf(created.blocks([a]), [a]);
    const presentation = presentationOf({ works: created.read(request, [[a]]) });
    expect(reportPresentationMarkdown(summary, presentation, "zh-TW")).toContain("- B（驗證失敗、報告後改過）");
  });

  it("groups the works of a long period by project", () => {
    const created = world();
    const a = created.add("A", 8, "passed"),
      b = created.add("B", 9, "passed", { project: 1 });
    const { summary, presentation } = weekOf(created, [[a], [b]]);
    summary.range = { from: "2026-07-01", to: "2026-09-13" };
    const markdown = reportPresentationMarkdown(summary, presentation, "zh-TW");
    expect(markdown).toContain("## Fictional 0\n\n### Work 0 · 完成");
    expect(markdown).toContain("## Fictional 1\n\n### Work 1 · 完成");
  });
});

describe("what the Markdown says at its edges", () => {
  const markdownOf = (
    created: ReturnType<typeof world>,
    ids: string[][],
    changes: {
      summary?: Partial<ReportSummary>;
      meter?: number;
      request?: ReturnType<ReturnType<typeof world>["ask"]>;
      works?: (works: ReturnType<ReturnType<typeof world>["read"]>) => void;
    } = {},
  ) => {
    const request = changes.request ?? created.ask();
    const works = created.read(request, ids, changes.meter);
    changes.works?.(works);
    const summary = summaryOf(created.blocks(...ids), ids.flat(), changes.summary);
    return reportPresentationMarkdown(summary, presentationOf({ works }), "zh-TW");
  };

  it("says a work's later links were not all read", () => {
    const created = world();
    const a = created.add("A", 8, "passed");
    const request = created.ask();
    created.add("B", 15, "passed", { continues: a });
    expect(markdownOf(created, [[a]], { request, meter: 0 })).toContain("無法確認現況；後續連結太多，沒有讀完");
  });

  it("says it cannot tell what came after where the report was read elsewhere", () => {
    const created = world();
    const a = created.add("A", 8, "passed");
    const request = created.ask();
    created.db.prepare("UPDATE report_synthesis_requests SET read_revision = NULL WHERE id = ?").run(request.id);
    expect(markdownOf(created, [[a]], { request })).toContain("無法確認哪些是報告之後才發生的。");
  });

  it("keeps a file name with a backtick inside its code span", () => {
    const created = world();
    const a = created.add("A", 8, "failed", { files: ["src/`odd`.ts"] });
    expect(markdownOf(created, [[a]])).toContain("`src/odd.ts`");
  });

  it("states the time of the status in the report's zone, and says UTC where none is recorded", () => {
    const created = world();
    const a = created.add("A", 8, "passed");
    const at = (works: { readAt: string }) => (works.readAt = "2026-09-14T20:30:00.000Z");
    expect(markdownOf(created, [[a]], { summary: { timeZone: "Asia/Taipei" }, works: at })).toContain(
      "狀態以 2026-09-15 04:30 的記錄為準",
    );
    expect(markdownOf(created, [[a]], { summary: { timeZone: undefined }, works: at })).toContain(
      "狀態以 2026-09-14 20:30 UTC 的記錄為準",
    );
  });

  it("names an other source by its title only, and counts the unreadable ones", () => {
    const created = world();
    const a = created.add("A", 8, "passed");
    created.add("B", 9, "passed");
    const hidden = created.add("Hidden", 9, "passed", { project: 1 });
    const request = created.ask();
    created.store.updateProject(created.projects[1]!.id, { status: "paused" });
    const counted = markdownOf(created, [[a]], { request });
    expect(counted).toContain("- B（Fictional 0、通過）\n");
    expect(counted).toContain("- 另有 1 筆不在這台電腦，或專案目前不在追蹤中。");
    expect(counted).not.toContain(hidden);
  });

  it("still lists the works past the twelfth, with their open items and decisions", () => {
    const created = world();
    const ids = Array.from({ length: 14 }, (_, index) =>
      created.add(`S${index}`, 9, "passed", index === 13 ? { items: ["Last thing"] } : {}),
    );
    const request = created.ask();
    const works = created.read(
      request,
      ids.map((id) => [id]),
    );
    const summary = summaryOf(created.blocks(...ids.map((id) => [id])), ids, {
      decisions: [{ title: "Decided late", detail: "Because.", sourceSessionIds: [ids[13]!] }],
    });
    const markdown = reportPresentationMarkdown(summary, presentationOf({ works }), "zh-TW");
    expect(markdown).not.toContain("## Work 12 ·");
    expect(markdown).toContain("- Work 12 · 完成\n- Work 13 · 還沒接完（1 項待辦沒關）");
    expect(markdown).toContain("## 跨工作的決定\n\n- Decided late：Because.");
  });
});

describe("an exported report written by work", () => {
  const exported = (created: ReturnType<typeof world>, ids: string[][], locale: "zh-TW" | "en-US" = "zh-TW") => {
    const request = created.ask();
    const saved = created.store.saveReportSummary({
      requestId: request.id,
      title: "Week",
      executiveSummary: "Fictional.",
      highlights: created.blocks(...ids),
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: ids.flat(),
      generatedByAgent: "fixture",
      promptVersion: "report-synthesis-v5",
    });
    if (saved.outcome !== "report_summary_saved") throw new Error(saved.outcome);
    return () =>
      created.store.exportReportPresentation({
        summaryId: saved.summary.id,
        revision: 0,
        locale,
      }).content;
  };

  it("counts every source of the request, with what became of them, and holds no internal id", () => {
    const created = world();
    const a = created.add("A", 8, "passed"),
      unused = created.add("Unused", 9, "passed"),
      gone = created.add("Gone", 9, "passed");
    const request = created.ask();
    const saved = created.store.saveReportSummary({
      requestId: request.id,
      title: "Week",
      executiveSummary: "Fictional.",
      highlights: created.blocks([a]),
      risks: [],
      decisions: [],
      nextSteps: [],
      // The report kept only its cited source; the request had three.
      sourceSessionIds: [a],
      generatedByAgent: "fixture",
      promptVersion: "report-synthesis-v5",
    });
    if (saved.outcome !== "report_summary_saved") throw new Error(saved.outcome);
    created.store.setSessionVoid({ sessionId: gone, voided: true, reason: "Fictional" });
    const counted = created.store.exportReportPresentation({
      summaryId: saved.summary.id,
      revision: 0,
      locale: "zh-TW",
    });
    expect(counted.filename).toBe("report-2026-09-07-2026-09-13-r0.md");
    for (const id of [a, unused, gone, saved.summary.id, request.id]) {
      expect(counted.content).not.toContain(id);
      expect(counted.filename).not.toContain(id);
    }
    expect(counted.content).toContain("根據 3 筆工作記錄");
    expect(counted.content).toContain("已作廢 1");
  });

  it("names what is in progress in the period and that no work leads to, and counts the rest", () => {
    const created = world();
    const a = created.add("A", 8, "passed");
    const running = Array.from({ length: 12 }, (_, index) => created.add(`Running ${index}`, 9, "in_progress"));
    created.add("Led to", 9, "in_progress", { continues: a });
    created.add("Outside the period", 15, "in_progress");
    const content = exported(created, [[a]]);
    const line = content()
      .split("\n")
      .find((row) => row.startsWith("現在還在進行的"))!;
    expect(line).toBe(
      `現在還在進行的 12 件：${[11, 10, 9, 8, 7, 6, 5, 4, 3, 2].map((n) => `Running ${n}`).join("、")}（另有 2 件）`,
    );
    for (const id of running) created.store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional" });
    expect(content()).not.toContain("現在還在進行的");
  });

  it("says that it does not name them where nobody can read which days the period has", () => {
    const created = world();
    const a = created.add("A", 8, "passed");
    created.add("Running", 9, "in_progress");
    const content = exported(created, [[a]]);
    expect(content()).toContain("現在還在進行的 1 件");
    created.db.prepare("UPDATE report_synthesis_requests SET calendar_json = '[1'").run();
    expect(content()).toContain("日期範圍讀不出來，所以沒有列出現在還在進行的工作");
  });
});

describe("a report of the old layout, as Markdown", () => {
  const old = (highlights: ReportSummaryBlock[], ids: string[]) =>
    summaryOf(highlights, ids, { promptVersion: "report-synthesis-v4" });
  const voided = presentationOf({ sources: [{ sessionId: "S1", reason: "voided" }] });
  const block = (...sourceSessionIds: string[]) => ({ title: "x", detail: "y", sourceSessionIds });

  it("counts the changed sources, and keeps why (F8)", () => {
    const summary = old([block("S1")], ["S1"]);
    const counted = reportPresentationMarkdown(summary, voided, "zh-TW");
    expect(counted).not.toContain("S1");
    expect(counted).not.toContain("見來源清單");
    expect(counted).toContain("有來源在報告開始後有過變動、已作廢或無法確認：已作廢 1");
    expect(counted).toContain("根據 1 筆工作記錄");
  });

  it("prints no line of sources for a block without one (F19)", () => {
    const markdown = reportPresentationMarkdown(old([block()], []), presentationOf(), "zh-TW");
    expect(markdown).not.toContain("來源 Sessions:");
    expect(markdown).toContain("### x\n\ny\n");
  });
});

describe("what came after the report, counted once over all the works", () => {
  const exportedOf = (
    created: ReturnType<typeof world>,
    request: ReturnType<ReturnType<typeof world>["ask"]>,
    ids: string[][],
    changes: Partial<ReportPresentation> = {},
  ) => {
    const works = created.read(request, ids);
    const presentation = presentationOf({ works, ...changes });
    return reportPresentationMarkdown(summaryOf(created.blocks(...ids), ids.flat()), presentation, "zh-TW");
  };
  /** `count` records, each continuing the one before, the first continuing `from`. */
  const chain = (created: ReturnType<typeof world>, from: string, count: number, day: number, name: string) => {
    const added: string[] = [];
    for (let i = 0; i < count; i++)
      added.push(created.add(`${name}${i}`, day, "passed", { continues: added.at(-1) ?? from }));
    return added;
  };

  it.each([
    [20, true],
    [21, true],
    [22, true],
    [21, false],
  ] as const)("distinct later count %i shared=%s", (count, shared) => {
    const f = world();
    const a = f.add("A", 8, "passed"),
      b = f.add("B", 9, "passed");
    const request = f.ask();
    let prior = a;
    for (let i = 0; i < count; i++) {
      prior = f.add("Follow" + i, 15, "passed", { continues: prior });
      if (i === 0 && shared) f.link(prior, b);
    }
    if (!shared) chain(f, b, count, 16, "Y");
    expect(laterListed(exportedOf(f, request, [[a], [b]]))).toBe(shared ? count : 2 * count);
  });

  it.each([3, 4, 5, 21])("lists all of %i records of one work", (count) => {
    const f = world();
    const a = f.add("A", 8, "passed");
    const request = f.ask();
    chain(f, a, count, 15, "F");
    expect(laterListed(exportedOf(f, request, [[a]]))).toBe(count);
  });

  it("counts once a record past both works' twenty", () => {
    const f = world();
    const a = f.add("A", 8, "passed"),
      b = f.add("B", 9, "passed");
    const request = f.ask();
    f.link(f.add("Both", 15, "passed", { continues: a }), b);
    chain(f, a, 20, 16, "X");
    chain(f, b, 20, 16, "Y");
    expect(laterListed(exportedOf(f, request, [[a], [b]]))).toBe(41);
  });

  it("counts once what each pair of three works shares", () => {
    const f = world();
    const ids = ["A", "B", "C"].map((name) => f.add(name, 8, "passed"));
    const request = f.ask();
    ids.forEach((id, i) => f.link(f.add(`Pair${i}`, 15, "passed", { continues: id }), ids[(i + 1) % 3]!));
    ids.forEach((id, i) => chain(f, id, 20, 16, `Own${i}-`));
    expect(
      laterListed(
        exportedOf(
          f,
          request,
          ids.map((id) => [id]),
        ),
      ),
    ).toBe(63);
  });

  it("counts a record changed after the report and leaves a voided one out", () => {
    const f = world();
    const a = f.add("A", 8, "passed"),
      b = f.add("B", 9, "passed"),
      before = f.add("Before", 10, "passed", { continues: a });
    f.link(before, b);
    const request = f.ask();
    const added = chain(f, before, 22, 15, "F");
    f.store.updateSessionVerification(before, { status: "failed" }, "agent");
    f.store.updateSessionVerification(added[0]!, { status: "failed" }, "agent");
    f.store.setSessionVoid({ sessionId: added[1]!, voided: true, reason: "Fictional" });
    expect(laterListed(exportedOf(f, request, [[a], [b]]))).toBe(22);
  });

  it("leaves out what the report may no longer show", () => {
    const f = world();
    const a = f.add("A", 8, "passed"),
      b = f.add("B", 9, "passed");
    const request = f.ask();
    chain(f, a, 21, 15, "X");
    for (let i = 0; i < 21; i++) f.add(`Y${i}`, 16, "passed", { continues: b, project: 1 });
    f.store.updateProject(f.projects[1]!.id, { status: "paused" });
    expect(laterListed(exportedOf(f, request, [[a], [b]]))).toBe(21);
  });

  it("says nothing of them where the works are hidden", () => {
    const f = world();
    const a = f.add("A", 8, "passed");
    const request = f.ask();
    chain(f, a, 21, 15, "F");
    const state = { ...emptyReportPresentation(), hidden: ["highlights" as const] };
    const markdown = exportedOf(f, request, [[a]], { state });
    expect(markdown).not.toContain("報告之後才發生的");
    expect(markdown).not.toContain("另有");
  });
});
