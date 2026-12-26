// node plan.mjs <fixture.json> <base dist> <new dist>: the plans of the timeline's own statements over Sessions, before
// and after, for one month of every project.
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [fixture, base, next] = process.argv.slice(2);
const files = JSON.parse(readFileSync(fixture, "utf8"));
const projects = files.projects.slice(0, 2);
const { CALENDAR_RANGE_RULES, resolveCalendarRange } = await import(
  pathToFileURL(resolve(import.meta.dirname, "../../../packages/core/dist/index.js")).href
);
const range = resolveCalendarRange({ from: "2026-03-01", to: "2026-03-31" }, "Asia/Taipei", CALENDAR_RANGE_RULES.timeline);
console.log(process.version);
for (const [name, dist, file] of [
  ["before", base, files.before],
  ["after", next, files.after],
]) {
  const { TimelineRepository } = await import(pathToFileURL(resolve(dist, "timeline-repository.js")).href);
  const db = new DatabaseSync(file, { readOnly: true });
  const seen = new Set();
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => (seen.add(sql), prepare(sql));
  new TimelineRepository(db).timeline({ projectIds: projects, scope: "", range });
  for (const sql of seen) {
    if (!/COUNT\(\*\) AS sessions|^SELECT 's' AS source/.test(sql)) continue;
    console.log(`-- ${name}: ${sql.replace(/\s+/g, " ").slice(0, 60)}`);
    for (const { detail } of prepare(`EXPLAIN QUERY PLAN ${sql}`).all()) if (/sessions| s |s USING/.test(detail)) console.log(`   ${detail}`);
  }
  db.close();
}
