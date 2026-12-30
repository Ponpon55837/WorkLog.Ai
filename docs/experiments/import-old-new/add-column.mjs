// What one more column costs with the triggers of the schema and without them, median of 7.
// node docs/experiments/import-old-new/add-column.mjs <checkout>
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
const { WorkIntelligenceStore } = await import(pathToFileURL(process.argv[2] + "/packages/storage/dist/store.js").href);
const w = new WorkIntelligenceStore(":memory:");
const db = w.databaseHandle;
const n = () => db.prepare("SELECT count(*) n FROM sqlite_master WHERE type='trigger'").get().n;
const add = (p) => {
  const t = [];
  for (let i = 0; i < 7; i++) {
    const s = performance.now();
    db.exec(`ALTER TABLE knowledge ADD COLUMN ${p}${i} TEXT`);
    t.push(performance.now() - s);
  }
  return t.sort((a, b) => a - b)[3].toFixed(1);
};
console.log("triggers", n(), "add column ms", add("a"));
for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='trigger'").all())
  db.exec(`DROP TRIGGER "${name}"`);
console.log("triggers", n(), "add column ms", add("b"));
