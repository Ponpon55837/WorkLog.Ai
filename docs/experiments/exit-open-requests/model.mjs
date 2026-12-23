// The reference state machine of one machine's requests: what the product should do once batch b3 is in. It is written
// from the contract, not from the product, and imports only the predicates.
//
//   pending -> processing -> completed | failed          (read, complete, time out)
//   pending | processing -> cancelled | failed           (the user; the upgrade that leaves one open per scope)
//   closed -> closed only                                (an import may bring a later closing, never an opening)
import { isOpen, openByScope } from "./truth.mjs";

const TIMEOUT_MS = 30 * 60_000;
const TIMED_OUT = "timed out";
export const CONSOLIDATED = "another open request of this scope was kept by the upgrade";

const iso = (ms) => new Date(ms).toISOString();
const rankOf = (row) => [row.requestedAt, row.startedAt ?? "", row.completedAt ?? ""].sort().at(-1);
/** Breaks a tie of two closings at one time, so the order of two closed copies is total. */
const CLOSED_ORDER = ["failed", "cancelled", "completed"];

/** Whether `theirs`, a closed copy, replaces `ours`. Closed dominates open; between closed copies the later one wins. */
function supersedes(theirs, ours) {
  if (isOpen(ours)) return true;
  if (rankOf(theirs) !== rankOf(ours)) return rankOf(theirs) > rankOf(ours);
  if (theirs.status !== ours.status) return CLOSED_ORDER.indexOf(theirs.status) > CLOSED_ORDER.indexOf(ours.status);
  return JSON.stringify(theirs) > JSON.stringify(ours);
}

/** The one an upgrade keeps comes first: being worked on, then read last, then asked for last, then the larger id. */
function keepFirst(left, right) {
  const key = (row) => [row.status === "processing" ? "1" : "0", row.startedAt ?? "", row.requestedAt, row.id];
  const [a, b] = [key(left), key(right)];
  const at = a.findIndex((part, index) => part !== b[index]);
  return at < 0 ? 0 : a[at] > b[at] ? -1 : 1;
}

export class Machine {
  #rows = new Map();

  /** `rows` may break the contract: a database written before the upgrade. Until then the machine can only export. */
  constructor(rows = [], upgraded = true) {
    for (const row of rows) this.#rows.set(row.id, row);
    this.upgraded = upgraded;
  }

  rows() {
    return [...this.#rows.values()].map((row) => ({ ...row })).sort((a, b) => (a.id < b.id ? -1 : 1));
  }

  #set(row, change) {
    this.#rows.set(row.id, { ...row, ...change });
  }

  /** Runs before every local read or write, as a request whose Agent went silent must not hold its scope. */
  #expire(now) {
    for (const row of this.#rows.values()) {
      if (row.status === "processing" && Date.parse(row.startedAt) <= now - TIMEOUT_MS) {
        this.#set(row, { status: "failed", completedAt: null, reason: TIMED_OUT });
      }
    }
  }

  /** The id of the request the caller now holds, or undefined when the key names a request of another scope. */
  create({ id, key, projectId }, now) {
    this.#expire(now);
    const rows = this.rows();
    const named = rows.find((row) => row.key === key);
    if (named) return named.projectId === projectId ? named.id : undefined;
    const open = openByScope(rows).get(JSON.stringify(projectId))?.[0];
    if (open) return open.id;
    const times = { requestedAt: iso(now), startedAt: null, completedAt: null };
    this.#rows.set(id, { id, key, projectId, status: "pending", ...times, reason: null });
    return id;
  }

  read(id, now) {
    this.#expire(now);
    const row = this.#rows.get(id);
    if (row?.status === "pending") this.#set(row, { status: "processing", startedAt: iso(now) });
  }

  complete(id, now) {
    this.read(id, now);
    const row = this.#rows.get(id);
    if (row?.status === "processing") this.#set(row, { status: "completed", completedAt: iso(now), reason: null });
  }

  cancel(id, now) {
    this.#expire(now);
    const row = this.#rows.get(id);
    if (!row || !isOpen(row)) return;
    const after = iso(Math.max(now, Date.parse(rankOf(row)) + 1));
    this.#set(row, { status: "cancelled", completedAt: after, reason: "cancelled" });
  }

  /**
   * One open request per scope. Time-outs first, so a silent request is not kept over a fresh one. The rest is a function
   * of the rows alone (no clock), so two machines with the same rows write the same result.
   */
  upgrade(now) {
    this.#expire(now);
    for (const held of openByScope(this.rows()).values()) {
      const others = held.sort(keepFirst).slice(1);
      for (const row of others) this.#set(row, { status: "failed", completedAt: null, reason: CONSOLIDATED });
    }
    this.upgraded = true;
  }

  /** An open request is the work of the machine it is on: no file brings one, by either entry, whatever is held here. */
  import(file, { strategy }) {
    for (const theirs of file) {
      const ours = this.#rows.get(theirs.id);
      if (isOpen(theirs)) continue;
      if (!ours && this.rows().some((row) => row.key === theirs.key)) continue;
      if (!ours || (strategy === "newer-wins" && supersedes(theirs, ours))) this.#rows.set(theirs.id, { ...theirs });
    }
  }
}
