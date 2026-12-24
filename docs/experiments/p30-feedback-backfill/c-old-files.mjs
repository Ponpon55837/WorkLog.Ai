// C. A file an old version exported has to end as the same rows whichever way it arrives: old store -> export -> import
// into the new version, or old store -> upgrade. The upgrade's answers were checked by hand in a-backfill.mjs.
import { Buffer } from "node:buffer";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { URL } from "node:url";
import { directory, productUrl, replicaUrl, ruleUrl } from "./replica.mjs";
import { copyOf, files, named, same } from "./shapes.mjs";
import { check, Computer, finish, red } from "./world.mjs";

const startedAt = performance.now();
const { WorkIntelligenceStore: Old } = await import(productUrl);
const { WorkIntelligenceStore: New } = await import(replicaUrl());
const { derivedOf } = await import(ruleUrl());
const { readProjectDataImportBytes } = await import(new URL("project-data-import-stream.js", replicaUrl()).href);

/** The way the App and the CLI read a file: row by row, with the long columns left on disk. */
let streams = 0;
function importStreamed(computer, bundle) {
  const bytes = Buffer.from(JSON.stringify({ bundle, remap: [], strategy: "newer-wins" }));
  const spillPath = join(directory, `import-${(streams += 1)}.spill`);
  const validated = readProjectDataImportBytes(bytes, { envelope: "request", spillPath });
  try {
    return computer.store.importProjectData(validated);
  } finally {
    validated.dispose();
  }
}

/** What the file is made to lack, in the store it is exported from and so in the file alike. */
const VARIANTS = {
  "as exported": [],
  "no report rows": ["knowledge_feedback"],
  "three columns only (no report rows, no audit)": ["knowledge_feedback", "knowledge_audit"],
};
const pairs = files.flatMap(({ era, path, cases }) =>
  Object.entries(VARIANTS).map(([variant, tables]) => {
    const settled = copyOf(path);
    // The old product first: a store of schema 46 exports only after its own upgrade to 75.
    new Computer(Old, settled).close();
    const db = new DatabaseSync(settled);
    for (const table of tables) db.exec(`DELETE FROM ${table}`);
    db.close();
    const old = new Computer(Old, settled);
    const file = old.export();
    old.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    old.close();
    // Every accepted file has the two tables, if only as an empty list: one without the key is refused as malformed.
    for (const table of tables) if (file.tables[table].length > 0) throw new Error(`${variant}: ${table} is not empty`);
    return { era, variant, store: settled, file, cases };
  }),
);

const rowsOf = (computer, id) =>
  computer.rows(id).map((row) => Object.fromEntries(Object.entries(row).filter(([column]) => column !== "walk_seq")));
const facts = (computer, id) => rowsOf(computer, id).map((row) => ({ ...row, id: undefined }));
/** An import changes the bundle it is given. */
const copy = (file) => JSON.parse(JSON.stringify(file));

function verify(print) {
  const broken = [];
  const expect = (ok, text) => ok || broken.push(text);
  const upgraded = new Map();
  for (const { era, variant, store, file, cases } of pairs) {
    const label = `from ${era}, ${variant}`;
    try {
      const one = new Computer(New, copyOf(store));
      const two = new Computer(New);
      two.import(copy(file));
      const three = new Computer(New);
      importStreamed(three, file);
      for (const { id, name } of cases) {
        expect(same(rowsOf(one, id), rowsOf(two, id)), `${label}, ${name}: rows differ`);
        expect(same(rowsOf(two, id), rowsOf(three, id)), `${label}, ${name}: rows differ when the file is streamed`);
        const [left, right] = [one, two].map((computer) => named(derivedOf(computer.db, id)));
        expect(same(left, right), `${label}, ${name}: ${JSON.stringify(left)} but ${JSON.stringify(right)}`);
      }
      expect(!two.import(copy(file)).changed, `${label}: the same file writes again`);
      expect(!importStreamed(three, file).changed, `${label}: the same file, streamed, writes again`);
      three.close();
      expect(!one.import(copy(file)).changed, `${label}: the file writes into the store it came from, upgraded`);
      if (print) {
        const total = cases.reduce((sum, { id }) => sum + rowsOf(two, id).length, 0);
        console.log(`     ${label}: ${cases.length} items, ${total} report rows, equal both ways`);
      }
      upgraded.set(label, one);
    } catch (error) {
      expect(false, `${label}: throws ${error.message.slice(0, 160)}`);
    }
  }
  // The file that lacks the audit names its rows by content, the upgraded store by the audit: one fact, two ids.
  for (const era of [46, 75]) {
    const target = upgraded.get(`from ${era}, no report rows`);
    const poor = pairs.find((pair) => pair.era === era && pair.variant.startsWith("three"));
    if (!target) continue;
    const before = new Map(poor.cases.map(({ id }) => [id, facts(target, id)]));
    const otherNames = poor.cases.find(({ name }) => name === "audit but no row, person").id;
    try {
      target.import(copy(poor.file));
      for (const { id, name } of poor.cases) {
        // Without the audit, the time a deleted Session left reads as a person's: the one fact such a file adds.
        const added = name === "source Session deleted, only its time left, audit names it" ? 1 : 0;
        expect(
          facts(target, id).length === before.get(id).length + added,
          `from ${era}, ${name}: ${facts(target, id).length} rows after a file without the audit`,
        );
      }
      // A person withdraws here; every old file still says the confirmation in its column.
      const at = named(derivedOf(target.db, otherNames)).at;
      expect(target.withdraw(otherNames, at), `from ${era}: a filled-in confirmation cannot be withdrawn`);
      for (const { file, variant } of pairs.filter((pair) => pair.era === era)) {
        target.import(copy(file));
        expect(
          derivedOf(target.db, otherNames).at === null,
          `from ${era}: "${variant}" brings a withdrawn confirmation back`,
        );
      }
    } catch (error) {
      expect(false, `from ${era}, two names of one fact: throws ${error.message.slice(0, 160)}`);
    }
  }
  for (const computer of upgraded.values()) computer.close();
  return broken;
}

const broken = verify(true);
check(`${pairs.length} files, ${pairs.reduce((sum, { cases }) => sum + cases.length, 0)} items`, broken.length === 0);
for (const text of broken) console.log(`     ${text}`);
for (const mutant of [
  "a file is not converted",
  "a streamed row is read as it is",
  "a person's report has no natural key",
  "the file's state wins",
  "random ids",
  "a reversed row is no row",
  "a deleted Session's time is a person's",
]) {
  globalThis.p30Mutant = mutant;
  red(mutant, verify());
}
globalThis.p30Mutant = undefined;

// The other direction: a file of the new version in the hands of the old one.
const next = new Computer(New, copyOf(files[1].path));
const told = new Computer(Old);
try {
  const result = told.store.importProjectData({ bundle: next.export(), remap: [], strategy: "newer-wins" });
  console.log(`     new file into the old version: ${JSON.stringify(result).slice(0, 220)}`);
} catch (error) {
  console.log(`     new file into the old version: refused, ${error.message.slice(0, 200)}`);
}
finish(startedAt);
