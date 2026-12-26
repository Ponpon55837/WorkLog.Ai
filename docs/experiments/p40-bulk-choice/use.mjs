// Two computers used as a person uses them, all through the product. Rates are of one active computer-day; they are
// assumptions, stated here once and varied by `rate`. The same person sits at both, so the queues (decisions to judge,
// next steps to close) are worked through from the top on whichever computer is open, and mostly answered the same way.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { apply, content, flag, inQuestion, lib, preview, questionsOf, rowOf, rowsOfFile, timeOf, versions } from "./bulk.mjs";

export const RATES = { session: 4, decision: 1.5, item: 1.5, metadata: 0.5, sessionText: 0.3, sessionVoid: 0.05, note: 0.5, noteText: 0.15, noteStatus: 0.15, noteConfirm: 0.2, pageTitle: 0.02 };
const SAME_ANSWER = 0.9;

const RealDate = Date;
export const clock = { now: RealDate.UTC(2030, 0, 1), skew: 0 };
globalThis.Date = class extends RealDate {
  constructor(...given) {
    super(...(given.length > 0 ? given : [(clock.now += 1) + clock.skew]));
  }
  static now() {
    return (clock.now += 1) + clock.skew;
  }
};
export function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
}

let made = 0;
export function pair({ skew = 0, sessions = 20 } = {}) {
  clock.now = RealDate.UTC(2030, 0, 1); // every history starts at the same time: a clock that goes back makes the product write old time + 1
  const folder = join(lib.scratch, `use-${process.pid}-${(made += 1)}`);
  const root = join(folder, "work");
  mkdirSync(root, { recursive: true });
  const empty = join(folder, "empty.sqlite");
  if (!existsSync(empty)) new lib.WorkIntelligenceStore(empty).close();
  const [a, b] = ["A", "B"].map((name, at) => {
    const file = join(folder, name, "data.sqlite");
    mkdirSync(join(folder, name));
    copyFileSync(empty, file);
    const store = new lib.WorkIntelligenceStore(file);
    store.db.exec("PRAGMA synchronous = OFF");
    versions.install(store.db, name);
    flag.install(store.db);
    return { name, store, file, root, skew: at * skew };
  });
  a.projectId = b.projectId = a.store.addProject("Fictional", root).id;
  a.store.updateProject(a.projectId, { status: "tracked" });
  const first = Array.from({ length: sessions }, (_, n) => finalize(a, `old-${n}`));
  first.slice(0, 8).forEach((session, n) => lib.knowledge(a, `old-note-${n}`, { sessionId: session.id }));
  a.store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
  lib.expect(a.store.saveKnowledgePage({ projectRoot: root, slug: "architecture", idempotencyKey: "page", sections: [{ heading: "Fictional", content: "Text.", sourceSessionIds: [first[0].id] }] }), "knowledge_page_saved");
  take(b, a);
  b.store.updateProject(a.projectId, { status: "tracked" });
  return [a, b];
}
const finalize = (machine, key, extra) => lib.finalize(machine, key, { workSummary: { outcomes: [`Did ${key}.`], scope: ["src"], decisions: [{ text: `Keep ${key} dry.`, origin: "agent_autonomous" }], verification: ["Checked."], nextSteps: [`Measure ${key}.`] }, ...extra });
export const on = (machine) => (clock.skew = machine.skew);
export const fileOf = (machine) => (on(machine), versions.exported(machine));
export const take = (to, from, choices) => {
  const file = fileOf(from);
  on(to);
  return apply(to, file, choices);
};

