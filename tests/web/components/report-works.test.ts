import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { createMemoryHistory, createRouter } from "vue-router";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  REPORT_WORKS_TEXT,
  type ReportPresentation,
  type ReportPresentationState,
  type ReportSummary,
  type ReportWorks,
  type ReportWorkState,
  type WorkSessionRecord,
} from "../../../packages/core/src/index.js";
import { reportPresentationMarkdown } from "../../../packages/storage/src/report-presentation-export.js";
import SynthesisPresentation from "../../../apps/web/src/components/domain/SynthesisPresentation.vue";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { screenPresentation, screenSummary, screenWorks, WORK_SOURCES } from "../../helpers/report-works-screen.js";

const current = vi.hoisted(() => ({ data: undefined as unknown }));

vi.mock("../../../apps/web/src/stores/report-presentation", async () => {
  const { reactive, ref } = await import("vue");
  const answer = () => current.data as ReportPresentation;
  return {
    // storeToRefs takes refs only.
    useReportPresentationStore: () =>
      reactive({
        data: ref(answer()),
        state: ref(answer().state),
        error: ref(""),
        saving: ref(false),
        loading: ref(false),
        history: ref([]),
        historyTotal: ref(0),
        historyHasMore: ref(false),
        historyLoadingMore: ref(false),
        historyError: ref(""),
        setSummary: () => undefined,
      }),
  };
});
vi.mock("../../../apps/web/src/stores/reports", () => ({ useReportsStore: () => ({}) }));
vi.mock("../../../apps/web/src/components/domain/ReportBlockEditor.vue", () => ({ default: { render: () => null } }));

const page = { template: "" };
const zh = REPORT_WORKS_TEXT["zh-TW"];
const recordTitles = [...WORK_SOURCES.flat(), "other-1", "other-2"].map((id) => `Record ${id}`);

interface Shown {
  works?: ReportWorks;
  state?: Partial<ReportPresentationState>;
  summary?: ReportSummary;
}

async function render({ works = screenWorks(), state, summary = screenSummary() }: Shown = {}): Promise<string> {
  current.data = screenPresentation(works, state);
  const sessions = WORK_SOURCES.flat().map((id) => ({
    id,
    title: `Record ${id}`,
    verification: { status: "passed" },
  })) as unknown as WorkSessionRecord[];
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/sessions/:tab?", name: "sessions", component: page },
      { path: "/projects", name: "projects", component: page },
    ],
  });
  return renderToString(
    createSSRApp({ render: () => h(SynthesisPresentation, { summary, sessions, showBody: true }) }).use(router),
  );
}

function textOf(html: string): string {
  return html
    .replace(/<!--.*?-->/g, "")
    .replace(/<[^>]*>/g, "\n")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&")
    .replace(/\s*\n\s*/g, "\n")
    .trim();
}

/** The elements of `html` that `opening` begins, each with everything inside it. */
function elements(html: string, opening: RegExp): string[] {
  return [...html.matchAll(new RegExp(opening, "g"))].map((match) => {
    const tag = /^<(\w+)/.exec(match[0])![1]!;
    let depth = 0;
    for (const edge of html.slice(match.index).matchAll(new RegExp(`<(/?)${tag}[ >]`, "g"))) {
      depth += edge[1] ? -1 : 1;
      if (depth === 0) return html.slice(match.index, match.index + edge.index);
    }
    throw new Error(`Unclosed ${tag}`);
  });
}

const byTestId = (html: string, id: string) => elements(html, new RegExp(`<\\w+[^>]*data-testid="${id}"`));
const textById = (html: string, id: string) => byTestId(html, id).map(textOf).join("\n");
const works = (html: string) =>
  elements(html, /<section[^>]*data-section="highlights"/).flatMap((section) =>
    elements(section, /<div class="synthesis-block__item"/),
  );
const topRows = (html: string) =>
  elements(byTestId(html, "report-works-top")[0]!, /<tr/).map((row) =>
    elements(row, /<t[hd]/).map((cell) => textOf(cell)),
  );
