// node gen.mjs <root> <firstSeed> <count> <steps> [shrink] : random sequences judged by the responses alone.
import crypto from "node:crypto"; import { mkdirSync, mkdtempSync, rmSync, copyFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module"; import { join } from "node:path"; import { mock } from "node:test"; import { pathToFileURL } from "node:url";
const [root, first, count, STEPS, doShrink] = [process.argv[2], +process.argv[3], +process.argv[4], +process.argv[5], process.argv[6]];
const rng = (a) => () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
let uu = rng(1); const hex = (n) => Array.from({ length: n }, () => Math.floor(uu() * 16).toString(16)).join("");
crypto.randomUUID = () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`; syncBuiltinESMExports();
const T0 = Date.UTC(2030, 0, 1, 8); mock.timers.enable({ apis: ["Date"], now: T0 });
const { WorkIntelligenceStore } = await import(pathToFileURL(join(root, "packages/storage/dist/index.js")).href);
const scratch = mkdtempSync(join(process.env.HUNT_TMP, "gen-")); process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const SLUG = "architecture", FILES = ["f1", "f2", "f3", "f4"].map((f) => `src/${f}.ts`).slice(0, +(process.env.NF ?? 4));
let tpl; const NM = 3;
function template() {
  if (tpl) return tpl; const roots = [], paths = []; let bundle, id;
  for (let i = 0; i < NM; i++) {
    const r = join(scratch, `t${i}`, "harbor"); mkdirSync(r, { recursive: true }); const p = join(scratch, `t${i}`, "w.db");
    const s = new WorkIntelligenceStore(p);
    if (i === 0) { id = s.addProject("Harbor", r).id; s.updateProject(id, { status: "tracked" }); bundle = JSON.parse(JSON.stringify(s.exportProjectData({ type: "project", projectId: id }))); }
    else { s.importProjectData({ bundle: structuredClone(bundle) }); s.db.prepare("UPDATE projects SET root_path=? WHERE id=?").run(r, id); s.updateProject(id, { status: "tracked" }); }
    s.db.exec("PRAGMA wal_checkpoint(TRUNCATE)"); s.close(); roots.push(r); paths.push(p);
  }
  return (tpl = { roots, paths, id });
}
const fkOf = (files) => (files === null ? "?" : JSON.stringify([...new Set(files)].sort()));
class M {
  constructor(i, dir) { const t = template(); const p = join(dir, `${i}.db`); copyFileSync(t.paths[i], p); this.s = new WorkIntelligenceStore(p); this.db = this.s.db; this.root = t.roots[i]; this.pid = t.id; this.G = new Set(); this.tokens = []; this.files = []; }
  get page() { return { projectRoot: this.root, slug: SLUG }; }
  row() { return this.db.prepare("SELECT * FROM knowledge_pages WHERE slug=?").get(SLUG); }
  prog() { const r = this.row(); return r && JSON.stringify([r.covered_through_completed_at, r.covered_through_session_id, r.reviewed_through_revision, r.review_basis_json]); }
  facts() {
    const ses = new Map(this.db.prepare("SELECT id,changed_files_json j,changed_files_confirmed c,voided_at v,completed_at t,receipt_revision e,verification_json vj FROM sessions ORDER BY completed_at,id").all().map((r) => { const l = JSON.parse(r.j); const f = r.c === 1 || l.length ? l : null; return [r.id, { shown: r.v === null, files: f, fk: fkOf(f), t: r.t, e: r.e }]; }));
    const links = this.db.prepare("SELECT session_id l,related_session_id r FROM session_links WHERE removed_at IS NULL").all();
    const r = this.row(); const secs = r ? JSON.parse(r.sections_json).map((s) => ({ heading: s.heading, content: s.content, src: s.sourceSessionIds })) : [];
    const cited = new Set(secs.flatMap((s) => s.src)); const fo = (id) => (ses.get(id)?.shown ? ses.get(id).files : null);
    const files = new Set([...cited].flatMap((id) => fo(id) ?? [])); const lack = !secs.length || secs.some((s) => !s.src.some((id) => fo(id)?.length > 0));
    const linked = new Set(); for (const { l, r } of links) { if (cited.has(l)) linked.add(r); if (cited.has(r)) linked.add(l); }
    const matters = (id) => { const x = ses.get(id); return x.shown && !cited.has(id) && (lack || x.files === null || linked.has(id) || x.files.some((f) => files.has(f))); };
    return { ses, secs, cited, matters, version: r?.version ?? 0, requested: !!r?.update_requested_at };
  }
  probe() {
    this.db.exec("SAVEPOINT look"); try { this.db.prepare("UPDATE knowledge_pages SET update_requested_at=NULL WHERE slug=?").run(SLUG); return this.whole(); } finally { this.db.exec("ROLLBACK TO look; RELEASE look"); }
  }
  whole() { const c = this.s.getKnowledgePageContext(this.page); if (!c.sessions) return; const by = (x) => c.sessions.filter((s) => s.reasons?.includes(x)).map((s) => s.id); return { c, late: by("late"), news: by("new"), named: (c.page.reviewSections ?? []).flatMap((s) => s.sources.map((q) => q.sourceSessionId)), all: c.sessions.map((s) => s.id), truncated: c.truncated }; }
}
const OPS = [["session", 16], ["late", 10], ["files", 11], ["void", 4], ["restore", 4], ["del", 2], ["link", 5], ["unlink", 3], ["request", 2], ["read", 6], ["focus", 3], ["ronly", 4], ["mark", 16], ["fullsave", 5], ["update", 11], ["updcur", 3], ["blind", 1], ["web", 6], ["maintain", 4], ["export", 3], ["import", 6], ["sync", 4], ["moveT", 2]];
if (process.env.MODE === "hot") { const W = { session: 5, late: 18, files: 16, update: 24, mark: 20, web: 6, maintain: 6, read: 5, focus: 2, ronly: 4, void: 2, restore: 2, link: 4, unlink: 2, request: 1, fullsave: 2, updcur: 2, blind: 0, del: 1, export: 1, import: 2, sync: 2, moveT: 1 }; for (const o of OPS) o[1] = W[o[0]]; }
const TOTAL = OPS.reduce((a, [, w]) => a + w, 0);
function gen(seed) {
  const r = rng(seed * 7919); const nm = 1 + (seed % 3); const steps = [];
  const pick = () => { let k = r() * TOTAL; for (const [o, w] of OPS) if ((k -= w) < 0) return o; return "read"; };
  const pre = ["session", "session", "request", "read", "fullsave", "read", "mark"]; const intro = r() < 0.8;
  for (let i = 0; i < STEPS; i++) steps.push({ op: intro && i < pre.length ? pre[i] : pick(), m: intro && i < pre.length ? 0 : Math.floor(r() * nm), r: Array.from({ length: 8 }, r) });
  if (process.env.CHAIN) { const o = []; for (const s of steps) { if (o.length >= STEPS) break; if (o.length > 6 && r() < 0.2) { const q = (op, x = {}) => o.push({ op, m: s.m, r: Object.assign(Array.from({ length: 8 }, r), x) }); q("read"); q("update", { 7: 0 }); if (r() < 0.3) q("update", { 7: 0 }); q("mark", { 0: 0.9, 7: 0 }); } else o.push(s); } return o.slice(0, STEPS); }
  return steps;
}
function run(seed, steps, trace) {
  uu = rng(seed); const dir = mkdtempSync(join(scratch, "r-")); const ms = [0, 1, 2].slice(0, 1 + (seed % 3)).map((i) => new M(i, dir));
  let now = T0, k = 0; const names = new Map(); const nm = (id) => names.get(id) ?? id.slice(0, 4); const out = [];
  const tick = () => mock.timers.setTime((now += 60000));
  const check = (m, i, st) => {
    const f = m.facts(); if (!f.version) return; const p = m.probe(); if (!p || p.truncated) return; const listed = new Set(p.all);
    for (const [id, x] of f.ses) if (f.matters(id) && !m.G.has(`${id}|${x.fk}`) && !listed.has(id)) {
      const ever = [...m.G].some((g) => g.startsWith(id + "|")); out.push({ kind: ever ? "P2 changed since credited" : "P1 never given", i, op: st?.op, id: nm(id), m: st?.m });
    }
    const st2 = m.s.listKnowledgePages({ projectId: m.pid }).items.find((q) => q.slug === SLUG); const n = p.late.length + p.news.length;
    if (st2.newSessionCount !== n) out.push({ kind: "count differs", i, op: st?.op, a: st2.newSessionCount, n });
  };
  try {
    for (let i = 0; i < steps.length && !out.length; i++) {
      tick(); const { op, m: mi, r } = steps[i]; const m = ms[mi]; const f = m.facts(); const at = (a, x) => a[Math.floor(x * a.length)];
      const vis = [...f.ses].filter(([, x]) => x.shown).map(([id]) => id); const any = [...f.ses.keys()]; const credit = (id, fk) => m.G.add(`${id}|${fk ?? m.facts().ses.get(id)?.fk}`);
      const E = process.env.CHAIN ? 0.36 : 0.16; const fl = (a, b) => (a < 0.08 ? undefined : a < E ? [] : a < 0.75 ? [at(FILES, b)] : [at(FILES, b), at(FILES, (b * 7) % 1)]);
      let note = ""; const say = (t) => (note = t); let anyW = false;
      const fin = (completedAt, maint) => {
        const label = `s${k}`; const files = fl(r[0], r[1]);
        const res = m.s.finalizeSession({ projectRoot: m.root, idempotencyKey: `k${k++}`, title: label, summary: label, ...(files ? { changedFiles: files } : {}), ...(completedAt ? { completedAt } : {}), verification: { status: "passed" }, ...(r[2] < 0.12 && vis.length ? { relatedSessionIds: [at(vis, r[3])] } : {}), ...(maint ? { maintainedKnowledgePages: [SLUG] } : {}) });
        if (res.outcome !== "finalized") throw new Error(JSON.stringify(res)); names.set(res.session.id, label); if (maint) credit(res.session.id); say(`${label} files=${JSON.stringify(files)} at=${completedAt ?? "now"} rel=${r[2] < 0.12 && vis.length ? nm(at(vis, r[3])) : ""}`);
      };
      const past = () => new Date(T0 + Math.floor(r[4] * (now - T0))).toISOString();
      const upd = (id, x) => { try { m.s.updateSessionMetadata({ sessionId: id, ...x }); } catch (e) { say("ERR " + e.message.slice(0, 60)); } };
      const pickSecs = () => { const one = (a, b, c) => [...new Set([at(vis, a), ...(c < 0.35 ? [at(vis, b)] : [])])]; return [{ heading: "A", content: `A${i}`, sourceSessionIds: one(r[0], r[1], r[2]) }, ...(r[3] < 0.6 ? [{ heading: "B", content: `B${i}`, sourceSessionIds: one(r[4], r[5], r[6]) }] : [])]; };
      const tok = () => (m.tokens.length ? (r[7] < 0.8 ? m.tokens.at(-1) : at(m.tokens.slice(-4), r[6])) : undefined);
      const put = (t) => { t.label = `t${i}`; m.tokens.push(t); };
      const creditRead = (t) => { for (const g of t.list) m.G.add(g); };
      const written = (secs) => { for (const id of secs.flatMap((s) => s.sourceSessionIds)) if (!f.cited.has(id)) credit(id); };
      const readTok = (kind, c, ids) => { const seen = m.facts(); const list = [...ids].map((id) => `${id}|${seen.ses.get(id)?.fk}`); put({ kind, token: c.reviewToken, list, news: c.news ?? [], v0: f.version === 0 && kind === "read" ? [...f.ses].filter(([id, x]) => x.shown && !ids.has(id)).map(([id, x]) => `${id}|${x.fk}`) : [] }); };
      if (op === "session") fin(); else if (op === "late") fin(past()); else if (op === "maintain") fin(r[5] < 0.5 ? past() : undefined, true);
      else if (op === "files" && any.length) { const id = at(any, r[2]); const files = fl(Math.max(r[0], 0.1), r[1]); upd(id, { changedFiles: files, changedFilesMode: "replace" }); say(`${nm(id)} -> ${JSON.stringify(files)}`); }
      else if (op === "moveT" && any.length) { const id = at(any, r[2]); upd(id, { completedAt: past() }); say(`${nm(id)} time`); }
      else if (op === "void" && vis.length) { const id = at(vis, r[0]); m.s.setSessionVoid({ sessionId: id, voided: true, reason: "x" }); say(nm(id)); }
      else if (op === "restore") { const v = any.filter((id) => !f.ses.get(id).shown); if (v.length) { const id = at(v, r[0]); m.s.setSessionVoid({ sessionId: id, voided: false }); say(nm(id)); } }
      else if (op === "del" && any.length) { const id = at(any, r[0]); if (f.ses.get(id).shown) m.s.setSessionVoid({ sessionId: id, voided: true, reason: "x" }); m.s.deleteSession(id); say(nm(id)); }
      else if ((op === "link" || op === "unlink") && vis.length > 1) { let a = at(vis, r[0]), b = at(vis, r[1]); if (op === "unlink") { const l = m.db.prepare("SELECT session_id a,related_session_id b FROM session_links WHERE removed_at IS NULL").all(); if (l.length) ({ a, b } = at(l, r[0])); } if (a !== b) { m.s.linkSessions({ sessionId: a, relatedSessionId: b, relation: "related", linked: op === "link" }); say(`${nm(a)}-${nm(b)}`); } }
      else if (op === "request") m.s.requestKnowledgePageUpdate(m.page);
      else if (op === "read" && m.row()) { const w = m.whole(); if (w) { const nw = f.requested || !f.version ? w.all.slice().reverse() : w.news; readTok("read", { reviewToken: w.c.reviewToken, news: nw }, new Set([...w.all, ...w.named, ...[...f.cited].filter((id) => f.ses.get(id)?.shown)])); say(`late=${w.late.map(nm)} new=${w.news.map(nm)} named=${w.named.map(nm)}`); } }
      else if (op === "ronly" && m.row()) { const c = m.s.getKnowledgePageContext({ ...m.page, reviewOnly: true }); if (c.sessions) { const nid = [...c.sessions, ...(c.unmappedSessions ?? [])].map((s) => s.id); const th = c.checkedThroughCandidate ?? c.sessions.filter((s) => s.reasons?.includes("new")).at(-1)?.id; const srcs = (c.page.reviewSections ?? c.sections ?? []).flatMap((s) => (s.changedSources ?? s.sources ?? []).map((q) => q.sourceSessionId)); const ids = new Set([...nid, ...srcs, ...[...f.cited].filter((id) => f.ses.get(id)?.shown)]); readTok("ronly", { reviewToken: c.reviewToken, news: th ? [th] : [] }, ids); if (f.version === 0) m.tokens.at(-1).v0 = [...f.ses].filter(([id, x]) => x.shown && !ids.has(id)).map(([id, x]) => `${id}|${x.fk}`); say(`ids=${nid.map(nm)} srcs=${srcs.map(nm)} thru=${th && nm(th)}`); } }
      else if (op === "focus" && f.version) { const c = m.s.getKnowledgePageContext({ ...m.page, headings: ["A"] }); readTok("focus", c, new Set()); }
      else if (op === "mark" && m.row()) { let t = tok(); if (!t || r[0] < 0.5) { const w = m.whole(); if (w) { readTok("read", { reviewToken: w.c.reviewToken, news: f.requested || !f.version ? w.all.slice().reverse() : w.news }, new Set([...w.all, ...w.named, ...[...f.cited].filter((id) => f.ses.get(id)?.shown)])); t = m.tokens.at(-1); } } if (t) { const th = r[1] < 0.75 ? t.news.at(-1) : r[1] < 0.88 ? at(t.news, r[2]) : undefined; const before = m.prog(); const res = m.s.markKnowledgePageChecked({ ...m.page, reviewToken: t.token, ...(th ? { throughSessionId: th } : {}) }); const moved = m.prog() !== before; if (moved || (res.outcome === "knowledge_page_checked" && !res.warnings)) creditRead(t); say(`${t.label}(${t.kind}) thru=${th && nm(th)} ${res.outcome}${res.warnings ? " WARN" : ""} moved=${moved}`); } }
      else if (["fullsave", "update", "updcur"].includes(op) && m.row() && vis.length) {
        const t = tok(); if (t) { const secs = pickSecs(); const cur = op === "updcur" ? t.news.at(-1) : undefined; const before = m.prog();
          const useOld = f.secs.length && r[3] < 0.3; const body = op === "fullsave" ? secs : [useOld ? { heading: f.secs[0].heading, content: `C${i}`, sourceSessionIds: f.secs[0].src } : secs.at(-1)];
          const res = m.s.saveKnowledgePage({ ...m.page, idempotencyKey: `v${i}`, reviewToken: t.token, ...(op === "fullsave" ? { sections: body } : { upsertSections: body }), ...(cur ? { checkedThroughSessionId: cur } : {}) });
          const ok = res.outcome === "knowledge_page_saved"; if (ok) { written(body); if (f.version === 0) for (const g of t.v0) m.G.add(g); const mv = op !== "update"; if (mv && !(res.warnings ?? []).some((w) => /not advanced/.test(w))) creditRead(t); else if (mv && m.prog() !== before && /not listed yet/.test(String(res.warnings))) creditRead(t); if (res.reviewToken) put({ ...t, kind: "receipt", token: res.reviewToken }); }
          say(`${t.label}(${t.kind}) ${body.map((s) => `${s.heading}:[${s.sourceSessionIds.map(nm)}]`)} cur=${cur && nm(cur)} ${res.outcome} ${(res.warnings ?? []).map((w) => w.slice(0, 32))}`); } }
      else if (op === "blind" && m.row() && vis.length) { const secs = pickSecs(); const res = m.s.saveKnowledgePage({ ...m.page, idempotencyKey: `v${i}`, sections: secs }); if (res.outcome === "knowledge_page_saved") written(secs); say(secs.map((s) => `${s.heading}:[${s.sourceSessionIds.map(nm)}]`) + res.outcome); }
      else if (op === "web" && m.row() && vis.length) {
        let secs = pickSecs(); if (f.version && r[7] < 0.4) secs = f.secs.map((s, j) => ({ heading: s.heading, content: `W${i}`, sourceSessionIds: j ? s.src : s.src })).filter((s) => s.sourceSessionIds.every((id) => f.ses.get(id)?.shown)); if (!secs.length) secs = pickSecs();
        const pre = f.version ? m.probe() : undefined; const res = m.s.updateKnowledgePage({ pageId: m.row().id, title: "T", sections: secs });
        if (res.outcome === "knowledge_page_updated") { const g = m.facts(); const late = new Set(pre?.late ?? []), news = new Set(pre?.news ?? []);
          if (!pre?.truncated) for (const id of vis) { if (f.version) { if (f.cited.has(id)) continue; if (!g.cited.has(id)) { if (late.has(id)) continue; if (!news.has(id) && !f.matters(id) && g.matters(id)) continue; } } credit(id); } }
        say(secs.map((s) => `${s.heading}:[${s.sourceSessionIds.map(nm)}]`) + res.outcome); }
      else if (op === "export" || op === "sync") { const file = { from: mi, bundle: JSON.parse(JSON.stringify(m.s.exportProjectData({ type: "project", projectId: m.pid }))), G: new Set(m.G), secs: JSON.stringify(f.secs) }; for (const o of ms) if (o !== m) o.files.push(file); if (op === "sync" && ms.length > 1) { const o = ms[(mi + 1) % ms.length]; anyW = imp(o, file); say(`-> m${(mi + 1) % ms.length} ${anyW}`); if (!out.length) check(o, i, steps[i]); } }
      else if (op === "import" && m.files.length) { const file = r[0] < 0.7 ? m.files.at(-1) : at(m.files, r[1]); say(`from m${file.from} ` + imp(m, file)); }
      function imp(o, file) {
        const load = () => { tick(); return o.s.importProjectData({ bundle: structuredClone(file.bundle), strategy: "newer-wins" }); };
        try { load(); } catch (e) { return "ERR " + e.message.slice(0, 80); }
        if (JSON.stringify(o.facts().secs) === file.secs) for (const g of file.G) o.G.add(g);
        const snap = () => { const r2 = o.row(); return JSON.stringify([r2 && { ...r2, update_requested_at: 0 }, o.db.prepare("SELECT id,receipt_revision,updated_at FROM sessions ORDER BY id").all()]); };
        const a = snap(); const req = o.row()?.update_requested_at; load(); if (snap() !== a && o.row()?.update_requested_at === req) out.push({ kind: "second import writes", i, a, b: snap() }); return "ok";
      }
      if (trace) console.log(`${String(i).padStart(2)} m${mi} ${op} ${note}`);
      if (!out.length) check(m, i, steps[i]);
      if (process.env.MASK && op === 'mark' && /receipt/.test(note) && out.length && out.every((o) => /^P/.test(o.kind))) { out.length = 0; globalThis.masked = (globalThis.masked ?? 0) + 1; const g = m.facts(); for (const [id, x] of g.ses) m.G.add(`${id}|${x.fk}`); }
    }
    if (!out.length) for (const [mi, m] of ms.entries()) { // drain
      if (!m.facts().version) continue; let n = 0, w; const ex = [];
      for (;;) { tick(); w = m.whole(); const f = m.facts(); if (f.requested) { if (n++ > 12) break; m.s.saveKnowledgePage({ ...m.page, idempotencyKey: `d${n}-${mi}`, reviewToken: w.c.reviewToken, sections: f.secs.map((s) => ({ heading: s.heading, content: "d" + n, sourceSessionIds: s.src.filter((id) => f.ses.get(id)?.shown) })) }); if (m.facts().requested) { out.push({ kind: "request not cleared", m: mi }); break; } continue; }
        const rw = m.row(), kw = JSON.parse(rw.review_basis_json ?? "{}")?.w ?? rw.reviewed_through_revision; const named = w.named.filter((id) => f.ses.get(id)?.shown && f.ses.get(id).e > kw); const e = m.s.exportProjectData({ type: "project", projectId: m.pid }).tables.knowledge_pages[0]; ex.push(e.covered_through_completed_at ?? "");
        if (!w.late.length && !w.news.length && (!named.length || n > 6)) { if (named.length) { const b = m.row().review_basis_json; out.push({ kind: "named forever", m: mi, named: named.map(nm), b: JSON.parse(b)?.w }); } break; }
        if (n++ > 12) { out.push({ kind: "never ends", m: mi, late: w.late.map(nm), news: w.news.map(nm) }); break; }
        const th = w.news.at(-1); m.s.markKnowledgePageChecked({ ...m.page, reviewToken: w.c.reviewToken, ...(th ? { throughSessionId: th } : {}) }); }
      if (ex.some((x, j) => j && x < ex[j - 1])) out.push({ kind: "export position goes back", m: mi, ex });
    }
  } finally { for (const m of ms) m.s.close(); rmSync(dir, { recursive: true, force: true }); }
  return out;
}
const t0 = performance.now(); const found = []; let done = 0;
for (let seed = first; seed < first + count; seed++) { let o; try { o = run(seed, gen(seed)); } catch (e) { o = [{ kind: "CRASH " + e.message.slice(0, 160), stack: e.stack.split("\n")[1] }]; } done++; if (o.length) { found.push([seed, o[0]]); console.log(`seed ${seed} ${JSON.stringify(o[0]).slice(0, 400)}`); } if (performance.now() - t0 > 55000) break; }
console.log(`DONE ${root.split("/").at(-1)} seeds ${first}..${first + done - 1} bad ${found.length} masked ${globalThis.masked ?? 0} ${Math.round(performance.now() - t0)}ms`);
if (doShrink) { const s = +doShrink || found[0]?.[0]; if (s !== undefined) { let st = gen(s); const want = run(s, st)[0]; if (want) { const same = (x) => { try { return run(s, x)[0]?.kind === want.kind; } catch { return false; } }; st = st.slice(0, (want.i ?? st.length - 1) + 1); if (!same(st)) st = gen(s); let ch = true; while (ch && performance.now() - t0 < 110000) { ch = false; for (let i = st.length - 1; i >= 0; i--) { const c = st.toSpliced(i, 1); if (same(c)) { st = c; ch = true; } } } console.log(`--- shrunk seed ${s}`, JSON.stringify(run(s, st, true)[0])); } } }
