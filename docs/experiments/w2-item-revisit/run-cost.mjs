// node docs/experiments/w2-item-revisit/run-cost.mjs [items ...]
// Work of the reads and the write over N pending items of one project (two per Session), D of them waiting: executions,
// rows, UTF-8 bytes and VM steps, counted on each statement, with the released reads of the same pages beside them.
import { Buffer } from "node:buffer";
import { ReviewDates } from "./review-date.mjs";
import { setClock, World } from "./world.mjs";

function clone(db, table, count, change) {
  const [template] = db.prepare(`SELECT * FROM ${table} LIMIT 1`).all();
  const columns = Object.keys(template).filter((name) => !name.endsWith("_seq"));
  const insert = db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`);
  for (let i = 0; i < count; i += 1) {
    const row = { ...template, ...change(i) };
    insert.run(...columns.map((name) => row[name]));
  }
}

function counted(db, run) {
  const total = { executions: 0, rows: 0, bytes: 0, vmSteps: 0 };
  const prepare = db.prepare;
  db.prepare = (sql) => {
    const statement = prepare.call(db, sql);
    for (const method of ["all", "get", "run", "iterate"]) {
      const original = statement[method].bind(statement);
      statement[method] = (...parameters) => {
        total.executions += 1;
        const tally = (rows) => {
          total.rows += rows.length;
          for (const row of rows)
            for (const value of Object.values(row))
              total.bytes += typeof value === "string" ? Buffer.byteLength(value) : typeof value === "number" ? 8 : 0;
        };
        statement.resetStats();
        const result = original(...parameters);
        if (method === "iterate")
          return (function* () {
            try {
              for (const row of result) {
                tally([row]);
                yield row;
              }
            } finally {
              total.vmSteps += statement.stat("vmStep");
            }
          })();
        total.vmSteps += statement.stat("vmStep");
        if (method === "all") tally(result);
        else if (method === "get" && result) tally([result]);
        return result;
      };
    }
    return statement;
  };
  try {
    run();
  } finally {
    delete db.prepare;
  }
  return total;
}

const sizes = process.argv.slice(2).map(Number);
const id = (kind, i) => `${kind}0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
for (const n of sizes.length ? sizes : [1_000, 20_000]) {
  setClock("2030-03-01T02:00:00.000Z");
  const world = new World();
  const { db, store } = world;
  const project = world.addProject("Orchard");
  world.finalize(project, ["A fictional follow-up of ordinary length, to be checked later"]);
  db.exec("BEGIN");
  const day = (i) => new Date(Date.UTC(2029, 0, 1) + i * 600_000).toISOString();
  clone(db, "sessions", n / 2, (i) => ({ id: id("a", i), idempotency_key: `clone-${i}`, completed_at: day(i) }));
  clone(db, "outstanding_items", n - 1, (i) => ({ id: id("b", i), source_session_id: id("a", i >> 1), position: i & 1 }));
  db.exec("COMMIT");
  const dates = new ReviewDates(db);
  const scope = { projectId: project.id };
  const print = (name, run) => {
    run();
    const { executions, rows, bytes, vmSteps } = counted(db, run);
    console.log([n, name, executions, rows, bytes, vmSteps].join("\t"));
  };
  console.log(["N", "read", "executions", "rows", "bytes", "vmSteps"].join("\t"));
  const pages = Math.ceil(n / 50);
  print("released list, page 1 of 50", () => store.listOutstandingItems({ ...scope, status: "pending", page: 1, pageSize: 50 }));
  print("released list, last page", () => store.listOutstandingItems({ ...scope, status: "pending", page: pages, pageSize: 50 }));
  print("released select-all ids, one page", () => store.listOutstandingItemIds({ ...scope, status: "pending" }));
  let waiting = 0;
  for (const d of [0, 20, n / 2]) {
    while (waiting < d) {
      const size = Math.min(100, d - waiting);
      dates.defer({ itemIds: Array.from({ length: size }, (_, k) => id("b", n - 2 - 2 * (waiting + k))), date: "2030-04-01", timeZone: "UTC" });
      waiting += size;
    }
    const label = `D=${d}`;
    for (const view of ["all", "now", "later"])
      print(`${label} ${view}, page 1 of 50`, () => dates.list({ ...scope, view, page: 1, pageSize: 50 }));
    print(`${label} now, last page`, () => dates.list({ ...scope, view: "now", page: Math.ceil((n - d) / 50), pageSize: 50 }));
    print(`${label} count of later`, () => dates.countLater(project.id));
    print(`${label} select-all of now, one page`, () => dates.ids({ ...scope, view: "now" }));
  }
  const some = Array.from({ length: 100 }, (_, k) => id("b", 2 * k + 1));
  print("batch guard, 100 items", () => dates.outsideView(some, "now"));
  let turn = 0;
  print("set the date of 100 items", () => dates.defer({ itemIds: some, date: `2030-05-0${(turn += 1)}`, timeZone: "UTC" }));
  const plan = db.prepare(`EXPLAIN QUERY PLAN SELECT ${dates.untilSql("i")} FROM outstanding_items i WHERE i.id = ?`).all("x", "x");
  console.log(plan.map((row) => row.detail).join(" / "));
  world.close();
}
