// The reference: one machine of each request table around the one merge of ../exit-open-requests/merge.mjs. Written from
// tables.mjs, not from the product. A table gives its open statuses and nothing else to the merge.
import { consolidate, keyOf, merge } from "../exit-open-requests/merge.mjs";
import { before as earlier } from "./references.mjs";
import { holdsPlace, rankOf, same, scopeOf } from "./truth.mjs";

const TIMEOUT_MS = 30 * 60_000;
const iso = (ms) => new Date(ms).toISOString();

/** What a mutant replaces. */
export const RULES = {
  key: (table, row) => keyOf(table.open, row),
  /** The row to store when the file holds `theirs` and this machine `ours`; `ours` itself when nothing changes. */
  merge(table, ours, theirs) {
    return merge(table.open, ours, theirs, (_open, row) => this.key(table, row));
  },
  /** An open request is the work of the machine it is on: no file brings one. */
  carries: (table, row) => !holdsPlace(table, row),
  consolidate: (table, rows) => consolidate(table.open, table.consolidated, rows),
  /** The requests a new result completes are part of the plan, so the preview counts them. */
  plansPublished: true,
  /** A new result completes its request, under either strategy. */
  publishes: (table) => table.publishes === true,
  /** The number a completed request holds is counted again after the results are united. */
  recounts: true,
};

export class Machine {
  #rows = new Map();
  #results = new Map();
  #table;
  #rules;

  /** `upgraded` false: a database of an older version. Until its upgrade the machine can only export. */
  constructor(table, rules = RULES, upgraded = true) {
    this.#table = table;
    this.#rules = rules;
    this.upgraded = upgraded;
  }

  /** A request an older version left. */
  old(row) {
    if (!this.upgraded) this.#rows.set(row.id, { ...row });
  }

