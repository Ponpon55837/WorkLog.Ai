// node docs/experiments/exit-upgrade-writes/run-chains.mjs [--samples 31-38]
// What an upgrade must leave active when it applies the chain rule to rows that are there: both ends of a fork, every
// item of a cycle, and both sides of a link between two projects. The rule itself (the earlier items of one chain are
// archived) is judged by run-transfer.mjs. The rows are planted through SQL: no entry writes a cycle.
import { each, Report } from "./report.mjs";
import { chosenSamples, NEW, openRest, prepareSample, SAMPLE_VERSIONS, withDatabase } from "./world.mjs";

const report = new Report("chains");

/** name -> [id, project, status, what it replaces]; `may` lists the items the rule is free to archive. */
const CASES = {
  "fork: B1 and B2 each replace A": {
    rows: [
      ["fork-a", "alpha", "archived", null],
      ["fork-b1", "alpha", "active", "fork-a"],
      ["fork-b2", "alpha", "active", "fork-a"],
    ],
  },
  "fork: B1 and B2 each replace A, and A was made active again": {
    rows: [
      ["open-a", "alpha", "active", null],
      ["open-b1", "alpha", "active", "open-a"],
      ["open-b2", "alpha", "active", "open-a"],
    ],
    may: ["open-a"],
  },
  "cycle: A replaces C, B replaces A, C replaces B": {
    rows: [
      ["ring-a", "alpha", "active", "ring-c"],
      ["ring-b", "alpha", "active", "ring-a"],
      ["ring-c", "alpha", "active", "ring-b"],
    ],
  },
  "cycle: an item replaces itself": { rows: [["self", "alpha", "active", "self"]] },
  "two projects: an item replaces one of another project": {
    rows: [
      ["far-old", "beta", "active", null],
      ["far-new", "alpha", "active", "far-old"],
    ],
  },
};

function plant(world) {
  withDatabase(world.file, (db) => {
    db.exec("PRAGMA foreign_keys = OFF");
    const model = db.prepare("SELECT * FROM knowledge WHERE idempotency_key = 'alpha-lease-rule'").get();
    const project = (name) => db.prepare("SELECT id FROM projects WHERE name = ?").get(`Synthetic ${name}`).id;
    for (const { rows } of Object.values(CASES))
      for (const [id, name, status, supersedes] of rows) {
        const row = {
          ...model,
          id,
          project_id: project(name),
          session_id: null,
          idempotency_key: id,
          title: `Rule ${id}`,
          status,
          supersedes_id: supersedes,
        };
        const names = Object.keys(row);
        db.prepare(`INSERT INTO knowledge (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
          ...Object.values(row),
        );
      }
  });
}
const stored = (world) =>
  withDatabase(
    world.file,
    (db) => ({
      items: new Map(
        db
          .prepare("SELECT id, project_id, status, supersedes_id, updated_at FROM knowledge")
          .all()
          .map((row) => [row.id, row]),
      ),
      archivings: new Set(
        db
          .prepare("SELECT knowledge_id AS id FROM knowledge_audit WHERE action = 'archived'")
          .all()
          .map(({ id }) => id),
      ),
    }),
    { readOnly: true },
  );

/** Upgrades one sample and answers, by case, the items that changed and may not. The second start must agree. */
async function upgrade(version, patch) {
  const world = prepareSample(version);
  plant(world);
  const before = stored(world).items;
  const found = new Map(Object.keys(CASES).map((name) => [name, []]));
  let freed = [];
  for (const start of ["the upgrade", "the next start"]) {
    await (await openRest(NEW, world, { patch })).close();
    const { items, archivings } = stored(world);
    for (const [name, { rows, may = [] }] of Object.entries(CASES))
      for (const [id] of rows) {
        const changed = JSON.stringify(items.get(id)) !== JSON.stringify(before.get(id)) || archivings.has(id);
        if (changed && may.includes(id)) freed = [...new Set([...freed, `${id} ${items.get(id)?.status}`])];
        else if (changed)
          found.get(name).push(`${start}: ${id} was ${before.get(id).status}, is ${items.get(id)?.status}`);
      }
  }
  return { found, freed };
}

const versions = chosenSamples();
const results = new Map();
await each(versions, 4, async (version) => results.set(version, await upgrade(version)));
for (const name of Object.keys(CASES))
  report.check(
    name,
    versions.flatMap((version) =>
      results
        .get(version)
        .found.get(name)
        .map((breach) => `schema ${version}, ${breach}`),
    ),
    versions.length,
  );

const NEWEST = SAMPLE_VERSIONS.at(-1);
const [ruled, ...wrong] = await Promise.all(
  ["chain-rule-at-upgrade", "chain-keeps-one-branch", "chain-ignores-cycles", "chain-ignores-projects"].map(
    async (patch) => ({ patch, ...(await upgrade(NEWEST, patch)) }),
  ),
);
const redOf = ({ found }) => [...found].filter(([, breaches]) => breaches.length > 0);
console.log(
  `\nthe rule of an import, applied once by the upgrade: ${ruled.freed.join(", ") || "archives nothing here"}`,
);
report.check("an upgrade that applies the rule of an import passes every case, and archives A of the open fork", [
  ...redOf(ruled).flatMap(([, breaches]) => breaches),
  ...(ruled.freed.includes("open-a archived") ? [] : ["A stayed"]),
]);
for (const [index, kind] of ["fork", "cycle", "two projects"].entries()) {
  const red = redOf(wrong[index]);
  console.log(`\nwrong version ${wrong[index].patch}:`);
  for (const [name, breaches] of red) console.log(`  red: ${name}\n       ${breaches[0]}`);
  const only = red.length > 0 && red.every(([name]) => name.startsWith(kind));
  report.check(`wrong version ${wrong[index].patch}: only the cases of "${kind}" turn red`, only ? [] : ["not so"]);
}
report.finish();
