// Computers that edit through the product and import each other's files, and the truth of what each has seen.
//
// The truth is a tree of the edits people made: every edit of a row is a node whose parents are the edits the row showed
// on that computer. A copy is newer than another when it holds an edit made on top of all the other's. No counter, no
// author and no trigger is read: nodes come from comparing rows in JavaScript before and after each operation. What an
// import writes by itself is not an edit of anybody, so it adds no node.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { content, lib, versions } from "./lab.mjs";

const { TABLES, sameButCleared } = content;
const { contentsOf, vectorsOf, exported, importFile, install } = versions;

/** A clock that only moves when it is read, and can be behind on one computer. */
const RealDate = Date;
const clock = { now: RealDate.UTC(2030, 0, 1), skew: 0 };
export function useClock() {
  globalThis.Date = class extends RealDate {
    constructor(...given) {
      super(...(given.length > 0 ? given : [(clock.now += 1) + clock.skew]));
    }
    static now() {
      return (clock.now += 1) + clock.skew;
    }
  };
}

export function random(seed) {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** A new store of the current schema. The migrations take most of the time of a short history, so they run once. */
function newStore(file) {
  const made = join(lib.scratch, "empty.sqlite");
  if (!existsSync(made)) new lib.WorkIntelligenceStore(made).close();
  copyFileSync(made, file);
  const store = new lib.WorkIntelligenceStore(file);
  store.db.exec("PRAGMA synchronous = OFF");
  return store;
}

export class World {
  constructor(name, count, mode, { skew = 0, rule, authors = "ABC" } = {}) {
    Object.assign(this, { mode, rule, parents: [], found: { overwritten: new Set(), missed: new Set(), "false divergence": new Set(), silent: new Set(), "changed by an import": new Set(), "listed, and changed": new Set() }, imports: 0 });
    // One folder for all: the same path on every computer, so a file needs no mapping.
    this.root = join(lib.scratch, name, "work");
    mkdirSync(this.root, { recursive: true });
    this.machines = Array.from({ length: count }, (_, index) => ({
      name: "ABC"[index],
      store: newStore(join(lib.scratch, name, `${"ABC"[index]}.sqlite`)),
      heads: new Map(),
      // Rows whose content an import made itself: no person's edit, so the truth above does not know it.
      touched: new Set(),
      skew: index === 1 ? skew : 0,
      root: this.root,
    }));
    this.machines.forEach((machine, index) => install(machine.store.db, authors[index]));
    const [first] = this.machines;
    const { id } = first.store.addProject("Fictional", this.root);
    this.projectId = id;
    first.store.updateProject(id, { status: "tracked" });
  }

  /** The other computers take the first one's file, as a second computer starts. */
  share() {
    const [first, ...others] = this.machines;
    for (const machine of others) {
      this.import(machine, this.export(first));
      machine.store.updateProject(this.projectId, { status: "tracked" });
    }
  }

  /** `deletes`: a permanent deletion. What it empties in the rows that stay is no edit of them. */
  edit(machine, run, { deletes = false } = {}) {
    const before = contentsOf(machine.store.db);
    clock.now += 1000;
    clock.skew = machine.skew;
    const result = run(machine.store, machine);
    for (const [key, value] of contentsOf(machine.store.db)) {
      if (before.get(key) === value) continue;
      if (deletes && before.has(key)) continue;
      machine.touched.delete(key);
      this.parents.push(machine.heads.get(key) ?? new Set());
      machine.heads.set(key, new Set([this.parents.length - 1]));
    }
    return result;
  }

  export(machine) {
    clock.skew = machine.skew;
    return { ...exported(machine), heads: new Map(machine.heads), touched: new Set(machine.touched), contents: contentsOf(machine.store.db), from: machine.name };
  }

  /** Whether every edit of `older` is in the past of (or is) one of `newer`. */
  includes(newer, older) {
    const past = new Set();
    const open = [...newer];
    while (open.length > 0) {
      const node = open.pop();
      if (past.has(node)) continue;
      past.add(node);
      open.push(...this.parents[node]);
    }
    return [...older].every((node) => past.has(node));
  }

  import(machine, file) {
    const { db } = machine.store;
    const before = contentsOf(db);
    clock.now += 1000;
    clock.skew = machine.skew;
    this.imports += 1;
    const { listed, verdicts } =
      this.mode === "product" ? productImport(machine, file) : importFile(machine, file, this.mode, { rule: this.rule });
    const after = contentsOf(db);
    const note = (kind, key) => this.found[kind].add(`${file.from}->${machine.name} ${key}`);
    for (const [key, theirs] of file.heads) {
      // Which decisions and items a Session has goes with the Session: a row that is gone on one side is no version of it.
      if (!file.contents.has(key) || (before.has(key) && !after.has(key))) continue;
      const ours = before.has(key) ? machine.heads.get(key) : undefined;
      if (!ours) {
        if (after.has(key)) machine.heads.set(key, theirs);
        if (file.touched.has(key)) machine.touched.add(key);
        continue;
      }
      const [was, sent, now] = [before.get(key), file.contents.get(key), after.get(key)];
      const [up, down] = [this.includes(theirs, ours), this.includes(ours, theirs)];
      if (listed.has(key) && (up || down)) note("false divergence", key);
      const byImport = (on) => {
        note("changed by an import", key);
        if (on) machine.touched.add(key);
      };
      const wasTouched = machine.touched.has(key);
      if (was === sent) machine.heads.set(key, new Set([...ours, ...theirs]));
      // The rule kept the row as it was, and a follow-up write of the same import changed it all the same.
      else if (now !== was && verdicts && verdicts.get(key) !== "apply") {
        byImport(true);
        if (listed.has(key)) note("listed, and changed", key);
      } else if (now !== was && now !== sent) byImport(true);
      else if (now === sent && !up) note(file.touched.has(key) ? "changed by an import" : "overwritten", key);
      else if (now === was && up && !down && !listed.has(key)) {
        // Taken and then written again by the same import, or never taken.
        if (verdicts?.get(key) === "apply" || wasTouched) byImport(true);
        else note("missed", key);
      } else if (!up && !down && !listed.has(key)) note("silent", key);
      if (now === sent && was !== sent && file.touched.has(key)) machine.touched.add(key);
      else if (now === sent && was !== sent) machine.touched.delete(key);
      if (was !== sent && (now === sent || (up && !listed.has(key)))) machine.heads.set(key, theirs);
    }
    machine.listed = listed;
    return listed;
  }

  state() {
    return this.machines.map(({ store }) => JSON.stringify([rowsOf(store.db), [...vectorsOf(store.db)]])).join();
  }

  /** Every computer imports every other's current file until a whole round writes nothing. */
  settle(limit = 12) {
    const list = new Map();
    for (let round = 1; round <= limit; round += 1) {
      const before = this.state();
      for (const from of this.machines)
        for (const to of this.machines)
          if (from !== to) list.set(`${from.name}${to.name}`, this.import(to, this.export(from)));
      if (this.state() === before) return { rounds: round - 1, listed: list };
    }
    return { rounds: Infinity, listed: list };
  }

  /** Compares every two computers after `settle`. */
  compare(listed) {
    const result = { "equal vectors, other content": 0, "other content, not listed": 0, "on one computer only": 0, "listed rows": 0, "a reference empty on one side": 0, columns: new Map() };
    const seen = this.machines.map(({ store }) => ({ contents: contentsOf(store.db), vectors: vectorsOf(store.db), rows: rowsOf(store.db) }));
    for (let i = 0; i < seen.length; i += 1)
      for (let j = i + 1; j < seen.length; j += 1) {
        const [x, y] = [seen[i], seen[j]];
        const names = this.machines[i].name + this.machines[j].name;
        for (const key of new Set([...x.contents.keys(), ...y.contents.keys()])) {
          const [left, right] = [x.rows[key], y.rows[key]];
          const isListed = (each) => listed.get(names)?.has(each) || listed.get(names[1] + names[0])?.has(each);
          // Which rows a Session has, their places and their words go with the Session: with it they stay apart.
          const { session_id: session, source_session_id: source } = left ?? right;
          const withSession = isListed(`sessions ${key.startsWith("session_decisions") ? session : source}`);
          if (!left || !right) {
            if (!withSession) result["on one computer only"] += 1;
            continue;
          }
          const differs = x.contents.get(key) !== y.contents.get(key);
          const equal = JSON.stringify(sorted(x.vectors.get(key))) === JSON.stringify(sorted(y.vectors.get(key)));
          const known = isListed(key);
          if (known) result["listed rows"] += 1;
          if (differs && !isListed(key) && sameButCleared(key.split(" ")[0], x.contents.get(key), y.contents.get(key))) {
            result["a reference empty on one side"] += 1;
            continue;
          }
          if (differs && equal) result["equal vectors, other content"] += 1;
          if (differs && !known) result["other content, not listed"] += 1;
          if (!known && !withSession)
            for (const column of Object.keys(left))
              if (left[column] !== right[column]) {
                const name = `${key.split(" ")[0]}.${column}`;
                result.columns.set(name, (result.columns.get(name) ?? 0) + 1);
              }
        }
      }
    return result;
  }

  close() {
    for (const { store } of this.machines) store.close();
  }
}
const sorted = (vv) => vv && Object.entries(vv).sort(([a], [b]) => (a < b ? -1 : 1));

/** Every exported column but the ones each computer keeps for itself. */
function rowsOf(db) {
  return Object.fromEntries(
    TABLES.flatMap((table) => {
      const local = new Set([...(lib.LOCAL_DERIVED_FIELDS[table] ?? []), "content_updated_at"]);
      const columns = lib.PROJECT_DATA_EXPORT_COLUMNS[table].filter((column) => !local.has(column));
      return db.prepare(`SELECT ${columns.join(", ")} FROM ${table} ORDER BY id`).all().map((row) => [`${table} ${row.id}`, { ...row }]);
    }),
  );
}

/** The product as it is, by its times. Its content conflicts are its list. */
function productImport(machine, file) {
  const result = machine.store.importProjectData({ bundle: file.bundle, strategy: "newer-wins" });
  return { listed: new Set((result.conflictDetails ?? result.conflicts?.details ?? []).map(({ table, id }) => `${table} ${id}`)) };
}

const text = (step) => `Text ${step}`;
const pick = (list, below) => list[below(list.length)];
const rows = (store, sql) => store.db.prepare(sql).all();
const SECTIONS = (session, step) => [{ heading: "Fictional", content: text(step), sourceSessionIds: [session] }];

/** The operations after which an import writes a row a second time, or not as the file has it. */
export const FOLLOWED = ["knowledge text", "knowledge status", "knowledge status", "knowledge superseded", "knowledge confirm", "knowledge confirmation withdrawn", "decision review", "decision verdict taken back"];

export function seedRows(world) {
  const [first] = world.machines;
  world.edit(first, (store, machine) => {
    const sessions = [1, 2, 3].map((n) => lib.finalize(machine, `session-${n}`));
    [1, 2, 3, 4].forEach((n) => lib.knowledge(machine, `note-${n}`, { sessionId: sessions[n % 3].id }));
    store.requestKnowledgePageUpdate({ projectRoot: world.root, slug: "architecture" });
    lib.expect(store.saveKnowledgePage({ projectRoot: world.root, slug: "architecture", idempotencyKey: "page", sections: SECTIONS(sessions[0].id, 0) }), "knowledge_page_saved");
  });
}

const SESSIONS = "SELECT id FROM sessions ORDER BY idempotency_key";
const NOTES = "SELECT id, status, title FROM knowledge ORDER BY idempotency_key";
/** The operations of the five tables, all through the product. A refused one changes nothing and is no edit. */
export const OPERATIONS = {
  "session title": (store, { step, below }) => store.updateSessionTitle({ sessionId: pick(rows(store, SESSIONS), below).id, title: text(step) }),
  "session summary": (store, { step, below }) =>
    store.updateSessionSummary({ sessionId: pick(rows(store, SESSIONS), below).id, idempotencyKey: `s${step}`, summary: text(step) }),
  "session lists": (store, { step, below }) =>
    store.updateSessionWorkSummary({
      sessionId: pick(rows(store, SESSIONS), below).id,
      idempotencyKey: `w${step}`,
      workSummary: { outcomes: ["The valve holds."], scope: ["src"], verification: ["Checked."], decisions: [`Decide ${below(4)}.`, `Decide ${4 + below(4)}.`], nextSteps: [`Measure ${below(4)}.`] },
    }),
  "session void": (store, { below }) => {
    const { id } = pick(rows(store, SESSIONS), below);
    const voided = store.db.prepare("SELECT voided_at FROM sessions WHERE id = ?").get(id).voided_at === null;
    return store.setSessionVoid({ sessionId: id, voided, reason: "Fictional." });
  },
  "session metadata": (store, { step, below }) =>
    store.updateSessionMetadata({ sessionId: pick(rows(store, SESSIONS), below).id, changedFiles: [`src/${step}.ts`], git: { commitSha: String(step % 10).repeat(40), branch: "main" }, verification: { status: "failed" } }),
  "knowledge text": (store, { step, below, root }) => store.updateKnowledge({ projectRoot: root, knowledgeId: pick(rows(store, NOTES), below).id, body: text(step) }),
  "knowledge confirm": (store, { below, root }) => store.updateKnowledge({ projectRoot: root, knowledgeId: pick(rows(store, NOTES), below).id, confirm: true }),
  "knowledge confirmation withdrawn": (store, { below, root, projectId }) =>
    root && store.knowledgeService.withdrawConfirmation(projectId, pick(rows(store, NOTES), below).id, "2000-01-01T00:00:00.000Z"),
  "knowledge status": (store, { below, root }) => {
    const { id, status } = pick(rows(store, NOTES), below);
    return store.updateKnowledge({ projectRoot: root, knowledgeId: id, status: status === "active" ? "archived" : "active" });
  },
  "knowledge superseded": (store, { step, below, root }) =>
    store.recordKnowledge({ projectRoot: root, idempotencyKey: `k${step}`, kind: "gotcha", title: text(step), body: text(step), supersedesId: pick(rows(store, NOTES), below).id }),
  "session applies or contradicts": (store, { step, below, root, name }) =>
    lib.finalize({ store, root }, `x${step}${name}`, { [below(2) ? "appliedKnowledgeIds" : "contradictedKnowledgeIds"]: [pick(rows(store, NOTES), below).id] }),
  "decision review": (store, { step, below, root }) => {
    const { id } = pick(rows(store, "SELECT id FROM session_decisions ORDER BY text, session_id, id"), below);
    return store.reviewSessionDecision({ projectRoot: root, decisionId: id, reviewStatus: pick(["confirmed", "rejected"], below), reason: text(step) });
  },
  // What an overturned Agent review writes (agent-review-service.ts), without the review.
  "decision verdict taken back": (store, { below }) => {
    const { id } = pick(rows(store, "SELECT id FROM session_decisions ORDER BY text, session_id, id"), below);
    store.db
      .prepare("UPDATE session_decisions SET review_status = 'pending', reviewed_at = ?, knowledge_id = NULL, reviewed_by = NULL, review_reason = NULL, review_request_id = NULL WHERE id = ?")
      .run(new Date().toISOString(), id);
    return { outcome: "taken back" };
  },
  "item status": (store, { below }) =>
    store.updateOutstandingItemStatus(pick(rows(store, "SELECT id FROM outstanding_items ORDER BY text, source_session_id, id"), below).id, pick(["pending", "completed", "not_needed"], below)),
  "page title": (store, { step }) => {
    const { id } = store.db.prepare("SELECT id FROM knowledge_pages").get();
    const source = store.db.prepare("SELECT id FROM sessions WHERE voided_at IS NULL ORDER BY idempotency_key").get();
    return store.updateKnowledgePage({ pageId: id, title: text(step), sections: SECTIONS(source.id, step) });
  },
};
