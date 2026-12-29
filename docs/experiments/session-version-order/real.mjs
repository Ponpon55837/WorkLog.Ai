// The model's question asked of real builds: a 1.7.36 or 1.6.86 build writes the data, each computer is upgraded at a time
// of its own, and the same history runs under every compared build.
//   node real.mjs <directory of checkouts> <old build> <first history> <count> <build to compare with> <build>...
// A checkout is a directory with packages/storage/dist. Synthetic data only. LOG=<n> prints the log of history n.
import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const [checkouts, oldName, first, count, ...names] = process.argv.slice(2);
// One clock and one source of IDs, so a history gives every build the same rows.
const RealDate = Date;
let clock = 0, ids = () => 0;
globalThis.Date = class extends RealDate { constructor(...a) { if (a.length === 0) super(clock); else super(...a); } static now() { return clock; } };
const generator = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; }; };
const hex = (n) => Array.from({ length: n }, () => Math.floor(ids() * 16).toString(16)).join("");
crypto.randomUUID = () => `${hex(8)}-${hex(4)}-4${hex(3)}-a${hex(3)}-${hex(12)}`;
syncBuiltinESMExports();
const load = (name) => import(pathToFileURL(resolve(checkouts, name, "packages/storage/dist/index.js")).href);
const old = await load(oldName), builds = [];
for (const name of names) builds.push(await load(name));

const parse = (value, fallback) => { try { return JSON.parse(value) ?? fallback; } catch { return fallback; } };
const sorted = (v) => Array.isArray(v) ? v.map(sorted).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v;
const raw = (store, id) => store.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
/** What a person reads of a Session, whichever release holds it. */
function said(store, id) {
  const r = raw(store, id), work = parse(r.work_summary_json, {}), check = parse(r.verification_json, {});
  const left = store.db.prepare("SELECT 1 FROM pragma_table_info('session_decisions') WHERE name = 'retired_at'").get();
  const decisions = store.db.prepare(`SELECT text, origin FROM session_decisions WHERE session_id = ? ${left ? "AND retired_at IS NULL" : ""} ORDER BY position, id`).all(id);
  return JSON.stringify([r.title, r.summary, work.outcomes ?? [], work.nextSteps ?? [], (work.decisions ?? []).map((d) => d.text ?? d), decisions.map((d) => [d.text, d.origin]),
    r.completed_at, r.started_at, r.git_branch, parse(r.changed_files_json, []), sorted(parse(r.changed_files_provenance_json, [])), check.status, check.summary ?? null, r.voided_at !== null]);
}
const START = RealDate.UTC(2026, 5, 1), MINUTE = 60_000, HOUR = 60 * MINUTE;
const KINDS = ["lost", "overwritten", "merge quiet", "quiet split", "neither copy"];
// Copies edited apart: which one the import left, by strategy; "across" when a 1.7.x or older build wrote one of the two.
const contains = (a, b) => [...b].every((x) => a.has(x));

