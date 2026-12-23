// node docs/experiments/exit-request-revival/run-product-cases.mjs [--table T] [--baseline]
// Named cases on the real store: each table, through each import entry. The checks state the contract of truth.mjs;
// baseline.json lists the ones today's product fails.
import { ENTRIES } from "../exit-open-requests/sequences.mjs";
import { at, chosen, Report } from "./report.mjs";
import { TABLES } from "./tables.mjs";
import { doubledScopes, isOpen, same, unsettled, written } from "./truth.mjs";
import { setClock, twoSides } from "./world.mjs";

const MINUTE = 60_000;
let clock = Date.UTC(2030, 0, 1, 12);
const tick = (minutes = 1) => setClock((clock += minutes * MINUTE));
const report = new Report("product-cases");

/** One case on one table through one entry. */
class Case {
  notes = [];
  /** Whether every preview so far counted what its import wrote. */
  exact = [];

  constructor(table, entry) {
    this.table = table;
    this.entry = entry;
    this.sides = twoSides(table);
    ({ a: this.a, b: this.b } = this.sides);
  }

  /** A request asked for on a, open on both machines. */
  shared() {
    tick();
    const id = this.a.create("p1", "key-shared");
    this.b.share(this.a, id);
    tick();
    return id;
  }

  bring(from, to, { strategy = "newer-wins", change = (file) => file } = {}) {
    tick();
    const file = change(from.file());
    const how = { strategy, entry: this.entry };
    const preview = to.preview(file, how);
    const before = to.rows();
    const result = to.import(file, { ...how, expectedPlanDigest: preview.planDigest });
    const { added, updated } = written(before, to.rows());
    const counts = [preview.additions, preview.updates].map((count) => count[this.table.table] ?? 0);
    if (!same(counts, [added, updated])) this.exact.push({ preview: counts, written: [added, updated] });
    if (preview.planDigest !== result.planDigest) this.exact.push("two digests");
    const after = to.rows();
    to.import(file, how);
    return { repeats: same(after, to.rows()) };
  }

  /** Whether the machines agree on every closed request after a file each way. */
  settles() {
    this.bring(this.a, this.b);
    this.bring(this.b, this.a);
    const { closed } = unsettled(this.table, this.a.rows(), this.b.rows(), "newer-wins");
    return [closed.length === 0, closed];
  }

  is(side, id, status) {
    const row = side.row(id);
    return [row?.status === status, row];
  }
}

const reopens = (table) => table.rereads === true;
const timesOut = (table) => !table.noAgentState;

