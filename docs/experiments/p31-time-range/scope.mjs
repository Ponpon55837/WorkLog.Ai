// node scope.mjs <fixture.json> <new dist> (Node 26): VM steps of the timeline of one project before and after another
// project gains 2,000 Sessions of two days that end after the range. A read's work must not grow with them (E1).
import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

const [fixture, next] = process.argv.slice(2);
const { after, projects } = JSON.parse(readFileSync(fixture, "utf8"));
const core = await import(pathToFileURL(resolve(import.meta.dirname, "../../../packages/core/dist/index.js")).href);
const { TimelineRepository } = await import(pathToFileURL(resolve(next, "timeline-repository.js")).href);
const zone = ["Asia/Taipei", core.CALENDAR_RANGE_RULES.timeline];
const range = core.resolveCalendarRange({ from: "2024-03-01", to: "2024-03-31" }, ...zone);
const file = join(tmpdir(), `p31-scope-${process.pid}.sqlite`);
copyFileSync(after, file);
const db = new DatabaseSync(file);
const [read, other] = projects;
const steps = () => {
  const statements = [];
  const prepare = db.prepare.bind(db);
  db.prepare = (sql) => (statements.push(prepare(sql)), statements.at(-1));
  new TimelineRepository(db).timeline({ projectIds: [read], scope: "", range });
  db.prepare = prepare;
  return statements.reduce((total, statement) => total + statement.stat("vmStep"), 0);
};
steps();
const before = steps();
const { n } = db.prepare("SELECT MIN(2000, COUNT(*)) AS n FROM sessions WHERE project_id = ?").get(other);
db.prepare(
  `UPDATE sessions SET started_at = '2024-05-01T00:00:00.000Z', completed_at = '2024-05-03T00:00:00.000Z'
   WHERE id IN (SELECT id FROM sessions WHERE project_id = ? LIMIT 2000)`,
).run(other);
console.log(`steps before ${before}, after ${n} long Sessions of another project ${steps()}`);
db.close();
rmSync(file);
