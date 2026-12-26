import { it, expect } from "vitest"; import { writeFileSync, mkdirSync, appendFileSync, rmSync } from "node:fs";
import { week } from "./week.js"; import { NEW, OLD, type Written } from "./reports.js";
import { readReportWorks, isWorkReport } from "./report-works.js"; import { workReportMarkdown } from "./report-works-markdown.js"; import { legacyMarkdown } from "./legacy-count.js";
const save = (w: ReturnType<typeof week>, r: Written, version: string, only?: Set<string>) => {
  const blocks = (list: Written["themes"]) => list.map(([title, detail, keys]) => ({ title, detail, sourceSessionIds: keys.split(" ").map((k) => w.id[k]!) })).filter((b) => !only || b.sourceSessionIds.every((id) => only.has(id)));
  const s = { highlights: blocks(r.highlights), decisions: blocks(r.decisions), risks: blocks(r.risks), themes: blocks(r.themes), verification: blocks(r.verification), nextSteps: blocks(r.nextSteps) };
  const got = w.store.saveReportSummary({ requestId: w.request.id, title: r.title, executiveSummary: r.summary, comparison: [], ...s, sourceSessionIds: w.request.sourceSessionIds, generatedByAgent: "t", promptVersion: version } as any) as any;
  const summary = got.summary ?? got; if (!summary.id) throw new Error(JSON.stringify(got)); return summary;
};
it("week", () => {
  rmSync("docs/experiments/report-reads/samples", { recursive: true, force: true }); mkdirSync("docs/experiments/report-reads/samples", { recursive: true });
  for (const lang of [0, 1] as const) {
    const locale = lang ? "en-US" : "zh-TW";
    for (const [name, r, version] of [["new", NEW[lang], "report-synthesis-v5"], ["old", OLD[lang], "report-synthesis-v4"]] as const) {
      const w = week(lang), s = save(w, r, version); w.later();
      const p = w.store.getReportPresentation(s.id) as any, facts = readReportWorks((w.store as any).db, s);
      expect(isWorkReport(s)).toBe(name === "new");
      const make = (m: "count" | "list") => name === "new" ? workReportMarkdown(s, p, facts, locale, m, "2026-09-16T03:00:00Z") : legacyMarkdown(s, p, locale, m);
      if (name === "new") { expect([...s.highlights.flatMap((b: any) => b.sourceSessionIds), ...facts.others.items.map((o) => o.id)].length + facts.others.voided).toBe(27); expect(make("count")).not.toContain(w.id.t1!); }
      else expect(make("list")).toBe((w.store.exportReportPresentation({ summaryId: s.id, revision: 0, locale }) as any).content);
      for (const m of ["count", "list"] as const) writeFileSync(`docs/experiments/report-reads/samples/week-${name}-${locale}-${m}.md`, make(m));
      appendFileSync("docs/experiments/report-reads/samples/sizes.txt", `${name} ${locale} count ${make("count").length} list ${make("list").length}\n`);
    }
  }
  for (const [name, from, to] of [["day-9", "2026-09-09", "2026-09-09"], ["day-8", "2026-09-08", "2026-09-08"]] as const) {
    const w = week(0, from, to), s = save(w, { ...NEW[0], title: name === "day-9" ? "9 月 9 日" : "9 月 8 日", summary: "示範用的一句話結論。", highlights: name === "day-9" ? [["CSV 匯出", "潮位表可以存成 CSV。", "t5 t6"], ["離線草稿", "兩邊都改過時並排比較。", "n2"], ["匯入舊筆記", "標籤會留著。", "n9"], ["海拔剖面圖", "逐點畫的版本沒有通過。", "m4"]] : [["潮位表的時間修正", "跨日換日的地點算對了。", "t3"], ["匯入舊筆記", "舊筆記可以匯入。", "n8"]], risks: [], decisions: name === "day-9" ? [["草稿衝突不自動合併", "會蓋掉其中一邊。", "n2"]] : [["時間一律先換成 UTC 再算", "本機時間會重複或跳過一小時。", "t3"]] }, "report-synthesis-v5"); w.later();
    writeFileSync(`docs/experiments/report-reads/samples/${name}-zh-TW-count.md`, workReportMarkdown(s, w.store.getReportPresentation(s.id) as any, readReportWorks((w.store as any).db, s), "zh-TW", "count", "2026-09-16T03:00:00Z"));
  }
});