function run(build, seed) {
  const random = generator(seed * 7919 + 13), pick = (a) => a[Math.floor(random() * a.length)];
  ids = generator(seed + 99);
  const directory = mkdtempSync(join(process.env.TMPDIR ?? "/tmp", "wi-real-")), projectRoot = join(directory, "orchard");
  mkdirSync(projectRoot);
  const k = seed % 4 === 0 ? 2 : 3, off = seed % 2 === 1;
  const skew = Array.from({ length: k }, () => (off ? Math.round((random() - 0.5) * 4 * HOUR) : 0));
  const older = Array(k).fill(true), log = [], bad = new Map(), early = new Set(), apart = {}, silent = [];
  let t = START, n = 0;
  // An import run by the older build is the same under every build: it is no failure of theirs, and would hide one.
  let judged = true;
  const flag = (id, kind) => judged && bad.set(id, new Set([...(bad.get(id) ?? []), kind]));
  const at = (i) => { clock = t + (i === undefined ? 0 : skew[i]); };
  const open = (mod, i) => new mod.WorkIntelligenceStore(join(directory, `${i}.db`), { backup: { directory: join(directory, `backups-${i}`) } });
  const stores = [];
  try {
    at(); for (let i = 0; i < k; i++) stores.push(open(old, i));
    const project = stores[0].addProject("Orchard", projectRoot);
    stores[0].updateProject(project.id, { status: "tracked" });
    const finalize = (store, key, more) => {
      const result = store.finalizeSession({ projectRoot, idempotencyKey: key, title: `Title ${key}`, summary: "Fictional.", startedAt: new RealDate(START - HOUR).toISOString(), completedAt: new RealDate(START).toISOString(),
        changedFiles: ["src/0.ts", "src/1.ts"], verification: { status: "passed" }, workSummary: { outcomes: ["Pruned"], scope: [], decisions: [{ text: "Plant in rows", origin: "agent_autonomous" }], verification: [], nextSteps: ["Water", "Weed"] }, ...more });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
      return result.session.id;
    };
    const resend = (store, more = {}) => finalize(store, "start", { verification: { status: "in_progress" }, ...more });
    const sessions = [];
    for (const make of [() => finalize(stores[0], "one"), () => finalize(stores[0], "two"), () => resend(stores[0])]) { t += MINUTE; at(); sessions.push(make()); }
    const started = sessions[2];
    t += MINUTE + 4 * HOUR;
    for (let i = 1; i < k; i++) { at(i); stores[i].importProjectData({ bundle: stores[0].exportProjectData({ type: "all" }) }); stores[i].updateProject(project.id, { status: "tracked" }); }
    const seen = stores.map(() => new Map(sessions.map((id) => [id, new Set()]))), truly = stores.map(() => new Map(sessions.map((id) => [id, 0]))), byOlder = stores.map(() => new Map(sessions.map((id) => [id, true])));
    const key = () => `h-${(n += 1)}`;
    const work = (store, sessionId, workSummary) => store.updateSessionWorkSummary({ sessionId, idempotencyKey: key(), mode: "patch", workSummary });
    const meta = (store, sessionId, more) => store.updateSessionMetadata({ sessionId, ...more });
    const edits = {
      title: (s, sessionId) => s.updateSessionTitle({ sessionId, title: `Title ${key()}` }),
      "title back": (s, sessionId) => s.updateSessionTitle({ sessionId, title: "Title one" }),
      summary: (s, sessionId) => s.updateSessionSummary({ sessionId, idempotencyKey: key(), mode: "replace", summary: `Summary ${n}` }),
      decisions: (s, id) => work(s, id, { decisions: [{ text: `Decided ${key()}`, origin: "agent_autonomous" }] }),
      origin: (s, id) => work(s, id, { decisions: [{ text: "Plant in rows", origin: pick(["user_requested", "agent_autonomous"]) }] }),
      steps: (s, id) => work(s, id, { nextSteps: ["Water", `Step ${key()}`] }),
      files: (s, id) => meta(s, id, { changedFiles: [`src/${key()}.ts`], changedFilesMode: "replace" }),
      sources: (s, id) => meta(s, id, { changedFiles: ["src/0.ts"], changedFilesProvenance: [{ path: "src/0.ts", sources: [pick(["git", "agent"])] }] }),
      branch: (s, id) => meta(s, id, { git: { branch: `branch-${key()}` } }),
      verification: (s, id) => s.updateSessionVerification(id, { status: pick(["passed", "failed"]), summary: `Run ${key()}` }),
      void: (s, sessionId) => s.setSessionVoid({ sessionId, voided: raw(s, sessionId).voided_at === null, reason: "Fictional." }),
    };
    const beside = {
      link: (s, sessionId) => s.linkSessions({ sessionId, relatedSessionId: pick(sessions.filter((x) => x !== sessionId)), relation: "related", linked: random() < 0.7 }),
      evidence: (s, sessionId) => s.attachEvidence({ sessionId, kind: "test", reference: `run ${key()}`, summary: "Fictional." }),
      item: (s, sessionId) => { const item = s.db.prepare("SELECT id FROM outstanding_items WHERE source_session_id = ? ORDER BY position LIMIT 1").get(sessionId); if (item) s.updateOutstandingItemStatus(item.id, pick(["completed", "pending"])); },
      "same summary": (s, sessionId) => s.updateSessionSummary({ sessionId, idempotencyKey: key(), mode: "replace", summary: raw(s, sessionId).summary }),
      "same outcomes": (s, sessionId) => work(s, sessionId, { outcomes: parse(raw(s, sessionId).work_summary_json, {}).outcomes ?? [] }),
    };
    const upgrade = (i) => { log.push(`upgrade ${i}`); at(i); stores[i].close(); stores[i] = open(build, i); older[i] = false; };
    const deliver = (x, y, strategy, streamed) => {
      judged = !older[y];
      const mod = older[y] ? old : build, bundle = stores[x].exportProjectData({ type: "all" });
      at(y); log.push(`${x} > ${y} ${strategy}${streamed ? " stream" : ""}`);
      const before = new Map(sessions.map((id) => [id, [said(stores[x], id), said(stores[y], id)]]));
      let result;
      if (streamed) {
        const input = mod.readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle, strategy })), { envelope: "request", spillPath: join(directory, `${key()}.spill`) });
        try { result = stores[y].importProjectData(input); } finally { input.dispose?.(); }
      } else result = stores[y].importProjectData({ bundle: JSON.parse(JSON.stringify(bundle)), strategy });
      if (result.conflictDetailsTruncated) throw new Error("Conflict list cut.");
      const told = new Set(result.conflictDetails.filter((c) => c.table === "sessions").map((c) => c.id));
      for (const id of sessions) {
        const [theirs, ours] = before.get(id), now = said(stores[y], id), hx = seen[x].get(id), hy = seen[y].get(id), conflict = told.has(id);
        const [tx, ty] = [truly[x].get(id), truly[y].get(id)];
        if (theirs === ours) {
          if (now !== ours) flag(id, "neither copy");
          if (!conflict) { if (tx > ty) byOlder[y].set(id, byOlder[x].get(id)); seen[y].set(id, new Set([...hx, ...hy])); truly[y].set(id, Math.max(tx, ty)); }
          continue;
        }
        const took = now === theirs, xs = contains(hx, hy), ys = contains(hy, hx);
        if (!took && now !== ours) flag(id, "neither copy");
        if (xs && !ys) { if (!took && !conflict) flag(id, strategy === "merge" ? "merge quiet" : "lost"); }
        else if (ys && !xs) { if (took) flag(id, "overwritten"); }
        else {
          const across = byOlder[x].get(id) !== byOlder[y].get(id), left = conflict ? "reported" : took === tx > ty ? "later left" : "earlier left";
          for (const group of across ? ["all", "across"] : ["all"]) { const name = `${group}, ${strategy}, ${left}`; apart[name] = (apart[name] ?? 0) + 1; }
          if (!conflict && strategy !== "merge" && took !== tx > ty) early.add(id);
          // The copy put aside has to show in what the import answers.
          if (judged && !conflict && !(took ? result.updates : result.keptLocal)?.sessions) silent.push(`${strategy} ${took ? "taken" : "kept"}`);
        }
        if (took) { byOlder[y].set(id, byOlder[x].get(id)); seen[y].set(id, new Set(hx)); truly[y].set(id, tx); }
      }
      return told;
    };
    const steps = 8 + Math.floor(random() * 12);
    for (let q = 0; q < steps; q++) {
      t += pick([1, 1000, MINUTE, 10 * MINUTE, HOUR]);
      const i = Math.floor(random() * k), u = random(), store = stores[i];
      if (u < 0.1) { if (older[i]) upgrade(i); continue; }
      if (u < 0.45) {
        const from = (i + 1 + Math.floor(random() * (k - 1))) % k, strategy = pick(["merge", "newer-wins", "newer-wins"]), streamed = random() < 0.5;
        if (!(older[i] && !older[from])) deliver(from, i, strategy, streamed);
        continue;
      }
      const names = u < 0.72 ? edits : beside, name = pick(Object.keys(names)), id = u > 0.95 ? started : pick(sessions);
      const before = new Map(sessions.map((s) => [s, said(store, s)]));
      at(i);
      if (u > 0.95) {
        // A start sent again after other writes can be refused: nothing is written, and the history goes on.
        try { resend(store, { events: [{ type: "note", summary: `Note ${key()}`, occurredAt: new RealDate(clock).toISOString() }] }); }
        catch (error) { if (error.message !== "idempotency_conflict") throw error; }
      }
      else names[name](store, id);
      log.push(`${i} ${u > 0.95 ? "resend" : name} ${sessions.indexOf(id)}`);
      for (const s of sessions) if (said(store, s) !== before.get(s)) { seen[i].set(s, new Set([...seen[i].get(s), q])); truly[i].set(s, t); byOlder[i].set(s, older[i]); }
    }
    for (let i = 0; i < k; i++) if (older[i]) { const before = sessions.map((id) => said(stores[i], id)); upgrade(i); if (sessions.some((id, j) => said(stores[i], id) !== before[j])) throw new Error("An upgrade changed content."); }
    let told;
    for (let r = 0; r < 3; r++) { told = new Set(); for (let x = 0; x < k; x++) for (let y = 0; y < k; y++) if (x !== y) { t += 1000; for (const id of deliver(x, y, "newer-wins", (x + y + r) % 2 === 0)) told.add(id); } }
    for (const id of sessions) if (!told.has(id) && new Set(stores.map((s) => said(s, id))).size > 1) flag(id, "quiet split");
    return { bad: new Map([...bad].map(([id, kinds]) => [sessions.indexOf(id), kinds])), early: new Set([...early].map((id) => sessions.indexOf(id))), apart, silent, log };
  } finally {
    for (const store of stores) try { store.close(); } catch { /* already closed */ }
    rmSync(directory, { recursive: true, force: true });
  }
}

