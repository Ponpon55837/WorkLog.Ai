// node docs/experiments/w2-path-case/run-cost.mjs
// What a read costs today and in the design, with 1,000 and 20,000 Sessions of one key. The counts are exact and repeat;
// the milliseconds are this machine's, the median of 9 reads. Bytes are the probe's, chars the answer's length.
import console from "node:console";
import { performance } from "node:perf_hooks";
import { DESIGN, dist, readerWith } from "./prototype.mjs";
import { openWorld } from "./world.mjs";

const { withReadProbe } = await dist("query/read-probe.js");
const Today = await readerWith([]);
const Design = await readerWith(DESIGN);

/** `count` Sessions as rows, every `rare`-th of them with the second spelling. */
function seeded(count, rare) {
  const world = openWorld();
  const project = world.addProject("alpha");
  const id = world.finalize(project, { files: ["src/a.ts"] });
  const columns = world.db
    .prepare("PRAGMA table_info(sessions)")
    .all()
    .map((column) => column.name)
    .filter((name) => !["walk_seq", "change_seq", "content_seq"].includes(name));
  const own = {
    id: "'c' || n",
    idempotency_key: "'c' || n",
    completed_at: "strftime('%Y-%m-%dT%H:%M:%fZ', '2025-01-01', '+' || n || ' minutes')",
    changed_files_json: rare ? `CASE WHEN n % ${rare} = 0 THEN '["src/A.ts"]' ELSE changed_files_json END` : "changed_files_json",
  };
  world.db
    .prepare(
      `INSERT INTO sessions (${columns.join(", ")})
       WITH RECURSIVE more(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM more WHERE n < ${count - 1})
       SELECT ${columns.map((name) => own[name] ?? name).join(", ")} FROM more, sessions WHERE id = ?`,
    )
    .run(id);
  world.settle();
  return { world, project };
}

const rows = [];
for (const [history, rare] of [
  ["one spelling", 0],
  ["1 in 100 is src/A.ts", 100],
]) {
  for (const count of [1_000, 20_000]) {
    const { world, project } = seeded(count, rare);
    const measure = (name, Reader, query) => {
      const reader = world.reader(Reader);
      const run = () => reader.get({ projectRoot: project.root, ...query });
      const { value, totals } = withReadProbe(world.db, run);
      const times = Array.from({ length: 9 }, () => {
        const started = performance.now();
        run();
        return performance.now() - started;
      }).sort((a, b) => a - b);
      const spelled = [...totals.bySql].find(([sql]) => sql.startsWith("SELECT path_exact AS path"))?.[1];
      const counted = [...totals.bySql].find(([sql]) => sql.includes("GROUP BY sp.verification_status"))?.[1];
      rows.push({
        history,
        count,
        read: name,
        executions: totals.executions,
        rows: totals.rows,
        bytes: totals.bytes,
        vmSteps: totals.vmSteps,
        ofTotals: counted?.vmSteps ?? 0,
        ofSpellings: spelled?.vmSteps ?? 0,
        ms: Number(times[4].toFixed(2)),
        chars: JSON.stringify(value).length,
      });
      return value;
    };
    const first = measure("key (default)", Today, { paths: ["src/a.ts"] });
    measure("key, design", Design, { paths: ["src/a.ts"] });
    const cursor = first.files[0].recent.completeness.nextCursor;
    measure("key, page 2", Design, { paths: ["src/a.ts"], cursor });
    for (const path of rare ? ["src/a.ts", "src/A.ts", "SRC/a.ts"] : ["src/a.ts", "src/A.ts"]) {
      measure(`exact ${path}, today`, Today, { paths: [path], match: "exact" });
      measure(`exact ${path}, design`, Design, { paths: [path], match: "exact" });
    }
    world.close();
  }
}
const names = Object.keys(rows[0]);
console.log(`| ${names.join(" | ")} |\n|${names.map(() => " --- |").join("")}`);
for (const row of rows) console.log(`| ${names.map((name) => row[name].toLocaleString("en-US")).join(" | ")} |`);
