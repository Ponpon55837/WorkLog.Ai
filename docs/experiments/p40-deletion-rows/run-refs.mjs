// C. The references a deletion empties, in the product's import and export.
//
//   node docs/experiments/p40-deletion-rows/run-refs.mjs
//
// The truth of each scenario is what its steps did to the row, written out by hand below: who recorded it, who
// confirmed it last and when, and which computer still has that Session.
import { execFile } from "node:child_process";
import { availableParallelism } from "node:os";
import { promisify } from "node:util";
import { check, expect, finish } from "../p40-version-trigger/lib.mjs";
import { History, exported } from "./history.mjs";
import * as lib from "./refs-lib.mjs";
import { rules } from "./rules.mjs";
import { clearedGroups } from "./schema-classes.mjs";

const { confirmation, deleteSession, join2, said, settle } = lib;
const pair = ({ id, at }) => `${id} @ ${at}`;

/** What each computer says and holds, and what it should. `have`: the computers that still have the Session. */
function compare(rounds, expected) {
  const wrong = [];
  if (!Number.isFinite(rounds)) wrong.push("the two never stop writing");
  for (const [what, seen, value, here] of expected) {
    if (seen.logical !== value) wrong.push(`${what}: says ${seen.logical === "empty" ? "nothing" : "something else"}`);
    if (seen.column !== (here ? value : "empty"))
      wrong.push(`${what}: its column is ${seen.column === "empty" ? "empty" : "wrong"}`);
  }
  return { rounds, wrong };
}

/** One Knowledge recorded in S and last confirmed by C, on x, and the same project on y. */
function pairOf(h) {
  const x = h.register(h.computer("x"));
  const s = h.session(x, "origin");
  const k = h.knowledge(x, "rule", { sessionId: s.id }).id;
  const c = lib.confirmBySession(x, "confirms", k);
  const y = join2(h, x, "y");
  settle(x, y);
  return { x, y, k, s: s.id, c };
}
const both = (x, y, k, { s, c, xHas = false }) => [
  ["x, recorded in", said(x, "knowledge", k), s, xHas],
  ["y, recorded in", said(y, "knowledge", k), s, true],
  ["x, confirmed", confirmation(x, k), c, xHas || c.startsWith("by hand")],
  ["y, confirmed", confirmation(y, k), c, true],
];

