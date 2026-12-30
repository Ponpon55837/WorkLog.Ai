// How long each migration takes on a new empty database, median of 7, on the built packages of one checkout.
// node docs/experiments/import-old-new/migrations.mjs <checkout>
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const repo = process.argv[2];
let marks = [];
const op = DatabaseSync.prototype.prepare;
DatabaseSync.prototype.prepare = function (sql) {
  const st = op.call(this, sql);
  if (/INSERT INTO schema_migrations/.test(sql)) {
    const r = st.run.bind(st);
    return new Proxy(st, {
      get(t, k) {
        if (k === "run")
          return (...a) => {
            const x = r(...a);
            marks.push([a.find((v) => typeof v === "number") ?? JSON.stringify(a), performance.now()]);
            return x;
          };
        const v = t[k];
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  }
  return st;
};
const { WorkIntelligenceStore } = await import(pathToFileURL(join(repo, "packages/storage/dist/store.js")).href);
const by = new Map(),
  tot = [],
  rest = [];
for (let i = 0; i < 8; i++) {
  marks = [];
  const d = mkdtempSync(join(tmpdir(), "wi-m-"));
  const s = performance.now();
  const w = new WorkIntelligenceStore(join(d, "a.sqlite"));
  const e = performance.now();
  w.close();
  rmSync(d, { recursive: true });
  if (!i) continue;
  tot.push(e - s);
  let p = s;
  for (const [v, t] of marks) {
    (by.get(v) ?? by.set(v, []).get(v)).push(t - p);
    p = t;
  }
  rest.push(e - p);
}
const med = (a) => a.sort((x, y) => x - y)[a.length >> 1];
console.log("total", med(tot).toFixed(0), "after last", med(rest).toFixed(0));
console.log(
  [...by]
    .map(([v, a]) => [v, med(a)])
    .sort((a, b) => b[1] - a[1])
    .slice(0, 16)
    .map(([v, t]) => v + ":" + t.toFixed(0))
    .join("  "),
);
