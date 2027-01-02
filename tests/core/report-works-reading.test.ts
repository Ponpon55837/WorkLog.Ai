import { describe, expect, it } from "vitest";
import {
  cappedReportRows,
  emptyReportPresentation,
  reportDecisionsAcross,
  reportLaterAbout,
  reportLaterRecords,
  reportOtherAbout,
  reportStatusAsOf,
  reportTopDecisions,
  reportTopWorks,
  reportUnlistedSources,
  reportWorkDecisions,
  reportWorkGroups,
  reportWorkLabel,
  reportWorkLeftovers,
  reportWorksReading,
  reportWorkStands,
  type ReportLocale,
  type ReportPresentationState,
  type ReportSummary,
  type ReportWork,
  type ReportWorks,
} from "../../packages/core/src/index.js";
import { screenSummary, screenWorks } from "../helpers/report-works-screen.js";

interface Read {
  facts?: Partial<ReportWorks>;
  summary?: Partial<ReportSummary>;
  state?: Partial<ReportPresentationState>;
  locale?: ReportLocale;
}

const reading = ({ facts, summary, state, locale = "zh-TW" }: Read = {}) =>
  reportWorksReading({
    summary: screenSummary(summary),
    state: { ...emptyReportPresentation(), ...state },
    facts: screenWorks(facts),
    locale,
    line: (value) => `<${value}>`,
  });
const lasting = (from: string, to: string) => ({ range: { from, to } });
const DAY = lasting("2026-09-07", "2026-09-07");
const MONTHS = lasting("2026-08-01", "2026-09-30");
const ordinals = (entries: readonly { block: { ordinal: number } }[]) => entries.map(({ block }) => block.ordinal);

/** The fixture's works, with `changes` in the first of them. */
const worksWith = (changes: Partial<ReportWork>) =>
  screenWorks().works.map((work, index) => (index === 0 ? { ...work, ...changes } : work));
const first = (changes: Partial<ReportWork>, read: Read = {}) => {
  const report = reading({ ...read, facts: { works: worksWith(changes) } });
  return { report, work: report.works[0]!.work };
};

