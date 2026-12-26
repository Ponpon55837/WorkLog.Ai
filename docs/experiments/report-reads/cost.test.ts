import { it, expect } from "vitest"; import { appendFileSync, mkdtempSync } from "node:fs"; import { tmpdir } from "node:os"; import { join } from "node:path";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js"; import { withReadProbe } from "../../../packages/storage/src/query/read-probe.js"; import { continuationsAmong } from "../../../packages/storage/src/query/link-candidates.js";
import { readReportWorks } from "./report-works.js";
const N = Number(process.env.N ?? 1000), SHAPE = process.env.SHAPE ?? "threads", out = (x: unknown) => appendFileSync(`docs/experiments/report-reads/cost-${N}-${SHAPE}.out`, JSON.stringify(x) + "\n");
it("cost", { timeout: 600_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "wi-cost-")), store = new WorkIntelligenceStore(join(dir, "a.sqlite")), db = (store as any).db;
  db.exec("PRAGMA synchronous=OFF");
  const root = mkdtempSync(join(tmpdir(), "wi-cp-")), p = store.addProject("P", root); store.updateProject(p.id, { status: "tracked" });
  const ids: string[] = [], t0 = performance.now(), start = Date.UTC(2024, 0, 1);
  // One real Session per kind, then copies of its rows: the same columns, indexes and triggers as a save.
  const cols = (table: string, skip: string[]) => (db.prepare(`SELECT name FROM pragma_table_info('${table}')`).all() as any[]).map((c) => c.name as string).filter((c) => !skip.includes(c));
  const kinds = [{ status: "passed" }, { status: "failed" }, { status: "passed", gaps: ["沒測"] }].map((verification, i) => (store.finalizeSession({ projectRoot: root, idempotencyKey: `seed${i}`, title: `合成工作 一段平常長度的標題`, summary: "虛構內容", completedAt: "2023-01-01T00:00:00.000Z", changedFiles: ["src/f.ts", "a.ts"], workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["待辦"] }, verification } as any) as any).session.id as string);
  const sc = cols("sessions", ["walk_seq", "content_seq", "change_seq"]), ic = cols("outstanding_items", ["walk_seq", "content_seq", "change_seq"]);
  const over = (list: string[], set: Record<string, string>) => list.map((c) => set[c] ?? c).join(",");
  const s1 = db.prepare(`INSERT INTO sessions (${sc.join(",")}) SELECT ${over(sc, { id: "?1", idempotency_key: "?1", title: "title || ?2", completed_at: "?3", started_at: "?3", walk_seq: "NULL", content_seq: "NULL", change_seq: "NULL" })} FROM sessions WHERE id=?4`);
  const o1 = db.prepare(`INSERT INTO outstanding_items (${ic.join(",")}) SELECT ${over(ic, { id: "?1", source_session_id: "?2", walk_seq: "NULL", change_seq: "NULL", content_seq: "NULL" })} FROM outstanding_items WHERE source_session_id=?3 LIMIT 1`);
  db.exec("BEGIN");
  for (let i = 0; i < N; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`; ids.push(id);
    s1.run(id, ` ${i}`, new Date(start + i * 3_600_000).toISOString(), kinds[i % 9 === 0 ? 1 : i % 4 === 0 ? 2 : 0]!);
    if (i % 5 === 0) o1.run(`o${i}`, id, kinds[0]!);
  }
  db.exec("COMMIT");
  for (let i = 0; i < N; i++) {
    const to = SHAPE === "fan" ? (i > 0 ? 0 : -1) : SHAPE === "chain" ? i - 1 : i % 4 ? i - 1 : i % 40 && i >= 30 ? i - 30 : -1;
    if (to >= 0) store.linkSessions({ sessionId: ids[i], relatedSessionId: ids[to]!, relation: "continues", linked: true } as any);
  }
  const seeded = Math.round((performance.now() - t0) / 1000);
  for (const size of [...new Set([24, 168, 720, Math.min(N, 10_000)])]) {
    const last = SHAPE === "fan" ? size : N - 100 >= size ? N - 100 : N, from = new Date(start + (last - size) * 3_600_000), rq = store.createReportSynthesisRequest({ period: "custom", from: from.toISOString().slice(0, 10), to: new Date(start + (last - 1) * 3_600_000).toISOString().slice(0, 10), timeZone: "UTC" } as any) as any;
    if (rq.outcome !== "report_synthesis_request") { out({ size, rq: rq.outcome }); continue; }
    const src = rq.request.sourceSessionIds as string[]; store.getReportSynthesisContext({ requestId: rq.request.id });
    const highlights = Array.from({ length: 12 }, (_, i) => ({ title: `件 ${i}`, detail: "d", sourceSessionIds: src.slice(i * 8, i * 8 + 8) })).filter((b) => b.sourceSessionIds.length);
    const s = (store.saveReportSummary({ requestId: rq.request.id, title: "t", executiveSummary: "e", themes: [], verification: [], comparison: [], risks: [], decisions: [], nextSteps: [], highlights, sourceSessionIds: src, generatedByAgent: "x", promptVersion: "report-synthesis-v5" } as any) as any).summary;
    const measure = (name: string, run: () => unknown) => { run(); let value: unknown; const times = Array.from({ length: 7 }, () => { const a = performance.now(); value = run(); return performance.now() - a; }).sort((a, b) => a - b); const { totals } = withReadProbe(db, run) as any; out({ N, shape: SHAPE, sources: src.length, name, executions: totals.executions, rows: totals.rows, bytes: totals.bytes, vmSteps: totals.vmSteps, ms: +times[3]!.toFixed(2), unbounded: totals.unbounded.map((u: any) => u.steps), chars: JSON.stringify(value).length }); return value as any; };
    measure("getReportPresentation（現在）", () => store.getReportPresentation(s.id));
    const f = measure("readReportWorks（多的）", () => readReportWorks(db, s)); out({ later: f.works.reduce((n: number, w: any) => n + w.later.length, 0), laterRead: f.laterRead });
    measure("接續鍵 continuationsAmong", () => continuationsAmong(db, JSON.stringify(src)));
  }
  out({ seeded }); store.close(); expect(1).toBe(1);
});
