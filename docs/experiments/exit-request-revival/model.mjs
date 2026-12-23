// The reference: one merge for every request table, and one machine of each table around it. Written from tables.mjs, not
// from the product.
//
//   merge(ours, theirs) = max by (level(status), rank, STATUS_ORDER(status), text of the row)
//
// max over a total order is a join: commutative, associative, idempotent. A table gives its levels and nothing else.
import { STATUS_ORDER } from "./tables.mjs";
import { isOpen, rankOf, same, scopeOf } from "./truth.mjs";

const TIMEOUT_MS = 30 * 60_000;
const iso = (ms) => new Date(ms).toISOString();

export function compareKeys(left, right) {
  const at = left.findIndex((part, index) => part !== right[index]);
  return at < 0 ? 0 : left[at] < right[at] ? -1 : 1;
}

/** What a mutant replaces. */
export const RULES = {
  levelOf: (table, status) => table.levels.findIndex((level) => level.includes(status)),
  key(table, row) {
    return [this.levelOf(table, row.status), rankOf(row), STATUS_ORDER.indexOf(row.status), JSON.stringify(row)];
  },
  /** The row to store when the file holds `theirs` and this machine `ours`; `ours` itself when nothing changes. */
  merge(table, ours, theirs) {
    return compareKeys(this.key(table, theirs), this.key(table, ours)) > 0 ? { ...theirs } : ours;
  },
  /** A new open request needs a free scope. */
  guardsScope: (table) => table.oneOpen,
  /** Rows that free a scope come before those that take one. */
  turn: (table, row, ours) => (!isOpen(table, row) ? 0 : ours ? 1 : 2),
  /** The requests a new result completes are part of the plan, so the preview counts them. */
  plansPublished: true,
};

/** The merge as the task proposes it: a set of closed statuses, then the rank, then the order of statuses. */
export const PROPOSED = {
  ...RULES,
  key: (table, row) => [isOpen(table, row) ? 0 : 1, rankOf(row), STATUS_ORDER.indexOf(row.status)],
};

export class Machine {
  #rows = new Map();
  #results = new Map();
  #table;
  #rules;

  constructor(table, rules = RULES) {
    this.#table = table;
    this.#rules = rules;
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
    return this.rows().find((row) => isOpen(this.#table, row) && scopeOf(row) === scope);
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
    const starts = this.#table.rereads ? isOpen(this.#table, row) : row.status === "pending";
    if (starts) this.#set(row, { status: "processing", startedAt: iso(now), reason: null });
  }

  complete(id, now) {
    this.read(id, now);
    const row = this.#rows.get(id);
    if (!row || !isOpen(this.#table, row)) return;
    this.#set(row, { status: "completed", completedAt: iso(now), reason: null, content: `result of ${iso(now)}` });
    const result = `result-${id}-${iso(now)}`;
    this.#results.set(result, { id: result, requestId: id, at: iso(now) });
  }

  #closedAt(row, now) {
    return iso(this.#table.advances ? Math.max(now, Date.parse(rankOf(row)) + 1) : now);
  }

  cancel(id, now) {
    if (this.#table.advances) this.timeOut(now);
    const row = this.#rows.get(id);
    if (!row || !isOpen(this.#table, row)) return;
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

  /** Brings a file in; answers what the preview would have counted. */
  import(file, { strategy, entry }) {
    const [table, rules] = [this.#table, this.#rules];
    const before = this.rows();
    const turn = (row) => rules.turn(table, row, this.#rows.get(row.id));
    const ordered = file.rows
      .map((row) => [turn(row), row])
      .sort(([left], [right]) => left - right)
      .map(([, row]) => row);
    for (const theirs of ordered) {
      const ours = this.#rows.get(theirs.id);
      if (ours) {
        if (strategy === "newer-wins") this.#rows.set(theirs.id, rules.merge(table, ours, theirs, { entry }));
        continue;
      }
      if (this.rows().some((row) => row.key === theirs.key)) continue;
      if (isOpen(table, theirs) && rules.guardsScope(table) && this.#held(theirs.projectId)) continue;
      this.#rows.set(theirs.id, { ...theirs });
    }
    const planned = count(before, this.rows());
    for (const result of file.results) {
      if (this.#results.has(result.id) || !this.#rows.has(result.requestId)) continue;
      this.#results.set(result.id, { ...result });
      const row = this.#rows.get(result.requestId);
      if (!table.publishes || row.status === "completed") continue;
      const completedAt = (row.status !== "cancelled" && row.completedAt) || result.at;
      this.#set(row, { status: "completed", completedAt, reason: null });
    }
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

  constructor(table, rules) {
    this.#machines = { a: new Machine(table, rules), b: new Machine(table, rules) };
  }

  rows(name) {
    return this.#machines[name].rows();
  }

  results(name) {
    return this.#machines[name].results();
  }

  step(step, now) {
    const id = this.#ids.get(step.label);
    if (step.op === "create") {
      const wanted = { id: step.label, projectId: step.scope };
      this.#ids.set(step.label, this.#machines[step.on].create(wanted, now));
    } else if (step.op === "timeout") this.#machines[step.on].timeOut(now);
    else if (step.op === "share") {
      const row = this.rows(step.from).find((entry) => entry.id === id);
      if (row && step.isOpen(row)) this.#machines[step.to].share(row);
    } else if (id !== undefined) this.#machines[step.on][step.op](id, now);
  }

  import({ from, to, strategy, entry }) {
    const file = { rows: this.rows(from), results: this.results(from) };
    const run = () => this.#machines[to].import(file, { strategy, entry });
    return { file: file.rows, planned: run(), sameDigest: true, again: run };
  }
}
