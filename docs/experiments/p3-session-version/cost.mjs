// Counted work of one import, before and after, over a project of 1,000 and of 20,000 Sessions. Writes cost-<n>.out.
//
//   node cost.mjs <sessions>
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { product } from "./copy.mjs";

const size = Number(process.argv[2] ?? 1000);
const memory = mkdtempSync(join(tmpdir(), "p3-cost-"));
const root = join(memory, "orchard");
mkdirSync(root);
const copyOf = (value) => JSON.parse(JSON.stringify(value));
const at = (day) => new Date(Date.UTC(2030, 0, day)).toISOString();
const lines = [`one import of ${size} Sessions`];
const say = (line) => {
  lines.push(line);
  console.log(line);
};

const FILES = {
  "the same file again": () => {},
  "every Session only linked to there": (row) => Object.assign(row, { updated_at: at(3) }),
  "every hundredth edited there": (row, index) =>
    index % 100 === 0 && Object.assign(row, { title: "Edited", updated_at: at(3), content_updated_at: at(3) }),
  "every one edited there": (row) => Object.assign(row, { title: "Edited", updated_at: at(3), content_updated_at: at(3) }),
};

let first;
for (const build of ["start", "version"]) {
  const { WorkIntelligenceStore, withReadProbe } = await product(build);
  if (!first) {
    const seed = new WorkIntelligenceStore(":memory:");
    const project = seed.addProject("Orchard", root);
    seed.updateProject(project.id, { status: "tracked" });
    const { session } = seed.finalizeSession({ projectRoot: root, idempotencyKey: "one", title: "Same", summary: "Fictional." });
    first = JSON.parse(JSON.stringify(seed.exportProjectData({ type: "all" })));
    seed.close();
    const [row] = first.tables.sessions.filter(({ id }) => id === session.id);
    const times = { created_at: at(1), completed_at: at(1), updated_at: at(2), content_updated_at: at(2) };
    first.tables.sessions = Array.from({ length: size }, (_, index) => ({ ...row, ...times, id: randomUUID(), idempotency_key: `key-${index}` }));
    if (first.manifest?.counts) first.manifest.counts.sessions = size;
  }
  // Each case opens its own copy of one database: a statement the store kept from an earlier import is not counted.
  const stored = join(memory, `${build}.db`);
  const here = new WorkIntelligenceStore(stored);
  here.importProjectData({ bundle: copyOf(first), strategy: "newer-wins" });
  here.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  here.close();
  say(`== ${build}`);
  for (const [name, change] of Object.entries(FILES)) {
    const bundle = copyOf(first);
    bundle.tables.sessions.forEach(change);
    const path = join(memory, "case.db");
    copyFileSync(stored, path);
    const target = new WorkIntelligenceStore(path, { backup: { directory: mkdtempSync(join(memory, "backups-")) } });
    let value;
    let totals;
    try {
      withReadProbe(target.db, (counted) => {
        totals = counted;
        value = target.importProjectData({ bundle, strategy: "newer-wins" });
      });
    } catch (error) {
      // An import that writes takes a backup first, on a connection of its own: nine statements, the same for each build.
      if (error.uncounted?.length !== 9 || !error.uncounted.some((sql) => sql.includes("VACUUM INTO"))) throw error;
    }
    const { executions, rows, bytes, vmSteps, changes } = totals;
    say(
      `${name.padEnd(36)} updated ${String(value.updates.sessions).padStart(5)}  executions ${String(executions).padStart(6)}  ` +
        `rows ${String(rows).padStart(7)}  bytes ${String(bytes).padStart(9)}  vmSteps ${String(vmSteps).padStart(9)}  rows written ${changes}`,
    );
    target.close();
    for (const end of ["", "-wal", "-shm"]) rmSync(path + end, { force: true });
  }
}
rmSync(memory, { recursive: true, force: true });
writeFileSync(new URL(`cost-${size}.out`, import.meta.url), `${lines.join("\n")}\n`);
