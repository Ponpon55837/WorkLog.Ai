import { it, expect } from "vitest";
import { appendFileSync, mkdtempSync, readFileSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os"; import { join } from "node:path";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import * as real from "./report-works.js";

const WORLDS = Number(process.env.WORLDS ?? 1000), SEED = Number(process.env.SEED ?? 734);
const log = (x: unknown) => appendFileSync(`docs/experiments/report-reads/random-${SEED}.out`, (typeof x === "string" ? x : JSON.stringify(x)) + "\n");
function rng(seed: number) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const src = readFileSync("docs/experiments/report-reads/report-works.ts", "utf8");
// Each wrong version: [name, text, replacement]
const MUTANTS: Array<[string, string, string]> = [
  ["最後一筆改看到達順序而不是完成時間", "a.completed_at === b.completed_at ? a.walk_seq > b.walk_seq : a.completed_at > b.completed_at", "a.walk_seq > b.walk_seq"],
  ["只看最後一筆，不看沒人接的失敗（顧問原式）", "left.length > 0 ? \"failure_left\"", "false ? \"failure_left\""],
  ["related 也算後續", "l.relation = 'continues'", "l.relation IN ('continues','related')"],
  ["走進別的區塊", "(block !== undefined && (blockOf.get(child) ?? block) !== block)", "false"],
  ["用 content_seq 判定報告之後新增（顧問原式）", "row.walk_seq > R ? \"new\" : row.content_seq > R ? \"changed\"", "row.content_seq > R ? \"new\""],
  ["作廢的紀錄照算", "row && !row.voided ? row : undefined", "row"],
  ["不限報告的專案", "(?2 IS NULL OR s.project_id = ?2)", "(?2 IS NULL OR 1)"],
  ["不查專案是否追蹤中", "${TRACKED_PROJECT_SQL(\"s\")}", "1"],
  ["待辦看整件工作而不是最後一筆", "const openItems = items.get(last.id) ?? [];", "const openItems = all.flatMap((row) => items.get(row.id) ?? []);"],
  ["通過但有沒驗到的，當成通過", "status: SessionVerificationFilter; git_branch", "status: any; git_branch"],
  ["連結沒讀完仍說完成", ": !laterRead ? \"unknown\" : \"done\"", ": \"done\""],
  ["只看連結數判斷有沒有讀完", "&& new Set(edges.flatMap(({ child }) => (seeded.has(child) ? [] : child))).size <= meter - seeds.length", ""],
  ["其他漏掉作廢的筆數", "voided: rest.filter((id) => nodes.get(id)?.voided).length", "voided: 0"],
  ["其他只列未完成", "const rest = requested.filter((id) => !blockOf.has(id));", "const rest = requested.filter((id) => !blockOf.has(id)).slice(0, 3);"],
  ["之後有接續的待辦仍列為沒人處理", "|| nextOf(row) ? [] : items", "? [] : items"],
  ["失敗的後續在別的區塊時說沒看到後續", "UNFINISHED.has(row.status) && !nextOf(row)", "UNFINISHED.has(row.status) && ![...reach([row.id], ordinal)].some((id) => { const n = live(id); return n && n !== row && newer(n, row); })"],
  ["作廢的紀錄擋住後面的接續", "WHERE ${TRACKED_PROJECT_SQL(\"s\")} AND (?2 IS NULL OR s.project_id = ?2)\n    LIMIT", "WHERE s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL(\"s\")} AND (?2 IS NULL OR s.project_id = ?2)\n    LIMIT"],
  ["R 不明時當成沒有變化", "R === null ? \"unknown\"", "R === null ? \"before\""],
  ["當時的狀態在來源改過後照寫", "[\"before\"].includes(whenOf(reported))", "true"],
];
async function load(text: string, name: string) { const file = `docs/experiments/report-reads/.m-${SEED}-${name}.ts`; writeFileSync(file, text); return (await import(/* @vite-ignore */ `./.m-${SEED}-${name}.ts`)) as typeof real; }

interface S { id: string; p: number; at: string; v: string; void: boolean; ins: number; chg: number; items: string[]; out: Array<[string, string]>; ord: number }
/** The rules, straight from the text of the spec, over the facts the test made. No SQL and no code of the prototype. */
function truth(ss: Map<string, S>, tracked: boolean[], scope: number | null, requested: string[], blocks: string[][], readAt: number | null) {
  const ok = (s: S) => tracked[s.p]! && (scope === null || s.p === scope);
  const shown = (id: string) => ok(ss.get(id)!) && !ss.get(id)!.void;
  const after = (s: S, t: S) => (s.at !== t.at ? s.at > t.at : s.ord > t.ord);
  const ownerOf = (id: string) => blocks.findIndex((b) => b.includes(id));
  const closure = (from: string[], b: number) => {
    const set = new Set(from);
    for (let grew = true; grew;) { grew = false;
      for (const s of ss.values()) if (!set.has(s.id) && ok(s) && [-1, b].includes(ownerOf(s.id)) && s.out.some(([r, to]) => r === "continues" && set.has(to))) { set.add(s.id); grew = true; } }
    return [...set];
  };
  const when = (s: S) => readAt === null ? "unknown" : s.ins > readAt ? "new" : s.chg > readAt ? "changed" : "before";
  const descent = (id: string) => { const set = new Set([id]); for (let grew = true; grew;) { grew = false; for (const s of ss.values()) if (!set.has(s.id) && ok(s) && s.out.some(([r, to]) => r === "continues" && set.has(to))) { set.add(s.id); grew = true; } } return set; };
  const max = (l: S[]) => l.find((s) => l.every((t) => t === s || after(s, t)));
  const next = (s: S) => max([...descent(s.id)].filter(shown).map((id) => ss.get(id)!).filter((x) => x !== s && after(x, s)));
  const works = blocks.map((b, i) => {
    const all = closure(b, i).filter(shown).map((id) => ss.get(id)!);
    const last = max(all);
    const later = all.filter((s) => !b.includes(s.id)).map((s) => [s.id, when(s)]).sort();
    if (!last) return { state: "unknown", later };
    const left = all.filter((s) => s !== last && ["failed", "in_progress"].includes(s.v) && !next(s));
    const state = ["failed", "in_progress"].includes(last.v) ? last.v : left.length ? "failure_left" : last.items.length ? "open" : "done";
    const own = b.includes(last.id) ? undefined : max(all.filter((s) => b.includes(s.id)));
    const into = next(last) ? ownerOf(next(last)!.id) : -1;
    return { state, v: last.v, last: last.id, into, later, left: left.map((s) => s.id).sort(), open: [...last.items].sort(),
      other: all.filter((s) => s !== last).reduce((n, s) => n + s.items.length, 0), rep: own && [own.id, when(own) === "before" ? own.v : null] };
  });
  const rest = requested.filter((id) => ownerOf(id) < 0);
  const reach = requested.flatMap((id) => [...descent(id)]).filter((id) => !requested.includes(id));
  return { reach, works, others: rest.filter(shown).map((id) => [id, next(ss.get(id)!)?.id ?? null]).sort(), leftItems: requested.filter((id) => shown(id) && !works.some((w) => w.last === id) && !next(ss.get(id)!)).flatMap((id) => ss.get(id)!.items).sort(), voided: rest.filter((id) => ok(ss.get(id)!) && ss.get(id)!.void).length, gone: rest.filter((id) => !ok(ss.get(id)!)).length };
}
const shape = (r: real.ReportWorks) => ({
  works: r.works.map((w) => { const later = w.later.map((l) => [l.id, l.when]).sort(); return !w.last ? { state: w.state, later } : { state: w.state, v: w.verification, last: w.last.id, into: w.continuedIn ?? -1, later, left: w.left.map((x) => x.id).sort(), open: [...w.openItems].sort(), other: w.otherOpenItems, rep: w.reported && [w.reported.id, w.reported.status ?? null] }; }),
  others: r.others.items.map((o) => [o.id, o.next?.id ?? null]).sort(), leftItems: r.leftItems.map((x) => x.text).sort(), voided: r.others.voided, gone: r.others.unavailable,
});

it("random worlds", { timeout: 3_000_000 }, async () => {
  rmSync(`docs/experiments/report-reads/random-${SEED}.out`, { force: true });
  const mutants = [] as Array<{ name: string; read: typeof real.readReportWorks; killed: number; first?: number }>;
  for (const [i, [name, from, to]] of MUTANTS.entries()) {
    let text = src.replaceAll(from, to);
    if (text === src) throw new Error("mutant did not apply: " + name);
    if (name.startsWith("通過但有沒驗到的")) text = text.replace("AS status, s.git_branch", "AS st0, COALESCE(json_extract(s.verification_json,'$.status'),'not_supplied') AS status, s.git_branch");
    mutants.push({ name, read: (await load(text, `${i}`)).readReportWorks, killed: 0 });
  }
  const states: Record<string, number> = {}, verif: Record<string, number> = {}, whens: Record<string, number> = {};
  let store!: WorkIntelligenceStore, bad = 0, sources = 0, cut = 0, afterMoves = 0, predicate = 0;
  for (let w = 0; w < WORLDS; w += 1) {
    const r = rng(SEED * 100003 + w), pick = <T,>(l: readonly T[]) => l[Math.floor(r() * l.length)]!;
    if (w % 25 === 0) { store?.close(); store = new WorkIntelligenceStore(":memory:"); }
    const db = (store as any).db as import("node:sqlite").DatabaseSync;
    const week = w % 25, day = (d: number, h: number) => new Date(Date.UTC(2024, 0, 1 + week * 28 + d, 3 + h)).toISOString();
    const roots = [0, 1, 2].map(() => mkdtempSync(join(tmpdir(), "wi-p-")));
    const ps = roots.map((root, i) => { const p = store.addProject(`虛構專案 ${w}-${i}`, root); store.updateProject(p.id, { status: "tracked" }); return p; });
    const tracked = [true, true, true];
    const ss = new Map<string, S>(); let clock = 0, readAt: number | null = null;
    const link = (a: S, b: S, relation: string) => { const got = store.linkSessions({ sessionId: a.id, relatedSessionId: b.id, relation, linked: true } as any); if (got.outcome !== "session_link_updated") return; a.out = a.out.filter(([, t]) => t !== b.id); b.out = b.out.filter(([, t]) => t !== a.id); a.out.push([relation, b.id]); };
    const add = (at: string, statuses: string[]) => {
      const p0 = Math.floor(r() * r() * 3), p = tracked[p0] ? p0 : 0, v = pick(statuses), n = r() < 0.35 ? 1 + Math.floor(r() * 2) : 0;
      const items = Array.from({ length: n }, (_, i) => `在 Windows 上核對第 ${w}-${ss.size}-${i} 批匯入`);
      const got = store.finalizeSession({ projectRoot: roots[p], idempotencyKey: `${w}-${ss.size}`, title: `工作 ${ss.size}`, summary: "虛構內容", completedAt: at, changedFiles: ["src/a.ts"], workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: items },
        ...(v === "not_supplied" ? {} : { verification: v === "partial" ? { status: "passed", gaps: ["沒測手機"] } : { status: v, ...(r() < 0.2 && v !== "in_progress" ? {} : {}) } }) } as any);
      if (got.outcome !== "finalized") throw new Error(JSON.stringify(got));
      const s: S = { id: got.session.id, p, at, v, void: false, ins: ++clock, chg: clock, items, out: [], ord: ss.size }; ss.set(s.id, s);
      for (const other of [...ss.values()]) if (other !== s && r() < 0.28) link(s, other, r() < 0.8 ? "continues" : "related");
      return s;
    };
    const done = ["passed", "passed", "passed", "partial", "failed", "failed", "not_run", "not_supplied"];
    const n0 = r() < 0.05 ? 1 : 2 + Math.floor(r() * 9);
    for (let i = 0; i < n0; i += 1) add(day(1 + Math.floor(r() * 5), Math.floor(r() * 12)), done);
    if (r() < 0.3) { const l = [...ss.values()]; link(pick(l), pick(l), "continues"); }
    for (let i = Math.floor(r() * 3); i > 0; i -= 1) add(day(9, i), r() < 0.3 ? ["in_progress"] : done); // outside the period, before the read
    const scope = r() < 0.6 ? 0 : null;
    const day0 = day(1, 0).slice(0, 10), day1 = day(6, 0).slice(0, 10);
    const rq = store.createReportSynthesisRequest({ period: "custom", from: day0, to: day1, timeZone: "UTC", ...(scope === null ? {} : { projectId: ps[0]!.id }) } as any) as any;
    if (rq.outcome !== "report_synthesis_request") throw new Error(JSON.stringify(rq));
    const requested = rq.request.sourceSessionIds as string[];
    if (r() < 0.9) { store.getReportSynthesisContext({ requestId: rq.request.id }); readAt = clock; }
    // The Agent's blocks: a random partition, some sources left to the program.
    const k = 1 + Math.floor(r() * 4), blocks: string[][] = Array.from({ length: k }, () => []);
    for (const id of requested) if (r() < 0.8) pick(blocks).push(id);
    const given = blocks.filter((b) => b.length);
    // After the report: new records, corrections, voids, closed items, links removed, a project paused.
    const before = structuredClone({ ss: [...ss] });
    for (let i = Math.floor(r() * 5); i > 0; i -= 1) {
      const l = [...ss.values()], s = pick(l), act = r();
      if (act < 0.35) add(day(r() < 0.2 ? 3 : 8 + Math.floor(r() * 6), i), [...done, "in_progress"]);
      else if (act < 0.6) { const v = pick(["passed", "failed", "not_run"]); if (s.v !== v) { const u = store.updateSessionVerification(s.id, { status: v } as any); if (u.outcome.includes("updated")) { s.v = v; s.chg = ++clock; } } }
      else if (act < 0.75) { const u = store.setSessionVoid({ sessionId: s.id, voided: !s.void, reason: "虛構" } as any); if (u.outcome === "session_void_updated") { s.void = !s.void; s.chg = ++clock; } }
      else if (act < 0.87) { if (s.items.length) { const row = db.prepare("SELECT id, text FROM outstanding_items WHERE source_session_id = ? AND status = 'pending' LIMIT 1").get(s.id) as any; if (row && store.updateOutstandingItemStatus(row.id, "completed").outcome.includes("updated")) s.items = s.items.filter((t) => t !== row.text); } }
      else if (act < 0.94) { if (s.out.length) { const [rel, to] = s.out[0]!; store.linkSessions({ sessionId: s.id, relatedSessionId: to, relation: rel, linked: false } as any); s.out = s.out.slice(1); } }
      else { const p = 1 + Math.floor(r() * 2); tracked[p] = !tracked[p]; store.updateProject(ps[p]!.id, { status: tracked[p] ? "tracked" : "paused" }); }
    }
    void before;
    const summary = { requestId: rq.request.id, highlights: given.map((ids, i) => ({ title: `件 ${i}`, detail: "d", sourceSessionIds: ids })) };
    const want0 = truth(ss, tracked, scope, requested, given, readAt), want = JSON.stringify({ ...want0, reach: undefined });
    const raw = real.readReportWorks(db, summary), got = JSON.stringify(shape(raw));
    sources += requested.length;
    if (got !== want) { bad += 1; if (bad <= 3) log({ w, got: JSON.parse(got), want: JSON.parse(want), ss: [...ss.values()], given, readAt }); }
    // Every source once.
    const total = given.flat().length + raw.others.items.length + raw.others.voided + raw.others.unavailable;
    if (total !== requested.length) { bad += 1; log({ w, total, requested: requested.length }); }
    for (const x of raw.works) { states[x.state] = (states[x.state] ?? 0) + 1; if (x.verification) verif[x.verification] = (verif[x.verification] ?? 0) + 1; if (x.reported) afterMoves += 1; for (const l of x.later) whens[l.when] = (whens[l.when] ?? 0) + 1; }
    const beyond = new Set(want0.reach), small = real.readReportWorks(db, summary, { meter: 0 });
    if (small.laterRead && beyond.size) { bad += 1; log({ w, saidRead: true }); }
    if (small.works.some((x) => !x.laterRead)) { cut += 1; if (small.works.some((x) => x.state === "done")) { bad += 1; log({ w, cutDone: true }); } }
    for (const m of mutants) { let dead: boolean; try { dead = JSON.stringify(shape(m.read(db, summary))) !== want || m.read(db, summary, { meter: 0 }).works.some((x) => !x.laterRead && x.state === "done") || (want0.reach.length > 0 && m.read(db, summary, { meter: 0 }).laterRead); } catch { dead = true; } if (dead) { m.killed += 1; m.first ??= w; } }
    // The layout test: any old report keeps the old layout; a v5 one needs the whole shape.
    const base = { promptVersion: "report-synthesis-v5", themes: [], verification: [], comparison: [], nextSteps: [], highlights: summary.highlights } as any;
    const b0 = { title: "x", detail: "y", sourceSessionIds: [requested[0] ?? "x"] };
    const cases: Array<[any, boolean]> = [[base, true], [{ ...base, promptVersion: pick(["report-synthesis-v4", "report-synthesis-v2", "fixture-v1", "", "V5"]) }, false], [{ ...base, [pick(["themes", "verification", "comparison", "nextSteps"])]: [b0] }, false], [{ ...base, highlights: [b0, b0] }, false], [{ ...base, highlights: [{ ...b0, sourceSessionIds: [] }] }, false]];
    for (const [value, expected] of cases) { predicate += 1; if (real.isWorkReport(value) !== expected) { bad += 1; log({ w, predicate: value }); } }
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
  store.close();
  log({ WORLDS, SEED, bad, sources, cut, afterMoves, predicate, states, verif, whens });
  for (const m of mutants) log(`錯版 ${m.killed > 0 ? "抓到" : "漏掉"} ${m.killed}/${WORLDS}（第一個世界 ${m.first}）${m.name}`);
  expect(bad).toBe(0); void mutants;
});