/** One computer-day of work. `r`: the random numbers; `day`: for texts. `queue`: which end of the queues comes first. */
export function work(machine, r, day, rate = 1, queue = "DESC") {
  const { store, root, name } = machine;
  on(machine);
  const times = (kind) => {
    const wanted = RATES[kind] * rate;
    return Math.trunc(wanted) + Number(r() < wanted % 1);
  };
  const rows = (sql) => store.db.prepare(sql).all();
  // Mostly something recent, now and then anything.
  const recent = (list) => list[Math.min(list.length - 1, Math.trunc(r() < 0.8 ? r() * 15 : r() * list.length))];
  const step = () => (clock.now += Math.trunc(r() * 3_600_000));
  const SESSIONS = "SELECT id, voided_at FROM sessions ORDER BY completed_at DESC, id";
  const NOTES = "SELECT id, status FROM knowledge ORDER BY created_at DESC, id";
  const answerOf = (id) => ([...id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7) % 5 === 0) !== (r() > SAME_ANSWER);
  const ops = {
    session(n) {
      const note = recent(rows(NOTES));
      const extra = r() < 0.25 && note ? { [r() < 0.8 ? "appliedKnowledgeIds" : "contradictedKnowledgeIds"]: [note.id] } : {};
      finalize(machine, `${name}-${day}-${n}`, extra);
    },
    decision() {
      const row = r() < 0.9 ? rows(`SELECT d.id FROM session_decisions d JOIN sessions s ON s.id = d.session_id WHERE d.review_status = 'pending' AND d.retired_at IS NULL AND s.voided_at IS NULL ORDER BY s.completed_at ${queue}, d.id LIMIT 1`)[0] : recent(rows("SELECT d.id FROM session_decisions d JOIN sessions s ON s.id = d.session_id ORDER BY s.completed_at DESC, d.id"));
      if (row) store.reviewSessionDecision({ projectRoot: root, decisionId: row.id, reviewStatus: answerOf(row.id) ? "rejected" : "confirmed", ...(r() < 0.3 ? { reason: `Because of ${name} ${day}.` } : {}) });
    },
    item() {
      const row = r() < 0.9 ? rows(`SELECT i.id FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id WHERE i.status = 'pending' AND i.retired_at IS NULL AND s.voided_at IS NULL ORDER BY s.completed_at ${queue}, i.id LIMIT 1`)[0] : recent(rows("SELECT i.id FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id ORDER BY s.completed_at DESC, i.id"));
      if (row) store.updateOutstandingItemStatus(row.id, answerOf(row.id) ? "not_needed" : "completed");
    },
    metadata: () => store.updateSessionMetadata({ sessionId: recent(rows(SESSIONS)).id, changedFiles: [`src/${name}${day}.ts`], verification: { status: r() < 0.8 ? "passed" : "failed" } }),
    sessionText(n) {
      const { id } = recent(rows(SESSIONS));
      return r() < 0.5 ? store.updateSessionTitle({ sessionId: id, title: `Title ${name} ${day}` }) : store.updateSessionSummary({ sessionId: id, idempotencyKey: `s${name}${day}${n}`, summary: `Summary ${name} ${day}.` });
    },
    sessionVoid() {
      const { id, voided_at: voided } = recent(rows(SESSIONS));
      store.setSessionVoid({ sessionId: id, voided: voided === null, reason: "Fictional." });
    },
    note(n) {
      const old = r() < 0.15 ? recent(rows(NOTES)) : undefined;
      store.recordKnowledge({ projectRoot: root, idempotencyKey: `k${name}${day}${n}`, kind: "gotcha", title: `Note ${name} ${day} ${n}`, body: `Body ${name} ${day} ${n}.`, ...(old ? { supersedesId: old.id } : {}) });
    },
    noteText: () => store.updateKnowledge({ projectRoot: root, knowledgeId: recent(rows(NOTES)).id, body: `Edited ${name} ${day}.` }),
    noteStatus() {
      const { id, status } = recent(rows(NOTES));
      store.updateKnowledge({ projectRoot: root, knowledgeId: id, status: status === "active" ? "archived" : "active" });
    },
    noteConfirm: () => store.updateKnowledge({ projectRoot: root, knowledgeId: recent(rows(NOTES)).id, confirm: true }),
    pageTitle() {
      const { id } = store.db.prepare("SELECT id FROM knowledge_pages").get();
      const source = rows("SELECT id FROM sessions WHERE voided_at IS NULL LIMIT 1")[0].id;
      store.updateKnowledgePage({ pageId: id, title: `Page ${name} ${day}`, sections: [{ heading: "Fictional", content: `Text ${name} ${day}.`, sourceSessionIds: [source] }] });
    },
  };
  for (const kind of Object.keys(RATES)) for (let n = times(kind); n > 0; n -= 1) step(), ops[kind](n);
}

