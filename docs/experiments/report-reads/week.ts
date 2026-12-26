import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
type L = [string, string];
type Row = [key: string, p: number, day: string, title: L, status: string, more?: { gap?: L; next?: L; files?: string[]; from?: string; branch?: string }];
export const PROJECTS: L[] = [["潮汐命令列", "Tide CLI"], ["紙船筆記", "Paper Boat Notes"], ["山徑地圖", "Trail Map"]];
export const ROWS: Row[] = [
  ["t1", 0, "07T02", ["查出潮位表差一小時的原因", "Find why the tide table is an hour off"], "not_run", { files: ["src/tide/table.ts"] }],
  ["t2", 0, "07T07", ["改用帶時區的時間算潮位", "Compute tides with zoned times"], "failed", { files: ["src/tide/table.ts", "src/time.ts"], from: "t1" }],
  ["t3", 0, "08T03", ["修好跨日換日的潮位", "Fix tides across the date line"], "passed", { files: ["src/tide/table.ts", "src/time.ts", "tests/tide.test.ts"], from: "t2" }],
  ["t4", 0, "08T09", ["潮位表加上月相欄", "Add a moon phase column to the tide table"], "passed", {}],
  ["t5", 0, "09T02", ["潮位表可以匯出成 CSV", "Export the tide table as CSV"], "passed", { files: ["src/export/csv.ts"] }],
  ["t6", 0, "09T08", ["CSV 加上單位列", "Add a unit row to the CSV"], "partial", { from: "t5", files: ["src/export/csv.ts"], gap: ["沒有在 Windows 的試算表開過", "Not opened in a spreadsheet on Windows"], next: ["在 Windows 的試算表打開一次匯出檔", "Open the exported file once in a spreadsheet on Windows"] }],
  ["t7", 0, "10T02", ["更新相依套件", "Update dependencies"], "passed", {}],
  ["t9", 0, "12T02", ["整理指令說明", "Tidy the command help"], "not_supplied", {}],
  ["n1", 1, "07T03", ["離線草稿：先存在本機", "Offline drafts: save locally first"], "passed", { files: ["app/drafts/store.ts"], next: ["兩邊都改過時要問使用者", "Ask the person when both sides changed"] }],
  ["n2", 1, "09T05", ["離線草稿：衝突時並排比較", "Offline drafts: compare conflicts side by side"], "failed", { from: "n1", files: ["app/drafts/compare.ts"] }],
  ["n4", 1, "07T08", ["搜尋改用新的索引", "Move search to the new index"], "passed", { files: ["app/search/index.ts"] }],
  ["n5", 1, "10T03", ["搜尋索引重建變慢，先退回一半", "Index rebuild got slow, half reverted"], "failed", { from: "n4", files: ["app/search/index.ts"] }],
  ["n6", 1, "11T06", ["搜尋索引改成分批重建", "Rebuild the search index in batches"], "failed", { from: "n5", branch: "search-batches", files: ["app/search/rebuild.ts", "app/search/index.ts", "app/search/queue.ts", "tests/rebuild.test.ts"], next: ["找出第二批為什麼卡住", "Find why the second batch stalls"] }],
  ["n7", 1, "10T08", ["調整深色主題的對比", "Adjust dark theme contrast"], "partial", { gap: ["沒有看列印的樣子", "Print output not looked at"] }],
  ["n8", 1, "08T04", ["匯入舊筆記", "Import old notes"], "passed", {}],
  ["n9", 1, "09T09", ["匯入舊筆記時保留標籤", "Keep tags when importing old notes"], "passed", { from: "n8", files: ["app/import/tags.ts"] }],
  ["n10", 1, "11T02", ["修正設定頁的錯字", "Fix typos on the settings page"], "passed", {}],
  ["n11", 1, "12T05", ["附件預覽的大小", "Size of attachment previews"], "not_run", { next: ["用一張很長的圖試預覽", "Try the preview with a very tall image"] }],
  ["m1", 2, "07T05", ["地圖磚存在本機", "Cache map tiles"], "passed", { files: ["map/cache.ts"] }],
  ["m2", 2, "08T06", ["地圖磚快取有上限", "Cap the map tile cache"], "passed", { from: "m1", files: ["map/cache.ts"] }],
  ["m3", 2, "11T04", ["可以下載離線路線", "Download routes for offline use"], "partial", { files: ["map/offline.ts"], gap: ["沒有試過下載到一半斷線", "A download cut off midway was not tried"], next: ["下載中斷後可以續傳", "Resume an interrupted download"] }],
  ["m4", 2, "09T03", ["畫出海拔剖面圖", "Draw the elevation profile"], "failed", { files: ["map/profile.ts"] }],
  ["m5", 2, "11T09", ["海拔剖面圖改用取樣", "Sample the elevation profile"], "passed", { files: ["map/profile.ts", "map/sample.ts"] }],
  ["m6", 2, "10T05", ["放大縮放按鈕", "Enlarge the zoom buttons"], "passed", {}],
  ["m7", 2, "10T07", ["量測距離改用公里", "Measure distance in kilometres"], "passed", {}],
  ["m8", 2, "12T03", ["準備 GPX 匯入的測試資料", "Prepare test data for GPX import"], "not_run", {}],
  ["m10", 2, "12T08", ["更新地圖授權文字", "Update the map licence text"], "passed", {}],
  // After the report was read.
  ["n3", 1, "15T03", ["離線草稿：衝突比較修好了", "Offline drafts: conflict compare fixed"], "passed", { from: "n2", files: ["app/drafts/compare.ts"] }],
  ["m9", 2, "15T06", ["離線路線的續傳", "Resume for offline routes"], "in_progress", { from: "m3", files: ["map/offline.ts"] }],
];
export function week(lang: 0 | 1, from = "2026-09-07", to = "2026-09-13", late = true) {
  const store = new WorkIntelligenceStore(":memory:");
  const roots = PROJECTS.map((p) => { const root = mkdtempSync(join(tmpdir(), "wi-w-")); store.updateProject(store.addProject(p[lang], root).id, { status: "tracked" }); return root; });
  const id: Record<string, string> = {};
  const add = ([key, p, day, title, status, m = {}]: Row) => {
    const got = store.finalizeSession({ projectRoot: roots[p]!, idempotencyKey: key, title: title[lang], summary: title[lang], completedAt: `2026-09-${day}:00:00.000Z`, changedFiles: m.files ?? [`misc/${key}.ts`], ...(m.branch ? { git: { branch: m.branch } } : {}),
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: m.next ? [m.next[lang]] : [] }, ...(status === "not_supplied" ? {} : { verification: status === "partial" ? { status: "passed", gaps: [m.gap![lang]] } : { status } }) } as any);
    if (got.outcome !== "finalized") throw new Error(JSON.stringify(got));
    id[key] = got.session.id;
    if (m.from) store.linkSessions({ sessionId: id[key], relatedSessionId: id[m.from]!, relation: "continues", linked: true } as any);
  };
  for (const row of ROWS.slice(0, 27)) add(row);
  const rq = store.createReportSynthesisRequest({ period: "custom", from, to, timeZone: "UTC" } as any) as any;
  store.getReportSynthesisContext({ requestId: rq.request.id });
  return { store, id, request: rq.request as { id: string; sourceSessionIds: string[] }, later() { if (!late) return; for (const row of ROWS.slice(27)) add(row); store.setSessionVoid({ sessionId: id.m7!, voided: true, reason: "x" } as any); } };
}
