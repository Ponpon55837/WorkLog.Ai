// node states.mjs <base dist> <new dist>: the two "not in progress" conditions against the shared state expression; the
// start rule of the concurrent-Session veto; the plan of the timeline's own counts on this Node.
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { mulberry32 } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";

const [base, next] = process.argv.slice(2);
const load = (dist, path) => import(pathToFileURL(resolve(dist, path)).href);
const old = { list: (await load(base, "session-repository.js")).sessionNotInProgressSql(""), page: (await load(base, "knowledge-page-progress.js")).NOT_IN_PROGRESS };
const now = { list: (await load(next, "session-repository.js")).sessionNotInProgressSql(""), page: (await load(next, "knowledge-page-progress.js")).NOT_IN_PROGRESS };
const db = new DatabaseSync(":memory:");
console.log(process.version, "SQLite", db.prepare("SELECT sqlite_version() AS v").get().v);
const ask = (sql, text) => {
  try {
    return String(db.prepare(`SELECT ${sql} AS value FROM (SELECT ? AS verification_json)`).get(text).value);
  } catch (error) {
    return error.message;
  }
};
const random = mulberry32(5);
const pick = (list) => list[Math.floor(random() * list.length)];
const value = (depth = 0) => pick([null, 0, 1, "", "in_progress", "passed", "failed", true, [], {}, ...(depth < 2 ? [[value(depth + 1)], { status: value(depth + 1), gaps: value(depth + 1) }] : [])]);
let differs = 0;
for (let index = 0; index < 3000; index += 1) {
  const text = pick([JSON.stringify({ status: value(), gaps: value() }), JSON.stringify(value()), null]);
  for (const key of ["list", "page"]) if (ask(old[key], text) !== ask(now[key], text)) differs += 1;
}
console.log("valid JSON, 3000 texts: differences", differs);
for (const text of ["{broken", ""]) console.log(JSON.stringify(text), "before:", ask(old.list, text), "/", ask(old.page, text), "| after:", ask(now.list, text), "/", ask(now.page, text));

const start = (sql, [s, c, e]) => db.prepare(`SELECT ${sql} AS v FROM (SELECT ? AS started_at, ? AS completed_at)`).get(...(sql.includes("COALESCE") ? [e] : [e, e]), s, c).v;
const reversed = ["2026-01-01T12:00:00.000Z", "2026-01-01T10:00:00.000Z", "2026-01-01T11:00:00.000Z"];
console.log("veto, start 12:00 after completion 10:00, window end 11:00: before", start("COALESCE(started_at, completed_at) <= ?", reversed), "after", start("(started_at <= ? OR completed_at <= ?)", reversed));
const at = (hour) => `2026-01-01T0${hour}:00:00.000Z`;
let wrong = 0;
for (const s of [null, 1, 2, 3, 4]) for (const c of [1, 2, 3, 4]) for (const e of [1, 2, 3, 4]) {
  const effective = s !== null && s < c ? s : c;
  if (Boolean(start("(started_at <= ? OR completed_at <= ?)", [s && at(s), at(c), at(e)])) !== effective <= e) wrong += 1;
}
console.log("veto rule against the effective start, 80 orders: differences", wrong);