export const SCENARIOS = {
  "C1 an empty computer: the new file, then the old one"(h) {
    const { x, k, s, c } = pairOf(h);
    const old = exported(x);
    deleteSession(x, s);
    deleteSession(x, c.id);
    const z = h.computer("z", x.root);
    const load = (bundle) =>
      expect(z.store.importProjectData({ bundle, strategy: "newer-wins" }), "project_data_imported");
    load(exported(x));
    load(old);
    return compare(settle(x, z), both(x, z, k, { s, c: pair(c) }));
  },
  "C2 confirmed by a Session, that Session deleted"(h) {
    const { x, y, k, s, c } = pairOf(h);
    deleteSession(x, s);
    deleteSession(x, c.id);
    return compare(settle(x, y), both(x, y, k, { s, c: pair(c) }));
  },
  "C2' the same, the row edited afterwards"(h) {
    const { x, y, k, s, c } = pairOf(h);
    deleteSession(x, s);
    deleteSession(x, c.id);
    lib.edit(x, k, "Another text.");
    return compare(settle(x, y), both(x, y, k, { s, c: pair(c) }));
  },
  "C3 confirmed by hand, the Session deleted, taken back"(h) {
    const { x, y, k, s, c } = pairOf(h);
    const at = lib.confirmByHand(x, k);
    settle(x, y);
    deleteSession(x, s);
    deleteSession(x, c.id);
    lib.withdraw(x, k, at);
    return compare(settle(x, y), both(x, y, k, { s, c: pair(c) }));
  },
  "C3' the Session deleted, confirmed by hand, taken back"(h) {
    const { x, y, k, s, c } = pairOf(h);
    deleteSession(x, s);
    deleteSession(x, c.id);
    const at = lib.confirmByHand(x, k);
    settle(x, y);
    lib.withdraw(x, k, at);
    return compare(settle(x, y), both(x, y, k, { s, c: pair(c) }));
  },
  "C3'' as C3', taken back on the computer that has the Session"(h) {
    const { x, y, k, s, c } = pairOf(h);
    deleteSession(x, s);
    deleteSession(x, c.id);
    const at = lib.confirmByHand(x, k);
    settle(x, y);
    lib.withdraw(y, k, at);
    return compare(settle(x, y), both(x, y, k, { s, c: pair(c) }));
  },
  "C4'' emptied before the upgrade, never confirmed, the row edited"(h) {
    const x = h.register(h.computer("x"));
    const s = h.session(x, "origin").id;
    const k = h.knowledge(x, "rule", { sessionId: s }).id;
    const y = join2(h, x, "y");
    settle(x, y);
    if (!rules.off) lib.reopen(h, x, "now");
    deleteSession(x, s);
    lib.edit(x, k, "Another text.");
    if (!rules.off) {
      x.store.db.exec("DELETE FROM cleared_refs; DELETE FROM deletion_record");
      lib.reopen(h, x, "rules");
      lib.upgrade(x);
    }
    return compare(settle(x, y), [
      ["x, recorded in", said(x, "knowledge", k), s, false],
      ["y, recorded in", said(y, "knowledge", k), s, true],
    ]);
  },
  "C4 emptied before the upgrade, no record"(h) {
    const { x, y, k, s, c } = pairOf(h);
    if (!rules.off) lib.reopen(h, x, "now");
    deleteSession(x, s);
    deleteSession(x, c.id);
    if (!rules.off) {
      x.store.db.exec("DELETE FROM cleared_refs; DELETE FROM deletion_record");
      lib.reopen(h, x, "rules");
      lib.upgrade(x);
    }
    return compare(settle(x, y), both(x, y, k, { s, c: pair(c) }));
  },
  "C4' the same, the row edited before the upgrade"(h) {
    const { x, y, k, s, c } = pairOf(h);
    if (!rules.off) lib.reopen(h, x, "now");
    deleteSession(x, s);
    deleteSession(x, c.id);
    lib.edit(x, k, "Another text.");
    if (!rules.off) {
      x.store.db.exec("DELETE FROM cleared_refs; DELETE FROM deletion_record");
      lib.reopen(h, x, "rules");
      lib.upgrade(x);
    }
    return compare(settle(x, y), both(x, y, k, { s, c: pair(c) }));
  },
};

/** A file whose rows name a row neither the file nor the computer has: one case a reference of the list. */
function missing(h, group) {
  const { machine, rows } = lib.everyReference(h);
  const file = exported(machine);
  const { table, columns, target } = group;
  const { id, names } = rows[`${table}.${columns[0]}`];
  if (file.tables[table].find((row) => row.id === id)?.[columns[0]] !== names)
    throw new Error(`The file does not name the row: ${table}.${columns[0]}`);
  const tables = lib.withoutRow(file.tables, target, names, `${table} ${id}`);
  const z = h.computer("z", machine.root);
  const bundle = { ...file, tables };
  const result = expect(z.store.importProjectData({ bundle, strategy: "newer-wins" }), "project_data_imported");
  const seen = said(z, table, id, columns[0], columns[1]);
  const reason = result.conflictDetails.find((c) => c.table === table && c.id === id)?.reason;
  const others = result.conflictDetails.filter((c) => !(c.table === table && c.id === id)).map((c) => c.table);
  return {
    row: seen.column === "no row" ? "refused" : "in",
    column: seen.column === "empty" ? "emptied" : seen.column,
    kept: seen.logical.startsWith(names),
    reason,
    others: [...new Set(others)],
  };
}