describe("a report read by its works", () => {
  it("counts the days with both ends, and keeps the works in the order they were written", () => {
    expect(reading({ summary: DAY }).days).toBe(1);
    expect(reading({ summary: MONTHS }).days).toBe(61);
    expect(ordinals(reading().works)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("reads a hidden section as empty", () => {
    const report = reading({ state: { hidden: ["highlights", "decisions", "risks"] } });
    expect([report.works, report.decisions, report.risks]).toEqual([[], [], []]);
  });

  it("names a work whose section is hidden by the title it was written with", () => {
    const report = reading({ state: { hidden: ["highlights"] } });
    expect(reportWorkLabel(report, report.facts.works[3]!)).toBe("還沒接完，有沒驗到的；之後接到「<Work 4>」");
  });

  it.each([
    ["zh-TW", ["還在進行", "完成", "最後一次通過，但之前有 2 筆沒通過，沒看到後來怎麼處理"]],
    [
      "en-US",
      [
        "In progress",
        "Done",
        "The last run passed, but 2 earlier records did not pass and nothing later picks them up",
      ],
    ],
  ] as const)("says the state of each work in %s", (locale, expected) => {
    const report = reading({ locale });
    expect(report.works.slice(0, 3).map(({ work }) => reportWorkLabel(report, work))).toEqual(expected);
  });

  it("says what qualifies a state", () => {
    const report = reading();
    const label = (ordinal: number) => reportWorkLabel(report, report.works[ordinal]!.work);
    expect(label(3)).toBe("還沒接完，有沒驗到的；之後接到「<Work 4>」");
    expect(label(5)).toBe("無法確認現況；後續連結太多，沒有讀完");
    expect(label(6)).toBe("最後一次驗證沒通過");
    const { report: damaged, work } = first({ unreadable: ["verification"] });
    expect(reportWorkLabel(damaged, work)).toContain("驗證紀錄已經損壞，讀不出來");
  });

  it("says where a work stands against what it was", () => {
    const done = { state: "done", verification: "passed" } as const;
    const stands = (when: "new" | "changed" | "before", then?: "failed", locale?: ReportLocale) => {
      const { report, work } = first(
        { ...done, since: { title: "Next", when, ...(then ? { then } : {}) } },
        { locale },
      );
      return reportWorkStands(report, work);
    };
    expect(stands("new", "failed")).toBe("當時：驗證失敗 → 之後「<Next>」：完成");
    expect(stands("changed", "failed")).toBe("當時：驗證失敗 → 之後「<Next>」：完成");
    expect(stands("before", "failed")).toBe("引用的紀錄：驗證失敗；另一筆「<Next>」：完成");
    expect(stands("new", undefined, "en-US")).toBe("Since “<Next>”: Done");
    expect(stands("before", undefined, "en-US")).toBe("Another record “<Next>”: Done");
    const { report, work } = first(done);
    expect(reportWorkStands(report, work)).toBe("完成");
  });
});

describe("the top of a report", () => {
  it("never ends on one more", () => {
    expect(cappedReportRows([1, 2, 3], 3)).toEqual([1, 2, 3]);
    expect(cappedReportRows([1, 2, 3, 4], 3)).toEqual([1, 2, 3, 4]);
    expect(cappedReportRows([1, 2, 3, 4, 5], 3)).toEqual([1, 2, 3]);
    expect(cappedReportRows([], 3)).toEqual([]);
  });

  it("has every unfinished work and as many others as the period allows", () => {
    // Unfinished: 0, 2, 3 and 6. A week adds the first three others, which are all of them.
    expect(ordinals(reportTopWorks(reading()))).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const allDone = screenWorks().works.map((work): ReportWork => ({ ...work, state: "done" }));
    const top = (summary: Partial<ReportSummary>, works = allDone) =>
      ordinals(reportTopWorks(reading({ facts: { works }, summary })));
    expect(top({})).toEqual([0, 1, 2]);
    expect(top(DAY)).toEqual([0, 1]);
    expect(top(MONTHS)).toEqual([0, 1, 2, 3, 4]);
  });

  it("lists the one work that would be left out", () => {
    const works = screenWorks().works.map((work, index): ReportWork => ({
      ...work,
      state: index < 3 ? "open" : "done",
    }));
    expect(ordinals(reportTopWorks(reading({ facts: { works } })))).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it("is not there for a day of a few works", () => {
    const highlights = screenSummary().highlights.slice(0, 3);
    const report = reading({ summary: { ...DAY, highlights } });
    expect([reportTopWorks(report), reportTopDecisions(report)]).toEqual([[], []]);
    expect(reportTopDecisions(reading())).toHaveLength(2);
  });

  it("has three of the records that came later, each once, and counts the rest", () => {
    expect(reportLaterRecords(reading())).toMatchObject({
      first: [{ sessionId: "later-1" }, { sessionId: "w1-a" }],
      more: 7,
    });
    const none = screenWorks().works.map((work) => ({ ...work, later: [] }));
    expect(reportLaterRecords(reading({ facts: { works: none } }))).toEqual({ first: [], more: 0 });
    const twice = screenWorks().works.map((work) => ({ ...work, later: screenWorks().works[1]!.later }));
    expect(reportLaterRecords(reading({ facts: { works: twice } })).first).toHaveLength(2);
  });

  it("says of a later record what it is and whether it only changed", () => {
    const report = reading();
    const [came, changed] = report.works[1]!.work.later;
    expect(reportLaterAbout(report, came!)).toBe("通過");
    expect(reportLaterAbout(report, changed!)).toBe("驗證失敗、報告後改過");
    expect(reportLaterAbout(report, { ...changed!, unreadable: ["verification"] })).toBe(
      "驗證紀錄已經損壞，讀不出來、報告後改過",
    );
  });
});

describe("the rest of a report", () => {
  it("puts the works of more than 31 days under their projects", () => {
    const week = reading();
    expect(reportWorkGroups(week, week.works)).toEqual([{ entries: week.works }]);
    expect(reportWorkGroups(week, [])).toEqual([]);
    const { report } = first({ projectName: undefined }, { summary: MONTHS });
    const groups = reportWorkGroups(report, report.works);
    expect(groups.map(({ project, entries }) => [project, ordinals(entries)])).toEqual([
      ["無法確認專案", [0]],
      ["Bay Books", [1, 2, 3, 4, 5, 6]],
    ]);
  });

  it("says what a work leaves, and how much of it is not listed", () => {
    const report = reading();
    const left = (ordinal: number) => reportWorkLeftovers(report, report.works[ordinal]!.work);
    expect(left(0)).toEqual([
      { kind: "open-items", lead: "還沒做的：", omitted: 4, text: "<Write the returns page>（另有 4 項）" },
    ]);
    expect(left(3)).toMatchObject([{ kind: "gaps", omitted: 2, text: "<Phone not tried>（另有 2 項）" }]);
    expect(left(4)).toEqual([]);
    expect(left(6)).toMatchObject([{ kind: "earlier-gaps", omitted: 0, text: "<Old till not tried>" }]);
  });

  it("states a decision in the one work that cites all its sources, and the others across the works", () => {
    const report = reading();
    const titles = (blocks: readonly { title: string }[]) => blocks.map(({ title }) => title);
    expect(titles(reportWorkDecisions(report, report.works[0]!.block))).toEqual(["Refund to the card"]);
    expect(reportWorkDecisions(report, report.works[1]!.block)).toEqual([]);
    expect(titles(reportDecisionsAcross(report, report.works))).toEqual(["One till for both shops"]);
    // A work that has no paragraph states no decision, so its decision is listed with those across.
    expect(titles(reportDecisionsAcross(report, report.works.slice(1)))).toEqual([
      "Refund to the card",
      "One till for both shops",
    ]);
  });

  it("gives a decision without a source to no work", () => {
    const report = reading({ summary: { decisions: [{ title: "Alone", detail: "", sourceSessionIds: [] }] } });
    expect(reportDecisionsAcross(report, report.works)).toHaveLength(1);
  });

  it("says of a source no work cites what became of it", () => {
    const report = reading();
    const [followed, unknown] = report.facts.others;
    expect(reportOtherAbout(report, followed!)).toBe("<Bay Books>、驗證失敗 → 之後「<Stock count redone>」：通過");
    expect(reportOtherAbout(report, unknown!)).toBe(
      "<Bay Cafe>、通過、無法確認現況、之後接到「<Work 4>」、2 項待辦沒關",
    );
    const left = { ...followed!, state: "failure_left", leftCount: 1 } as const;
    expect(reportOtherAbout(report, left)).toBe("<Bay Books>、最後一次通過，但之前有 1 筆沒通過，沒看到後來怎麼處理");
    expect(reportOtherAbout(report, { ...left, next: undefined })).toContain("最後一次驗證失敗");
  });

  it("counts the sources it does not list", () => {
    expect(reportUnlistedSources(reading())).toEqual([
      "<Bay Cafe>：另有 5 筆，其中 1 筆還沒完成",
      "另有 2 筆已作廢，不列。",
      "另有 3 筆不在這台電腦，或專案目前不在追蹤中。",
    ]);
    expect(reportUnlistedSources(reading({ facts: { othersOmitted: [], voided: 0, unreadable: 0 } }))).toEqual([]);
  });

  it("says when the states were read in the zone of the report, or in UTC", () => {
    expect(reportStatusAsOf(reading({ summary: { timeZone: "Asia/Taipei" } }))).toBe(
      "狀態以 2026-09-20 09:02 的記錄為準",
    );
    expect(reportStatusAsOf(reading({ summary: { timeZone: undefined } }))).toBe(
      "狀態以 2026-09-20 01:02 UTC 的記錄為準",
    );
  });
});