const tally = names.map(() => ({ badHistories: 0, onlyHere: 0, onlyHereRecords: 0, fixed: 0, fixedRecords: 0, fixedKinds: {}, earlier: 0, earlierOnlyHere: 0, kinds: Object.fromEntries(KINDS.map((kind) => [kind, 0])), onlyKinds: {}, apart: {}, silent: 0, samples: [] }));
let errors = 0;
for (let seed = +first; seed < +first + +count; seed++) {
  let results;
  try { results = builds.map((build) => run(build, seed)); }
  catch (error) { errors++; if (errors < 4) console.error(seed, String(error.stack).slice(0, 700)); continue; }
  const [base] = results;
  results.forEach((result, j) => {
    const T = tally[j], only = [...result.bad.keys()].filter((id) => !base.bad.has(id));
    if (result.bad.size) T.badHistories++;
    if (!result.bad.size && base.bad.size) T.fixed++;
    for (const [id, kinds] of base.bad) if (!result.bad.has(id)) { T.fixedRecords++; for (const kind of kinds) T.fixedKinds[kind] = (T.fixedKinds[kind] ?? 0) + 1; }
    if (only.length) { T.onlyHere++; T.onlyHereRecords += only.length; if (T.samples.length < 60) T.samples.push(`${seed}:${only}:${only.map((id) => [...result.bad.get(id)])}`); }
    for (const kinds of result.bad.values()) for (const kind of kinds) T.kinds[kind]++;
    for (const id of only) for (const kind of result.bad.get(id)) T.onlyKinds[kind] = (T.onlyKinds[kind] ?? 0) + 1;
    for (const [name, times] of Object.entries(result.apart)) T.apart[name] = (T.apart[name] ?? 0) + times;
    T.silent += result.silent.length;
    if (result.early.size) T.earlier++;
    if ([...result.early].some((id) => !base.early.has(id))) T.earlierOnlyHere++;
    if (process.env.LOG === String(seed)) console.log(names[j], [...result.bad], result.log.join(" | "));
  });
}
console.log(JSON.stringify({ old: oldName, first: +first, count: +count, errors, builds: Object.fromEntries(names.map((name, j) => [name, tally[j]])) }));