function run(version) {
  rules.off = version === "now";
  rules.wrong = new Set(["now", "rules"].includes(version) ? [] : [version]);
  const results = Object.entries(SCENARIOS).map(([name, scenario]) => {
    const history = new History(lib.mode());
    try {
      return { name, ...scenario(history) };
    } catch (error) {
      if (rules.wrong.size === 0) throw error;
      return { name, rounds: "-", wrong: [error.message.slice(0, 100)] };
    } finally {
      try {
        history.close();
      } catch {
        // A store the scenario closed.
      }
    }
  });
  if (!["now", "rules"].includes(version)) return { results };
  const probe = new History("rules");
  const groups = clearedGroups(probe.computer("schema").store.db);
  probe.close();
  const file = groups.map((group) => {
    const history = new History(lib.mode());
    const result = { name: `${group.table}.${group.columns.join(" + ")}`, ...missing(history, group) };
    history.close();
    return result;
  });
  return { results, file };
}

const WRONG = {
  "no record": "the columns are emptied and nothing is recorded",
  "export the column": "the file gets the column, not what the row says",
  "never put back": "an entry stays when its Session comes in",
  "audit the column": "the audit of a confirmation keeps the empty column as the state before",
  "no fill": "a value does not beat an empty one of before the upgrade",
};
const LIMITS = { "C4'": "a later write without the confirmation cannot be told from one that withdrew it" };

if (process.argv[2] === "--version") {
  process.stdout.write(`\n${JSON.stringify(run(process.argv[3]))}`);
} else {
  const versions = ["now", "rules", ...Object.keys(WRONG)];
  const done = {};
  const waiting = [...versions];
  const worker = async () => {
    for (let version = waiting.shift(); version; version = waiting.shift()) {
      const { stdout } = await promisify(execFile)(process.execPath, [import.meta.filename, "--version", version], {
        maxBuffer: 1e8,
      });
      done[version] = JSON.parse(stdout.slice(stdout.lastIndexOf("\n") + 1));
    }
  };
  await Promise.all(Array.from({ length: Math.min(availableParallelism(), 4) }, worker));

  console.log("two computers, files both ways until nothing is written\n");
  for (const [index, { name, rounds, wrong }] of done.rules.results.entries()) {
    const now = done.now.results[index];
    console.log(
      `${name}\n    now: ${now.rounds} rounds; ${now.wrong.join("; ") || "right"}\n   rule: ${rounds} rounds; ${wrong.join("; ") || "right"}`,
    );
  }
  console.log("\na file that names a row neither it nor the computer has");
  for (const [index, r] of done.rules.file.entries()) {
    const now = done.now.file[index];
    const text = (x) =>
      `row ${x.row}, column ${x.column}${x.kept ? ", value recorded" : ""}${x.reason ? `, "${x.reason}"` : ""}${x.others.length > 0 ? `, also refused: ${x.others.join(", ")}` : ""}`;
    console.log(`${r.name}\n    now: ${text(now)}\n   rule: ${text(r)}`);
  }
  console.log("");
  for (const { name, wrong } of done.rules.results) {
    const limit = LIMITS[name.split(" ")[0]];
    if (limit) check(`LIMIT, not a pass: ${name}: ${wrong.join("; ")}: ${limit}`, wrong.length > 0);
    else check(name, wrong.length === 0, wrong.join("; "));
  }
  for (const r of done.rules.file)
    check(
      `missing in the file: ${r.name}: the row is in, the column empty, the value recorded`,
      r.row === "in" && r.column === "emptied" && r.kept && !r.reason,
    );
  console.log("");
  for (const [version, what] of Object.entries(WRONG)) {
    const shown = done.rules.results.flatMap((r, index) =>
      r.wrong.length === 0 && done[version].results[index].wrong.length > 0 ? [r.name.split(" ")[0]] : [],
    );
    check(`wrong: ${what}: ${shown.join(", ") || "not shown"}`, shown.length > 0);
  }
  finish();
}
