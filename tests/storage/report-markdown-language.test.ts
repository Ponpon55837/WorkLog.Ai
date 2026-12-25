import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { WorkReport } from "../../packages/core/src/index.js";
import { ReportBuilder } from "../../packages/storage/src/report-builder.js";
import { reportRiskFacts } from "../../packages/storage/src/report-wording.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

type Language = "zh-TW" | "en-US";

const WEEK = { period: "week", date: "2030-01-10", timeZone: "UTC" } as const;
/** Words a user wrote that are also the report's own: neither language may rewrite them. */
const USER_WORDS = ["Agent 提供了 verification 狀態。", "期間摘要", "記錄 9 個檔案變更", "來源證據", "Fictional 果園"];
const HAN = /[\u2E80-\u9FFF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF]/;

const stores: WorkIntelligenceStore[] = [];
const roots: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-markdown-language-"));
  roots.push(root);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Fictional 果園", root);
  store.updateProject(project.id, { status: "tracked" });
  const record = (
    title: string,
    hour: number,
    more: Partial<Parameters<WorkIntelligenceStore["finalizeSession"]>[0]> = {},
  ) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: title,
      title,
      summary: "Fictional.",
      completedAt: `2030-01-10T${hour}:00:00.000Z`,
      changedFiles: ["src/a.ts"],
      ...more,
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
  };
  record("Alpha", 15, {
    startedAt: "2030-01-02T09:00:00.000Z",
    verification: { status: "passed", gaps: ["Windows"] },
    handoffContent: "# Closing\n\nFictional.",
  });
  record("期間摘要", 14, { verification: { status: "failed", summary: "記錄 9 個檔案變更" } });
  const notes = ["來源證據", "Agent 提供了 verification 狀態。"];
  const events = notes.map((summary, index) => ({
    type: "note" as const,
    summary,
    occurredAt: `2030-01-10T12:5${index}:00.000Z`,
  }));
  record("Gamma", 13, { changedFiles: [], events });
  record("Delta", 12, { verification: { status: "not_run" }, changedFiles: ["src/a.ts", "src/b.ts"] });
  record("Epsilon", 11, { verification: { status: "in_progress" } });
  return store;
}

function download(store: WorkIntelligenceStore, language: Language, format: "markdown" | "json" = "markdown") {
  const result = store.exportReport({ ...WEEK, language, format });
  if (result.outcome !== "report_export") throw new Error(result.outcome);
  return result;
}

const withoutUserWords = (text: string) => USER_WORDS.reduce((rest, word) => rest.replaceAll(word, ""), text);
/** The dates, instants and counts of each line, dates as written. */
const numbers = (text: string) =>
  withoutUserWords(text)
    .split("\n")
    .map((line) => (line.match(/\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?|\d+/g) ?? []).sort().join(" "));
