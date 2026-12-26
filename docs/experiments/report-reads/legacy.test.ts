import { it, expect } from "vitest"; import { appendFileSync } from "node:fs";
import { emptyReportPresentation, REPORT_SECTION_KEYS } from "../../../packages/core/src/index.js";
import { reportPresentationMarkdown } from "../../../packages/storage/src/report-presentation-export.js";
import { legacyMarkdown } from "./legacy-count.js"; import { isWorkReport } from "./report-works.js";
it("old reports: list is byte for byte, count has no id", () => {
  let seed = 7; const r = () => (seed = (seed * 48271) % 2147483647) / 2147483647, pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)]!;
  let n = 0, had = 0, a = 0, b = 0;
  for (let i = 0; i < 1000; i++) {
    const all = Array.from({ length: Math.floor(r() * 30) }, (_, k) => `sess-${i}-${k}-ABCDEF`);
    const block = (k: number) => ({ title: pick(["標題", "*x*", "a|b", "第一行\n第二行"]) + k, detail: pick(["內容。", "- 清單\n- 二", "1. 一", "<b>"]), sourceSessionIds: all.filter(() => r() < 0.2) });
    const s: any = { id: `rep-${i}`, title: "週報 #1", executiveSummary: "一句話", range: { from: "2026-09-07", to: "2026-09-13" }, ...(r() < 0.5 ? { timeZone: "Asia/Taipei" } : {}), promptVersion: pick(["report-synthesis-v4", "report-synthesis-v3", "x"]), sourceSessionIds: all };
    for (const key of REPORT_SECTION_KEYS) s[key] = Array.from({ length: Math.floor(r() * 3) }, (_, k) => block(k));
    const state = emptyReportPresentation(); state.hidden = REPORT_SECTION_KEYS.filter(() => r() < 0.15) as any; state.pinned = REPORT_SECTION_KEYS.filter(() => r() < 0.15) as any;
    if (s.highlights.length && r() < 0.4) state.overrides = [{ section: "highlights", ordinal: 0, title: "改過", detail: "改" }] as any;
    const p: any = { revision: 2, state, sources: all.filter(() => r() < 0.1).map((sessionId) => ({ sessionId, reason: pick(["changed", "voided", "missing", "untracked", "unknown"]) })) };
    for (const locale of ["zh-TW", "en-US"] as const) {
      const old = reportPresentationMarkdown(s, p, locale), count = legacyMarkdown(s, p, locale, "count"); n++;
      expect(legacyMarkdown(s, p, locale, "list")).toBe(old); expect(isWorkReport(s)).toBe(false);
      if (all.some((id) => old.includes(id))) had++;
      expect(count).not.toContain("sess"); a += old.length; b += count.length;
    }
  }
  appendFileSync("docs/experiments/report-reads/legacy.out", JSON.stringify({ n, had, oldChars: a, countChars: b }) + "\n");
});
