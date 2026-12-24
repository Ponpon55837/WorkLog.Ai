// node density.mjs [--out=file.json]   at how many Sessions an hour do hour buckets cost less than the wide index?
//
// The tiers spread the largest project over four years, 0.57 Sessions an hour at most, so an hour bucket holds about
// one Session there. Here 28 days of one project hold 0.25 to 20 an hour, spread evenly or only in working hours.
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { copier, mulberry32, templateRow } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { install, uninstall } from "./designs.mjs";
import { addStartsAndStatuses, generate } from "./fixture.mjs";
import { guarded } from "./guard.mjs";
import { daysOf, productSql } from "./product.mjs";
import * as readers from "./readers.mjs";
import { measureRead } from "./work.mjs";

const HOUR = 3_600_000;
const DAYS = 28;
const DENSITIES = [0.25, 0.5, 1, 2, 5, 10, 20];
const SHAPES = {
  even: () => true,
  // Monday to Friday, 09:00 to 17:00 in Taipei: 160 of the 672 hours.
  "working hours": (ms) => {
    const local = new Date(ms + 8 * HOUR);
    return local.getUTCDay() % 6 !== 0 && local.getUTCHours() >= 9 && local.getUTCHours() < 17;
  },
};

await guarded(async (directory) => {
  const { file, projects } = await generate("S", directory);
  const database = new DatabaseSync(file);
  database.exec("PRAGMA synchronous = OFF; PRAGMA cache_size = -500000");
  const [project] = projects;
  const template = templateRow(database, "SELECT * FROM sessions WHERE id = 's-0-1'");
  const add = copier(database, "sessions", template);
  const random = mulberry32(20_261_225);
  const windows = [];
  let made = 0;
  database.exec("BEGIN");
  for (const [shape, open] of Object.entries(SHAPES))
    for (const density of DENSITIES) {
      const from = new Date(Date.UTC(2030 + windows.length, 2, 4)).toISOString().slice(0, 10);
      const to = new Date(Date.UTC(2030 + windows.length, 2, 3 + DAYS)).toISOString().slice(0, 10);
      const [[, start]] = daysOf("Asia/Taipei", from, from);
      for (let count = 0; count < density * DAYS * 24; ) {
        const completed = Date.parse(start) + Math.floor(random() * DAYS * 24 * HOUR);
        if (!open(completed)) continue;
        count += 1;
        made += 1;
        const id = `dense-${made}`;
        add({ id, idempotency_key: id, project_id: project, completed_at: new Date(completed).toISOString() });
      }
      windows.push({ shape, density, from, to });
    }
  database.exec("COMMIT");
  addStartsAndStatuses(database);
  const sql = productSql(database);
  const variants = {
    current: [[], readers.dailyRows(sql)],
    "hour buckets": [["hour"], readers.dailyBuckets(sql)],
    "wide index": [["wide"], readers.dailyRows(sql)],
  };
  const answers = new Map();
  for (const [name, [designs, read]] of Object.entries(variants)) {
    for (const design of designs) install(database, design);
    database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    for (const window of windows)
      for (const zone of ["Asia/Taipei", "Asia/Kathmandu"]) {
        const days = daysOf(zone, window.from, window.to);
        const key = `${window.from} ${zone}`;
        window[`${name}, ${zone}`] = measureRead(database, file, (meter) => {
          const answer = read(meter, [project], days);
          if (!answers.has(key)) answers.set(key, answer);
          assert.deepEqual([...answer].sort(), [...answers.get(key)].sort(), `${name}: ${key}`);
        });
      }
    for (const design of designs) uninstall(database, design);
  }
  database.close();
  const out = process.argv.slice(2).find((argument) => argument.startsWith("--out="))?.slice("--out=".length);
  if (out) writeFileSync(out, `${JSON.stringify({ node: process.version, days: DAYS, windows }, null, 2)}\n`);
  for (const { shape, density, from, to, ...reads } of windows)
    console.log(
      `${shape}, ${density} an hour (${from} to ${to}): ${Object.entries(reads)
        .map(([name, { visited, steps, pages }]) => `${name} ${visited} rows ${steps} steps ${pages} pages`)
        .join("; ")}`,
    );
});
