// node docs/experiments/exit-request-revival/run-product-cases.mjs [--table T] [--baseline]
// Named cases on the real store: each table, through each import entry. The checks state the contract of truth.mjs;
// baseline.json lists the ones today's product fails.
import { ENTRIES } from "../exit-open-requests/sequences.mjs";
import { at, chosen, Report } from "./report.mjs";
import { RULES } from "./model.mjs";
import { TABLES } from "./tables.mjs";
import { carried, doubledScopes, holdsPlace, same, uncompleted, ununited, unsettled, written } from "./truth.mjs";
import { setClock, twoSides } from "./world.mjs";

const MINUTE = 60_000;
let clock = Date.UTC(2030, 0, 1, 12);
const tick = (minutes = 1) => setClock((clock += minutes * MINUTE));
const report = new Report("product-cases");

/** One case on one table through one entry. */
class Case {
  /** Whether every preview so far counted what its import wrote. */
  exact = [];
  /** The open requests any import so far wrote. */
  opened = [];

  constructor(table, entry) {
    this.table = table;
    this.entry = entry;
    this.sides = twoSides(table);
    ({ a: this.a, b: this.b } = this.sides);
  }

  /** A request asked for on a, open on both machines; `first` is what a does before b holds it. */
  shared(first = () => undefined) {
    tick();
    const id = this.a.create("p1", "key-shared");
    first(id);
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
    this.opened.push(...carried(this.table, before, after));
    const results = to.results();
    const repeated = to.import(file, how);
    const repeats = !repeated.changed && same(after, to.rows()) && same(results, to.results());
    return { before, after, repeats };
  }

  /** Whether the machines agree on every closed request after a file each way. */
  settles() {
    this.bring(this.a, this.b);
    this.bring(this.b, this.a);
    return this.agree("newer-wins");
  }

  agree(strategy) {
    const left = unsettled(this.table, this.a.rows(), this.b.rows(), strategy);
    return [left.length === 0, left];
  }

  is(side, id, status) {
    const row = side.row(id);
    return [row?.status === status, row];
  }
}

const reopens = (table) => table.rereads === true;
const timesOut = (table) => !table.noAgentState;

/** The last step of the machine that does not know the request was completed. */
const LATER = {
  cancelled: (c, side, id) => side.cancel(id),
  failed(c, side, id) {
    side.read(id);
    tick(31);
    side.timeOut();
  },
};

/** Completed on one machine, closed otherwise and later on the other: both ways, under both strategies. */
const completedAndLater = Object.fromEntries(
  Object.entries(LATER).flatMap(([status, close]) =>
    ["merge", "newer-wins"].map((strategy) => [
      `completed there, ${status} here later, ${strategy}`,
      {
        needs: (table) => status === "cancelled" || timesOut(table),
        why: "a request of this table does not fail",
        run(c) {
          const id = c.shared();
          c.a.complete(id);
          const [done, results] = [c.a.row(id), c.a.results()];
          tick();
          close(c, c.b, id);
          const closed = c.b.row(id);
          const toCompleted = c.bring(c.b, c.a, { strategy });
          const kept = c.a.row(id);
          const toOther = c.bring(c.a, c.b, { strategy });
          const now = c.b.row(id);
          // `merge` replaces no row; a candidate or a summary completes its request under either strategy.
          const arrives = strategy === "newer-wins" || c.table.publishes === true;
          const checks = {
            "the case is what it says": [done.status === "completed" && closed.status === status, [done, closed]],
            "no completion is lost": [uncompleted(toCompleted.before, toCompleted.after).length === 0, kept],
            "the completed one keeps every column": [same(kept, done), kept],
            "the other one is as the strategy says": [now.status === (arrives ? "completed" : status), now],
            "both agree after a file each way": c.agree(strategy),
            "the same files again write nothing": toCompleted.repeats && toOther.repeats,
          };
          if (strategy === "newer-wins") checks["what completing wrote arrives"] = [now.content === done.content, now];
          if (c.table.unites) {
            checks["its results arrive"] = ununited(c.table, c.b.rows(), c.b.results(), results).length === 0;
          }
          return checks;
        },
      },
    ]),
  ),
);