/** name -> { needs: which tables have the steps, why: what the others lack, run(case) -> { check: holds or [holds, detail] } } */
const CASES = {
  "cancelled here, read later there": {
    run(c) {
      const id = c.shared();
      c.b.cancel(id);
      tick();
      c.a.read(id);
      c.bring(c.a, c.b);
      return { "stays cancelled": c.is(c.b, id, "cancelled"), "both agree after a file each way": c.settles() };
    },
  },
  "completed here, read later there": {
    run(c) {
      const id = c.shared();
      c.b.complete(id);
      const [done, results] = [c.b.row(id), c.b.results().length];
      tick();
      c.a.read(id);
      c.bring(c.a, c.b);
      const now = c.b.row(id);
      tick();
      const answer = c.b.submit(id);
      const count = c.b.results().length;
      return {
        "stays completed": [now.status === "completed", now],
        "keeps what completing wrote": [now.content === done.content && now.completedAt === done.completedAt, now],
        "takes no second submission": [count === results, `${results} results, then ${count} (${answer.outcome})`],
      };
    },
  },
  "timed out here, read later there": {
    needs: (table) => timesOut(table) && !reopens(table),
    why: "a request of this table does not time out, or a failed one is still open",
    run(c) {
      const id = c.shared();
      c.b.read(id);
      tick(31);
      c.b.timeOut();
      c.a.read(id);
      c.bring(c.a, c.b);
      return { "stays failed": c.is(c.b, id, "failed"), "both agree after a file each way": c.settles() };
    },
  },
  "retried here, read later there": {
    needs: (table) => table.retries === true,
    why: "a request of this table has no retry under a new id",
    run(c) {
      const id = c.shared();
      c.b.read(id);
      tick(31);
      const retried = c.b.retry(id);
      tick();
      c.a.read(id);
      c.bring(c.a, c.b);
      const open = c.b.rows().filter((row) => isOpen(c.table, row));
      return {
        "the replaced one stays closed": c.is(c.b, id, "cancelled"),
        "only the retry is open": [open.length === 1 && open[0].id === retried.request.id, open],
        "both agree after a file each way": c.settles(),
      };
    },
  },
  "failed on both, read again there": {
    needs: reopens,
    why: "a failed request of this table is not read again, or the table has no failed status",
    run(c) {
      const id = c.shared();
      c.a.read(id);
      tick(31);
      c.a.timeOut();
      c.bring(c.a, c.b);
      const failed = c.is(c.b, id, "failed");
      tick();
      c.a.read(id);
      c.bring(c.b, c.a);
      const kept = c.is(c.a, id, "processing");
      c.bring(c.a, c.b);
      const arrives = c.is(c.b, id, "processing");
      tick();
      c.a.complete(id);
      c.bring(c.a, c.b);
      return {
        "the failure arrives": failed,
        "the older failure does not stop it": kept,
        "the new attempt arrives": arrives,
        "its completion arrives": c.is(c.b, id, "completed"),
      };
    },
  },
  "failed on both, cancelled here, read again there": {
    needs: reopens,
    why: "a failed request of this table is not read again, or the table has no failed status",
    run(c) {
      const id = c.shared();
      c.a.read(id);
      tick(31);
      c.a.timeOut();
      c.bring(c.a, c.b);
      c.b.cancel(id);
      tick();
      c.a.read(id);
      c.bring(c.a, c.b);
      return { "stays cancelled": c.is(c.b, id, "cancelled"), "both agree after a file each way": c.settles() };
    },
  },
  "cancelled here at the time it was read there": {
    needs: timesOut,
    why: "reading a request of this table does not change it",
    run(c) {
      const id = c.shared();
      c.b.cancel(id);
      c.a.read(id);
      return { "both agree after a file each way": c.settles() };
    },
  },
  "cancelled here by a clock that is behind": {
    run(c) {
      const id = c.shared();
      setClock(clock - 20 * MINUTE);
      c.b.cancel(id);
      setClock(clock);
      return { "both agree after a file each way": c.settles() };
    },
  },
  "completed there and cancelled here at one time": {
    run(c) {
      const id = c.shared();
      c.a.complete(id);
      c.b.cancel(id);
      return { "both agree after a file each way": c.settles() };
    },
  },
  "cancelled on both at one time, read before at two": {
    needs: timesOut,
    why: "reading a request of this table does not change it",
    run(c) {
      const id = c.shared();
      c.a.read(id);
      tick();
      c.b.read(id);
      tick();
      c.a.cancel(id);
      c.b.cancel(id);
      return { "both agree after a file each way": c.settles() };
    },
  },
  "completed there, cancelled here later": {
    run(c) {
      const id = c.shared();
      c.a.complete(id);
      const done = c.a.row(id);
      tick();
      c.b.cancel(id);
      c.bring(c.b, c.a);
      const now = c.a.row(id);
      const kept = `${now.status}, content ${done.content} -> ${now.content}, ${c.a.results().length} results`;
      const agrees = { "both agree after a file each way": c.settles() };
      if (c.table.publishes) return { "the published one stays completed": [now.status === "completed", kept], ...agrees };
      // The settled rule lets the later closing win, so this is a note and not a check.
      c.notes.push(`the machine that completed it now reads: ${kept}`);
      return agrees;
    },
  },
  "each machine asked on its own": {
    needs: (table) => table.oneOpen,
    why: "the product has no contract of one open request for this table",
    run(c) {
      tick();
      c.a.create("p1", "key-a");
      // b knows the Sessions of a but not its request, as a file from before the request would leave it.
      tick();
      c.b.create("p1", "key-b");
      const { repeats } = c.bring(c.a, c.b);
      const doubled = doubledScopes(c.table, c.b.rows());
      return {
        "one open per project": [doubled.length === 0, c.b.rows().filter((row) => isOpen(c.table, row))],
        "the same file again writes nothing": repeats,
      };
    },
  },
  "cancelled there and asked again there": {
    run(c) {
      const id = c.shared();
      c.a.cancel(id);
      tick();
      c.a.create("p1", "key-again");
      const { repeats } = c.bring(c.a, c.b);
      return {
        "the cancellation arrives": c.is(c.b, id, "cancelled"),
        "one open per project": doubledScopes(c.table, c.b.rows()).length === 0,
        "the same file again writes nothing": repeats,
      };
    },
  },
  "completed there, open here, merged": {
    run(c) {
      const id = c.shared();
      c.a.read(id);
      tick();
      c.a.complete(id);
      c.bring(c.a, c.b, { strategy: "merge" });
      if (c.table.publishes) {
        return { "the summary completes it": c.is(c.b, id, "completed"), "both agree after a file each way": c.settles() };
      }
      return { "merge leaves it open": [isOpen(c.table, c.b.row(id)), c.b.row(id)] };
    },
  },
  "an old file whose review was still awaited": {
    needs: (table) => table.levels[0].includes("awaiting_review"),
    why: "no version of this table had the status",
    run(c) {
      const id = c.shared();
      const change = (file) => {
        const row = file.tables[c.table.table].find((entry) => entry.id === id);
        Object.assign(row, { status: "awaiting_review", completed_at: null });
        return file;
      };
      c.bring(c.a, c.b, { change });
      const row = c.b.row(id);
      return { "is closed, as the upgrade closes it": [row.status === "completed", row] };
    },
  },
};

for (const tableName of chosen(["agent_review", "outstanding_cleanup", "knowledge_candidate", "report_synthesis"])) {
  const table = TABLES[tableName];
  for (const [name, { needs, why, run }] of Object.entries(CASES)) {
    if (needs && !needs(table)) {
      report.uncovered(`${tableName}, ${name}`, why);
      continue;
    }
    for (const entry of ENTRIES) {
      const where = `${tableName}, ${name} [${entry}]`;
      at(where);
      const one = new Case(table, entry);
      for (const [check, answer] of Object.entries(run(one))) {
        const [holds, detail] = [answer].flat();
        report.check(`${where}: ${check}`, holds, Array.isArray(answer) ? answer[1] : detail);
      }
      report.check(`${where}: the preview counts what is written`, one.exact.length === 0, one.exact);
      for (const note of one.notes) console.log(`note      ${where}: ${note}`);
      one.sides.close();
    }
  }
}
report.finish();