/** What an import would ask, and what is known of each row in question. */
export function asked(machine, file) {
  on(machine);
  const { listed } = preview(machine, file);
  const keys = inQuestion(listed);
  const theirs = rowsOfFile(file);
  const { db } = machine.store;
  const rows = keys.map((key) => {
    const table = key.split(" ")[0];
    const [here, sent] = [rowOf(db, key), theirs.get(key)];
    const [x, y] = [here, sent].map((row) => JSON.parse(content.contentOf(table, row.status_overridden ? { ...row, status: "active" } : row)));
    return { key, table, why: listed.get(key).also ?? listed.get(key).why, gap: RealDate.parse(timeOf(table, sent)) - RealDate.parse(timeOf(table, here)), columns: content.contentColumns(table).filter((_, i) => x[i] !== y[i]) };
  });
  return { listed, keys, rows, questions: questionsOf(db, file, keys), others: listed.size - keys.length, emptied: [...listed.values()].filter(({ why }) => why === "no version left").length };
}

const DAY = 86_400_000;
export const PATTERNS = {
  // One computer a day, in turn; the day starts with the file of the other one, one time in ten forgotten.
  daily: { days: 40, plan: (day, r) => ({ who: [[day % 2, 1]], sync: r() < 0.9 ? [[1 - (day % 2), day % 2]] : [] , first: true }) },
  weekly: { days: 56, plan: (day) => ({ who: [[0, 0.7], [1, 0.3]], sync: day % 7 === 6 ? [[1, 0], [0, 1]] : [] }) },
  monthly: { days: 90, plan: (day) => ({ who: [[0, 0.7], [1, 0.3]], sync: day % 30 === 29 ? [[1, 0], [0, 1]] : [] }) },
};
/** One run. `upgrade`: before the first exchange every row gets the start of the upgrade, `{ own author: 1 }`. `see(step)` at each import. */
export function run({ pattern, seed, rate = 1, skew = 0, upgrade = false, queue }, see) {
  const { days: all, plan } = PATTERNS[pattern];
  // The upgrade is about the first exchange only.
  const days = upgrade ? { daily: 3, weekly: 7, monthly: 30 }[pattern] : all;
  const r = random(seed * 7919 + 13);
  const both = pair({ skew });
  const imports = [];
  let met = !upgrade;
  for (let day = 0; day < days; day += 1) {
    clock.now = RealDate.UTC(2030, 1, 1) + seed + day * DAY;
    const { who, sync, first } = plan(day, r);
    const exchange = () => {
      for (const [from, to] of sync) {
        if (!met) for (const { store, name } of both) store.db.prepare("UPDATE row_versions SET vv = json_object(?, 1)").run(name);
        met = true;
        const file = fileOf(both[from]);
        const found = asked(both[to], file);
        imports.push({ day, to: both[to].name, rows: found.rows, questions: found.questions.length, others: found.others, emptied: found.emptied });
        see?.({ day, from: both[from], to: both[to], file, found });
        // The person takes what was written last, question by question.
        const gap = new Map(found.rows.map((row) => [row.key, row.gap]));
        const choices = new Map(found.questions.flatMap((question) => question.map((key) => [key, gap.get(question[0]) > 0 ? "file" : "local"])));
        on(both[to]);
        apply(both[to], file, choices);
      }
    };
    if (first) exchange();
    for (const [at, share] of who) work(both[at], r, day, rate * share, queue);
    if (!first) exchange();
  }
  const size = both[0].store.db.prepare("SELECT COUNT(*) AS n FROM row_versions").get().n;
  for (const { store } of both) store.close();
  return { imports, size };
}