const count = (text: string, part: string) => text.split(part).length - 1;

beforeEach(async () => {
  locale.value = "zh-TW";
  await loadCatalog("zh-TW");
});

describe("a report written by work (#734)", () => {
  it.each<[ReportWorkState, number, string, string]>([
    ["in_progress", 0, zh.state.in_progress, "tone-accent"],
    ["failed", 6, zh.state.failed, "tone-danger"],
    ["failure_left", 2, zh.failureLeft("passed", 2), "tone-attention"],
    ["open", 3, zh.unfinished.partial, "tone-attention"],
    ["done", 4, zh.done.passed, "tone-success"],
    ["unknown", 5, zh.state.unknown, "tone-neutral"],
  ])("says %s in its own words and color", async (state, ordinal, words, tone) => {
    const html = await render();
    const shown = elements(works(html)[ordinal]!, /<span class="report-work-state"/)[0]!;
    expect(shown).toContain(`data-state="${state}"`);
    expect(shown).toContain(tone);
    expect(textOf(shown).startsWith(words)).toBe(true);
    if (state !== "done") expect(textOf(shown).startsWith("完成")).toBe(false);
  });

  it("marks only the work that changed after the report, and says what it was then", async () => {
    const shown = works(await render());
    expect(shown.map((item) => item.includes(t("reports.workChanged")))).toEqual(shown.map((_, index) => index === 1));
    expect(textOf(shown[1]!)).toContain(zh.then(zh.status.failed, zh.after("Sign-in fixed", zh.done.passed)));
  });

  it("names the work an unfinished one was carried on in", async () => {
    expect(textOf(works(await render())[3]!)).toContain(zh.continuedIn("Work 4"));
  });

  it("lists every later record of a work under it, and says how many the top leaves out", async () => {
    const html = await render();
    const later = elements(byTestId(works(html)[1]!, "report-work-later")[0]!, /<div role="listitem"/).map(textOf);
    expect(later).toEqual([
      `Sign-in fixed\n${zh.status.passed}`,
      `Record w1-a\n${zh.status.failed}${zh.list}${zh.changedSince}`,
    ]);
    const top = textById(html, "report-later");
    expect(top).toContain(zh.moreItems(7));
    expect(top).toContain(t("reports.workLaterUnlisted", { count: 7 }));
  });

  it("says how many open items and gaps are not listed, and where to find them", async () => {
    const [first, , , open, done] = works(await render());
    expect(textById(first!, "report-work-open-items")).toBe(
      `${zh.stillOpen}\nWrite the returns page${zh.aside(zh.moreItems(4))}`,
    );
    expect(textById(open!, "report-work-gaps")).toBe(`${zh.notChecked}\nPhone not tried${zh.aside(zh.moreItems(2))}`);
    expect(first).toContain(t("reports.workOmittedNext"));
    expect(done).not.toContain(t("reports.workOmittedNext"));
  });

  it("keeps the branch and files an unfinished work stopped at with its sources", async () => {
    const [first] = works(await render());
    const folded = textOf(elements(first!, /<details/)[0]!);
    expect(folded).toContain(["returns-page", "src/returns.ts", "src/refund.ts", zh.files(5)].join("\n"));
  });

  it("lists the sources no work cites, with the state and open items of each", async () => {
    const others = textById(await render(), "report-others");
    expect(others).toContain(
      `Record other-1\nBay Books${zh.list}${zh.status.failed} → ${zh.after("Stock count redone", zh.status.passed)}`,
    );
    expect(others).toContain(
      ["Record other-2\nBay Cafe", zh.status.passed, zh.state.unknown, zh.continuedIn("Work 4"), zh.openItems(2)].join(
        zh.list,
      ),
    );
  });

  it.each<[string, Partial<ReportWorks>, string, "workOthersOmittedNext" | "workUnreadableNext" | undefined]>([
    [
      "the sources past the list",
      { voided: 0, unreadable: 0 },
      zh.projectMore("Bay Cafe", 5, 1),
      "workOthersOmittedNext",
    ],
    ["voided sources", { othersOmitted: [], unreadable: 0 }, zh.voided(2), undefined],
    ["unreadable sources", { othersOmitted: [], voided: 0 }, zh.unreadable(3), "workUnreadableNext"],
  ])("counts %s, also with nothing else to list", async (_name, changes, line, next) => {
    const others = textById(await render({ works: screenWorks({ others: [], ...changes }) }), "report-others");
    expect(others).toContain(line);
    for (const key of ["workOthersOmittedNext", "workUnreadableNext"] as const)
      expect(others.includes(t(`reports.${key}`))).toBe(key === next);
  });

  it.each([
    [0, 0, 0],
    [1, 1, 0],
    [10, 10, 0],
    [11, 11, 0],
    [12, 10, 2],
    [50, 10, 40],
  ])("of %i sources no work cites, shows %i and folds %i, with the total of all", async (listed, open, folded) => {
    const [source] = screenWorks().others;
    const others = Array.from({ length: listed }, (_, index) => ({
      ...source!,
      sessionId: `other-${index}`,
      title: `Record ${index}.`,
    }));
    for (const counted of [{}, { othersOmitted: [], voided: 0, unreadable: 0 }]) {
      const html = await render({ works: screenWorks({ others, ...counted }) });
      // The fixture counts 5 past the list, 2 voided and 3 unreadable.
      const total = listed + ("voided" in counted ? 0 : 10);
      const [section = ""] = byTestId(html, "report-others");
      expect(section === "").toBe(total === 0);
      if (total) expect(textOf(elements(section, /<h3/)[0]!)).toBe(`${zh.otherWork}\n${total}`);
      const [rest = ""] = byTestId(section, "report-others-rest");
      const ids = (part: string) => [...part.matchAll(/data-source="([^"]+)"/g)].map((match) => match[1]);
      expect(ids(section)).toEqual(others.map(({ sessionId }) => sessionId));
      expect(ids(rest)).toEqual(others.slice(open).map(({ sessionId }) => sessionId));
      expect(ids(rest)).toHaveLength(folded);
      expect(rest === "").toBe(folded === 0);
      if (!folded) continue;
      expect(rest).toMatch(/^<details(?![^>]* open)/);
      expect(textOf(elements(rest, /<summary/)[0]!)).toBe(`${t("reports.workOthersRest")}\n${folded}`);
    }
  });

  it("lists what nothing picked up with its record, the rest as a number, and the way to the open items", async () => {
    const html = await render({
      works: screenWorks({ works: screenWorks().works.map((work) => ({ ...work, laterUnread: false })) }),
    });
    const left = textById(html, "report-unhandled");
    expect(left).toContain(`Order new cups\n${zh.aside("Record other-2")}\n${zh.moreItems(6)}`);
    expect(left).toContain(zh.leftRule);
    expect(byTestId(html, "report-unhandled")[0]).toContain('href="/sessions/outstanding"');
    expect(textById(html, "report-later-unread")).toBe("");
  });

  it("does not read later links it could not finish as nothing left to do", async () => {
    const html = await render({ works: screenWorks({ unhandled: [], unhandledOmitted: 0 }) });
    expect(textById(html, "report-later-unread")).toBe(t("reports.workLaterUnreadNext"));
    expect(textById(html, "report-unhandled")).toContain(t("reports.workUnhandledUnknown"));
    expect(textOf(works(html)[5]!)).toContain(zh.unread);
  });

  it("says what came after the report cannot be told, and what to do, instead of an empty list", async () => {
    const quiet = screenWorks().works.map((work) => ({ ...work, later: [], since: undefined }));
    const html = await render({ works: screenWorks({ works: quiet, laterCount: 0, laterUnknown: true }) });
    expect(textById(html, "report-later-unknown")).toContain(zh.unknownSince);
    expect(textById(html, "report-later-unknown")).toContain(t("reports.workLaterUnknownNext"));
    expect(byTestId(html, "report-later")).toEqual([]);
  });

  it("shows every source exactly once: in a work, in the other work, or in a count", async () => {
    const facts = screenWorks();
    const html = await render({ works: facts });
    const sources = works(html).map((item) =>
      textOf(elements(item, /<ul/).find((list) => list.includes("synthesis-block__icon"))!),
    );
    const others = elements(byTestId(html, "report-others")[0]!, /<div role="listitem"/).map(textOf);
    const shown = [...sources, ...others].join("\n");
    expect(recordTitles.map((title) => count(shown, title))).toEqual(recordTitles.map(() => 1));
    const counts = [...textById(html, "report-others").matchAll(/另有 (\d+) 筆/g)].map((match) => Number(match[1]));
    expect(recordTitles.length + counts.reduce((sum, value) => sum + value, 0)).toBe(facts.sourceCount);
    expect(textById(html, "report-works-basis")).toContain(zh.workRecords(facts.sourceCount));
  });

  it.each(["zh-TW", "en-US"] as const)("has the rows of the copied report's table in %s", async (language) => {
    locale.value = language;
    await loadCatalog(language);
    const summary = screenSummary();
    const facts = screenWorks();
    const markdown = reportPresentationMarkdown(summary, screenPresentation(facts), language);
    const table = markdown
      .split("\n")
      .filter((line) => /^\|(?! ?-)/.test(line))
      .map((line) =>
        line
          .slice(1, -1)
          .split(/(?<!\\)\|/)
          .map((cell) => cell.trim().replace(/\\(.)/g, "$1")),
      );
    expect(table).toHaveLength(8);
    expect(topRows(await render({ works: facts, summary }))).toEqual(table);
  });

  it("draws no section the report leaves empty, and states a decision once in its work", async () => {
    const html = await render();
    expect([...html.matchAll(/data-section="(\w+)"/g)].map((match) => match[1])).toEqual(["highlights", "decisions"]);
    expect(textOf(works(html)[0]!)).toContain(`Refund to the card\n${zh.colon}Cash was miscounted.`);
    expect(count(textOf(html), "Cash was miscounted.")).toBe(1);
    expect(count(textOf(html), "Two were out of step.")).toBe(1);
  });

  it("keeps the menu of the decisions where each is stated in its work", async () => {
    const summary = screenSummary({ decisions: [screenSummary().decisions[0]!] });
    const html = await render({ summary });
    const decisions = elements(html, /<section[^>]*data-section="decisions"/)[0]!;
    expect(textOf(decisions)).toContain(t("reports.workDecisionsStated"));
    expect(decisions).toContain(t("presentation.actions"));
  });

  it("reads edited, pinned and hidden sections as the reader left them", async () => {
    const edited = await render({
      state: {
        pinned: ["decisions"],
        overrides: [{ section: "highlights", ordinal: 4, title: "Till moved", detail: "By hand." }],
      },
    });
    expect([...edited.matchAll(/data-section="(\w+)"/g)].map((match) => match[1])).toEqual(["decisions", "highlights"]);
    expect(textOf(works(edited)[4]!)).toMatch(/^Till moved\n/);
    expect(topRows(edited).map(([title]) => title)).toContain("Till moved");
    expect(textOf(works(edited)[3]!)).toContain(zh.continuedIn("Till moved"));
    const hidden = await render({ state: { hidden: ["highlights"] } });
    expect(works(hidden)).toEqual([]);
    expect(byTestId(hidden, "report-others")).toHaveLength(1);
  });

  it("puts the works of a long period under their projects", async () => {
    const facts = screenWorks();
    facts.works[2]!.projectName = "Bay Cafe";
    const summary = screenSummary({ range: { from: "2026-07-01", to: "2026-09-30" } });
    const headings = elements(await render({ works: facts, summary }), /<section[^>]*data-section="highlights"/).map(
      (section) => textOf(section).split("\n")[0],
    );
    expect(headings).toEqual(["Bay Books", "Bay Cafe"]);
  });
});