const shapes = (text: string) => text.split("\n").map((line) => /^(#{1,3} |- |\| |---)?/.exec(line)![0]);
/** Record ids and the times of writing differ on every run. */
const stable = (content: string, report: WorkReport) =>
  report.sourceSessionIds
    .reduce((rest, id, index) => rest.replaceAll(id, `S${index + 1}`), content)
    .replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "ID")
    .replace(/更新 [\d:.TZ-]+/g, "更新 NOW");

describe("the basic report's Markdown follows the language", () => {
  it("keeps the 繁體中文 report as it was", () => {
    const answer = download(setup(), "zh-TW");

    expect(stable(answer.content, answer.report)).toMatchInlineSnapshot(`
      "# Work Intelligence 工作報告

      - 報告類型：週報
      - 報告區間：2030-01-07 至 2030-01-13
      - 上一期：2029-12-31 至 2030-01-06
      - 專案範圍：所有 tracked projects
      - 時區：UTC

      ## 期間摘要

      2030-01-07 至 2030-01-13，1 個記錄中專案完成 4 個 Session，留下 6 個事件與 4 筆檔案變更 metadata。另有 1 筆進行中的工作記錄，未計入完成。

      ## 上一期比較

      | 指標 | 本期 | 上一期 | 差異 |
      | --- | ---: | ---: | ---: |
      | Sessions | 4 | 0 | +4 |
      | Events | 6 | 0 | +6 |
      | Changed files | 4 | 0 | +4 |

      Changed files 不計入列出超過 20 個檔案的 Session，這類 Session 多半混入了無關的未提交變更。

      ## 主要完成事項

      - **Alpha** — Fictional.（2030-01-10 · Fictional 果園）
      - **期間摘要** — Fictional.（2030-01-10 · Fictional 果園）
      - **Gamma** — Fictional.（2030-01-10 · Fictional 果園）
      - **Delta** — Fictional.（2030-01-10 · Fictional 果園）

      ## Verification 狀態

      | 狀態 | 筆數 |
      | --- | ---: |
      | Passed | 1 |
      | Passed（部分驗證） | 1 |
      | Failed | 1 |
      | Not run | 1 |
      | Not supplied | 1 |

      ## 風險與待確認事項

      - **Verification 尚未回報** — 1 個 Session 沒有結構化 verification；不能只根據文件內容推測結果。（來源 Session：1）
      - **Verification 明確標示未執行** — 1 個 Session 由 Agent 明確回報 verification 尚未執行；Agent 應再確認是否能補回 passed 或 failed。（來源 Session：1）
      - **Verification 失敗** — 1 個 Session 回報 failed，請回到來源工作檢查驗證事件。（來源 Session：1）
      - **Verification 部分驗證** — 1 個 Session 回報 passed，但列出未驗證的範圍（verification.gaps）；這是當時的涵蓋範圍，之後可能已由其他 Session 補驗。（來源 Session：1）
      - **Handoff snapshot 未保存** — 3 個 Session 沒有可追溯的 raw handoff snapshot。（來源 Session：3）
      - **變更檔案 metadata 未提供** — 1 個 Session 沒有 changed files metadata；請由 Agent 檢查工作樹後補回，這不代表工作沒有完成。（來源 Session：1）

      ## 決策與 Closing

      - **Agent 提供了 verification 狀態。** — Gamma（2030-01-10T12:51:00.000Z）
      - **來源證據** — Gamma（2030-01-10T12:50:00.000Z）

      ## 進行中（未計入完成）

      這些是尚未完成的工作記錄（verification 為 in_progress），不計入上方的完成數字。

      - Epsilon（更新 NOW）

      ## 跨期工作

      數字只計算這段期間完成的 Session；以下列出跨越期間邊界的工作，不重複計算。

      ### 更早開始、在這段期間完成

      - Alpha（開始 2030-01-02T09:00:00.000Z，完成 2030-01-10T15:00:00.000Z，更新 NOW）

      ## 活動趨勢

      | 日期 | Sessions | Events |
      | --- | ---: | ---: |
      | 2030-01-07 | 0 | 0 |
      | 2030-01-08 | 0 | 0 |
      | 2030-01-09 | 0 | 0 |
      | 2030-01-10 | 4 | 6 |
      | 2030-01-11 | 0 | 0 |
      | 2030-01-12 | 0 | 0 |
      | 2030-01-13 | 0 | 0 |

      ## 專案分布

      | 專案 | Sessions | Events | Source sessions |
      | --- | ---: | ---: | ---: |
      | Fictional 果園 | 4 | 6 | 4 |

      ## 來源證據

      - **Handoff snapshot** — Closing handoff 已保存為 raw snapshot。（Alpha · captured handoff）
      - **Verification Passed** — Agent 提供了 verification 狀態。 未驗證範圍 1 項。（Alpha）
      - **Changed files metadata** — 記錄 1 個檔案變更；不等同 Git commit。（Alpha · src/a.ts）
      - **Verification Failed** — 記錄 9 個檔案變更（期間摘要）
      - **Changed files metadata** — 記錄 1 個檔案變更；不等同 Git commit。（期間摘要 · src/a.ts）
      - **note event** — 來源證據（Gamma · ID）
      - **Verification 未執行** — Agent 提供了 verification 狀態。（Delta）
      - **Changed files metadata** — 記錄 2 個檔案變更；不等同 Git commit。（Delta · src/a.ts, src/b.ts）

      ---

      來源 Session IDs：S1, S2, S3, S4
      "
    `);
  });

  it("writes every fixed word in English and keeps the user's words", () => {
    const content = download(setup(), "en-US").content;

    expect(withoutUserWords(content)).not.toMatch(HAN);
    for (const expected of [
      "# Work Intelligence work report",
      "- Report type: Weekly",
      "## Verification status",
      "| Passed | 1 |\n| Passed (partially verified) | 1 |\n| Failed | 1 |\n| Not run | 1 |\n| Not reported | 1 |",
      "- **Verification failed** — 1 Session reported failed",
      "- **Handoff snapshot not saved** — 3 Sessions have no raw handoff snapshot",
      "- **Verification: Passed** — The Agent gave a verification status. 1 item not verified.",
      "- **Changed files metadata** — 2 file changes recorded",
      "- **Verification: Failed** — 記錄 9 個檔案變更 (期間摘要)",
      "- **note event** — 來源證據",
      "- **Agent 提供了 verification 狀態。** — Gamma",
      "(started 2030-01-02T09:00:00.000Z, completed 2030-01-10T15:00:00.000Z, updated ",
      "Source Session IDs: ",
    ]) {
      expect(content).toContain(expected);
    }
  });

  it("gives both languages the same lines, dates and counts", () => {
    const store = setup();
    const zh = download(store, "zh-TW").content.split("\n");
    const en = download(store, "en-US").content.split("\n");
    const summary = zh.indexOf("## 期間摘要") + 2;
    zh.splice(summary, 1);
    en.splice(summary, 1);

    expect(shapes(en.join("\n"))).toEqual(shapes(zh.join("\n")));
    expect(numbers(en.join("\n"))).toEqual(numbers(zh.join("\n")));
  });

  it("leaves the JSON export's risks and evidence in one wording", () => {
    const store = setup();
    const zh = JSON.parse(download(store, "zh-TW", "json").content) as WorkReport;
    const en = JSON.parse(download(store, "en-US", "json").content) as WorkReport;

    expect({ ...en, periodSummary: "" }).toEqual({ ...zh, periodSummary: "" });
    expect(download(store, "en-US").report.risks).toEqual(zh.risks);
  });

  it.each<[Language, string[]]>([
    [
      "zh-TW",
      [
        "本期符合條件的 Session 超過 200 筆，部分資料未納入報告。",
        "比較期間符合條件的 Session 超過 200 筆，部分資料未納入比較。",
        "Session 明細：顯示 4／共 4。",
        "- 另有 1 筆未列出",
        "來源 Session IDs：無",
      ],
    ],
    [
      "en-US",
      [
        "More than 200 Sessions match this period, so the report leaves some data out.",
        "More than 200 Sessions match the previous period, so the comparison leaves some data out.",
        "Session details: 4 of 4 shown.",
        "- 1 more not listed",
        "Source Session IDs: none",
      ],
    ],
  ])("says in %s when the report leaves data out", (language, expected) => {
    const report = download(setup(), "zh-TW").report;
    const cut: WorkReport = {
      ...report,
      sessionTruncation: { currentPeriod: true, previousPeriod: true },
      inProgress: { ...report.inProgress, total: report.inProgress.total + 1 },
      sourceSessionIds: [],
    };

    const content = new ReportBuilder().toMarkdown(
      cut,
      reportRiskFacts(cut.sessions, () => false),
      language,
    );

    for (const line of expected) expect(content).toContain(line);
  });
});

describe("the report page's risks and evidence follow the language", () => {
  function page(store: WorkIntelligenceStore, language: Language, evidenceQuery?: string) {
    const result = store.getReport({ ...WEEK, language, evidenceQuery, includeAllEvidence: true });
    if (result.outcome !== "report") throw new Error(result.outcome);
    return result;
  }

  it("words risks, hotspots and evidence in English from the same Sessions", () => {
    const store = setup();
    const zh = page(store, "zh-TW");
    const en = page(store, "en-US");
    const fixed = (report: WorkReport) =>
      [...report.risks, ...report.evidence.filter((item) => item.kind !== "event")].map(
        ({ label, detail }) => `${label} | ${detail}`,
      );

    expect(withoutUserWords(fixed(en).join("\n"))).not.toMatch(HAN);
    expect(zh.risks.map((risk) => risk.label)).toContain("熱點：src/a.ts");
    expect(en.risks.map((risk) => risk.label)).toContain("Hotspot: src/a.ts");
    expect(en.risks.map((risk) => risk.sourceSessionIds)).toEqual(zh.risks.map((risk) => risk.sourceSessionIds));
    expect(en.evidence.map((item) => [item.sessionId, item.kind, item.reference])).toEqual(
      zh.evidence.map((item) => [item.sessionId, item.kind, item.reference]),
    );
  });

  it("keeps the same evidence for a keyword in both languages", () => {
    const store = setup();
    const zh = page(store, "zh-TW", "檔案變更");
    const en = page(store, "en-US", "檔案變更");

    expect(en.evidence).toHaveLength(zh.evidence.length);
    expect(en.evidence.length).toBeGreaterThan(0);
    expect(en.evidence.map((item) => item.detail)).toContain("2 file changes recorded; not the same as a Git commit.");
  });
});