/** name -> { needs: which tables have the steps, why: what the others lack, run(case) -> { check: holds or [holds, detail] } } */
const CASES = {
  ...completedAndLater,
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
      const open = c.b.rows().filter((row) => holdsPlace(c.table, row));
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
      const id = c.shared((made) => LATER.failed(c, c.a, made));
      const before = c.b.row(id);
      c.a.read(id);
      c.bring(c.b, c.a);
      const kept = c.is(c.a, id, "processing");
      c.bring(c.a, c.b);
      const own = [same(c.b.row(id), before) && before.status === "failed", c.b.row(id)];
      tick();
      c.a.complete(id);
      c.bring(c.a, c.b);
      return {
        "the older failure does not stop it": kept,
        "the new attempt is not carried": own,
        "its completion arrives": c.is(c.b, id, "completed"),
      };
    },
  },
  "failed on both, cancelled here, read again there": {
    needs: reopens,
    why: "a failed request of this table is not read again, or the table has no failed status",
    run(c) {
      const id = c.shared((made) => LATER.failed(c, c.a, made));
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
  "completed on both, at two times": {
    run(c) {
      const id = c.shared();
      c.a.complete(id);
      tick();
      c.b.complete(id);
      const [left, right] = [c.a.row(id), c.b.row(id)];
      const results = [...c.a.results(), ...c.b.results()];
      const agrees = c.settles();
      const now = c.a.row(id);
      // The number of results is counted from the rows the two machines united, not taken from either copy.
      const larger = RULES.merge(c.table, left, right);
      const wanted = c.table.counts ? { ...larger, content: now.content } : larger;
      const counted = !c.table.counts || now.content === new Set(results.map((result) => result.id)).size;
      return {
        "it is the completed copy with the larger key": [counted && same(now, wanted), now],
        "both agree after a file each way": agrees,
        "the results of both are on both": [c.a, c.b].every(
          (side) => ununited(c.table, side.rows(), side.results(), results).length === 0,
        ),
      };
    },
  },
  "an open request this machine never had": {
    run(c) {
      tick();
      const id = c.a.create("p1", "key-a");
      const absent = (strategy) => {
        c.bring(c.a, c.b, { strategy });
        return [c.b.row(id) === undefined, c.b.row(id)];
      };
      return { "merge does not add it": absent("merge"), "newer-wins does not add it": absent("newer-wins") };
    },
  },
  "partly answered there, still open": {
    needs: (table) => table.partlyAnswered === true,
    why: "no row outside this table's own cites a request that is still open",
    run(c) {
      tick();
      // Two Sessions, so one verdict leaves the request open.
      c.a.session("p1");
      const id = c.a.create("p1", "key-a");
      const { items } = c.a.read(id);
      const { id: itemId, itemKind } = items.find((item) => item.itemKind === "decision");
      const verdicts = [{ itemKind, itemId, verdict: "confirm", reason: "Fictional." }];
      const answer = { requestId: id, idempotencyKey: "partly", complete: false, verdicts };
      c.a.machine.store.submitAgentReviewVerdicts(answer);
      const left = c.a.row(id);
      c.bring(c.a, c.b);
      const decision = c.b.machine.db.prepare("SELECT id FROM session_decisions WHERE id = ?").get(itemId);
      // The decision is its Session's own row and cites the request (review_request_id), which stays behind.
      return {
        "the case is what it says": [holdsPlace(c.table, left), left],
        "the decision it answered arrives": [decision !== undefined, itemId],
      };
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
        "one open per project": [doubled.length === 0, c.b.rows().filter((row) => holdsPlace(c.table, row))],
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
        return {
          "its result completes it": c.is(c.b, id, "completed"),
          "both agree after a file each way": c.settles(),
        };
      }
      return { "merge leaves it open": [holdsPlace(c.table, c.b.row(id)), c.b.row(id)] };
    },
  },
  "an old file whose review was still awaited": {
    needs: (table) => table.open.includes("awaiting_review"),
    why: "no version of this table had the status",
    run(c) {
      const id = c.shared();
      c.bring(c.a, c.b, { change: (file) => awaited(c, file, id) });
      // An old status is rewritten as the upgrade rewrites it before the two copies are compared.
      return { "it is read as completed, so the one here completes": c.is(c.b, id, "completed") };
    },
  },
  "an old file whose review was still awaited, unknown here": {
    needs: (table) => table.open.includes("awaiting_review"),
    why: "no version of this table had the status",
    run(c) {
      tick();
      const id = c.a.create("p1", "key-a");
      c.bring(c.a, c.b, { change: (file) => awaited(c, file, id) });
      return { "it is read as completed, so it is added as completed": c.is(c.b, id, "completed") };
    },
  },
};

function awaited(c, file, id) {
  const row = file.tables[c.table.table].find((entry) => entry.id === id);
  Object.assign(row, { status: "awaiting_review", completed_at: null });
  return file;
}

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
      report.check(`${where}: no open request is written`, one.opened.length === 0, one.opened);
      one.sides.close();
    }
  }
}
report.finish();