  upgrade() {
    if (this.upgraded) return;
    for (const row of this.#rules.consolidate(this.#table, this.rows())) this.#rows.set(row.id, row);
    this.upgraded = true;
  }

  rows() {
    return [...this.#rows.values()].map((row) => ({ ...row })).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  results() {
    return [...this.#results.values()].map((result) => ({ ...result }));
  }

  #set(row, change) {
    this.#rows.set(row.id, { ...row, ...change });
  }

  #held(projectId) {
    const scope = JSON.stringify(projectId);
    return this.rows().find((row) => holdsPlace(this.#table, row) && scopeOf(row) === scope);
  }

  #open(row) {
    const times = { startedAt: null, completedAt: null, reason: null, content: null };
    this.#rows.set(row.id, { ...row, status: "pending", ...times });
  }

  timeOut(now) {
    for (const row of this.#rows.values()) {
      if (row.status !== "processing" || Date.parse(row.startedAt) > now - TIMEOUT_MS) continue;
      this.#set(row, { status: "failed", completedAt: null, reason: "timed out" });
    }
  }

  /** The id of the request the caller now holds. */
  create({ id, projectId }, now) {
    this.timeOut(now);
    const open = this.#table.oneOpen && this.#held(projectId);
    if (open) return open.id;
    this.#open({ id, key: `key-${id}`, projectId, requestedAt: iso(now) });
    return id;
  }

  read(id, now) {
    this.timeOut(now);
    const row = this.#rows.get(id);
    if (!row || this.#table.noAgentState) return;
    const starts = this.#table.rereads ? holdsPlace(this.#table, row) : row.status === "pending";
    if (starts) this.#set(row, { status: "processing", startedAt: iso(now), reason: null });
  }

  complete(id, now) {
    this.read(id, now);
    const row = this.#rows.get(id);
    if (!row || !holdsPlace(this.#table, row)) return;
    const result = `result-${id}-${iso(now)}`;
    this.#results.set(result, { id: result, requestId: id, at: iso(now) });
    const content = this.#table.counts ? this.#timesOf(id).length : `result of ${iso(now)}`;
    this.#set(row, { status: "completed", completedAt: iso(now), reason: null, content });
  }

  #closedAt(row, now) {
    return iso(this.#table.advances ? Math.max(now, Date.parse(rankOf(row)) + 1) : now);
  }

  cancel(id, now) {
    if (this.#table.advances) this.timeOut(now);
    const row = this.#rows.get(id);
    if (!row || !holdsPlace(this.#table, row)) return;
    this.#set(row, { status: "cancelled", completedAt: this.#closedAt(row, now), reason: "cancelled" });
  }

  /** Closes the request for good and asks again under a new id, once. */
  retry(id, now) {
    this.timeOut(now);
    const row = this.#rows.get(id);
    const key = `retry-${id}`;
    if (!this.#table.retries || !row || !["failed", "cancelled"].includes(row.status)) return;
    if (this.rows().some((entry) => entry.key === key)) return;
    const next = `${id}-${iso(now)}`;
    this.#set(row, { status: "cancelled", completedAt: this.#closedAt(row, now), reason: `superseded by ${next}` });
    this.#open({ id: next, key, projectId: row.projectId, requestedAt: iso(now) });
  }

  /** The open request of another machine, when its scope is free here. */
  share(row) {
    const taken = this.rows().some((entry) => entry.id === row.id || entry.key === row.key);
    if (taken || (this.#table.oneOpen && this.#held(row.projectId))) return;
    this.#rows.set(row.id, { ...row });
  }

  #timesOf(id) {
    return this.results().flatMap((result) => (result.requestId === id ? [result.at] : []));
  }

  /** The request as its results prove it: completed at the last of them, and with their number where it holds one. */
  #publish(id) {
    const row = this.#rows.get(id);
    const times = this.#timesOf(id);
    const content = this.#table.counts ? times.length : row.content;
    if (row.status === "completed") return;
    this.#set(row, { status: "completed", completedAt: earlier(times.sort().at(-1)), reason: null, content });
  }

  /** The number a completed request holds follows from its results, whichever copy of the row was kept. */
  #recount() {
    if (!this.#table.counts) return;
    for (const row of this.rows()) {
      if (row.status === "completed") this.#set(row, { content: this.#timesOf(row.id).length });
    }
  }

  /** Brings a file in; answers what the preview would have counted. */
  import(file, { strategy, entry }) {
    const [table, rules] = [this.#table, this.#rules];
    const before = this.rows();
    for (const theirs of file.rows) {
      if (!rules.carries(table, theirs, { entry })) continue;
      const ours = this.#rows.get(theirs.id);
      if (ours) {
        if (strategy === "newer-wins") this.#rows.set(theirs.id, rules.merge(table, ours, theirs, { entry }));
        continue;
      }
      if (this.rows().some((row) => row.key === theirs.key)) continue;
      this.#rows.set(theirs.id, { ...theirs });
    }
    const planned = count(before, this.rows());
    const added = file.results.filter(({ id, requestId }) => !this.#results.has(id) && this.#rows.has(requestId));
    for (const result of added) this.#results.set(result.id, { ...result });
    if (rules.publishes(table, { strategy })) for (const { requestId } of added) this.#publish(requestId);
    if (rules.recounts) this.#recount();
    return rules.plansPublished ? count(before, this.rows()) : planned;
  }
}

function count(before, after) {
  const was = new Map(before.map((row) => [row.id, row]));
  const changed = after.filter((row) => was.has(row.id) && !same(was.get(row.id), row));
  return { added: after.filter((row) => !was.has(row.id)).length, updated: changed.length };
}

/** Two machines of one table behind the interface `breachesOf` runs. */
export class ModelWorld {
  #machines;
  #ids = new Map();

  constructor(table, rules, legacy = false) {
    this.#machines = { a: new Machine(table, rules, !legacy), b: new Machine(table, rules, !legacy) };
  }

  checked(name) {
    return this.#machines[name].upgraded;
  }

  rows(name) {
    return this.#machines[name].rows();
  }

  results(name) {
    return this.#machines[name].results();
  }

  step(step, now) {
    const machine = this.#machines[step.on ?? step.to];
    if (step.op === "old") {
      machine.old(step.row);
      this.#ids.set(step.label, step.label);
      return;
    }
    if (step.op === "upgrade") machine.upgrade();
    if (step.op === "upgrade" || !machine.upgraded) return;
    const id = this.#ids.get(step.label);
    if (step.op === "create") {
      const wanted = { id: step.label, projectId: step.scope };
      this.#ids.set(step.label, this.#machines[step.on].create(wanted, now));
    } else if (step.op === "timeout") this.#machines[step.on].timeOut(now);
    else if (step.op === "share") {
      const row = this.rows(step.from).find((entry) => entry.id === id);
      if (row && step.holdsPlace(row)) this.#machines[step.to].share(row);
    } else if (id !== undefined) this.#machines[step.on][step.op](id, now);
  }

  import({ from, to, strategy, entry }) {
    if (!this.#machines[to].upgraded) return undefined;
    const file = { rows: this.rows(from), results: this.results(from) };
    const run = () => this.#machines[to].import(file, { strategy, entry });
    return { file: file.rows, results: file.results, planned: run(), sameDigest: true, again: run };
  }
}
