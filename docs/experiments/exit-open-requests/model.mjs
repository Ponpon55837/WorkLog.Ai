// The reference state machine of one machine's requests: what the product should do once batch b3 is in. It is written
// from the contract, not from the product, and imports only the predicates.
//
//   pending -> processing -> completed | failed          (read, complete, time out)
//   pending | processing -> cancelled | failed           (the user; the upgrade that leaves one open per scope)
//   closed -> closed only                                (an import may bring a later closing, never an opening)
import { consolidate, CONSOLIDATED_STATUS, merge, OPEN_STATUSES, rankOf } from "./merge.mjs";
import { holdsPlace, openByScope } from "./truth.mjs";

const TIMEOUT_MS = 30 * 60_000;
const TIMED_OUT = "timed out";
const OPEN = OPEN_STATUSES.metadata_backfill;

const iso = (ms) => new Date(ms).toISOString();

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
    if (!row || !holdsPlace(row)) return;
    const after = iso(Math.max(now, Date.parse(rankOf(row)) + 1));
    this.#set(row, { status: "cancelled", completedAt: after, reason: "cancelled" });
  }

  /** One open request per scope. No time-out runs first: the result is a function of the rows alone. */
  upgrade() {
    for (const row of consolidate(OPEN, CONSOLIDATED_STATUS.metadata_backfill, this.rows()))
      this.#rows.set(row.id, row);
    this.upgraded = true;
  }

  /** An open request is the work of the machine it is on: no file brings one, by either entry, whatever is held here. */
  import(file, { strategy }) {
    for (const theirs of file) {
      const ours = this.#rows.get(theirs.id);
      if (holdsPlace(theirs)) continue;
      if (!ours && this.rows().some((row) => row.key === theirs.key)) continue;
      if (!ours) this.#rows.set(theirs.id, { ...theirs });
      else if (strategy === "newer-wins") this.#rows.set(theirs.id, merge(OPEN, ours, theirs));
    }
  }
}
