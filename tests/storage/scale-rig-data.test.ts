// The synthetic files of the scale rig (docs/testing.md, "大量資料試跑"): how the rows are cut into transactions changes
// nothing in them, and the control group's answers stay the same while the history around them grows.
import { createHash } from "node:crypto";
import { renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, it } from "vitest";
import { rigQuestions } from "../../packages/storage/bench/lib/rig-questions.mjs";
import { plantTargets } from "../../packages/storage/bench/lib/scale-targets.mjs";
import { generateScaleDatabase, specOfSize, TIERS } from "../../packages/storage/bench/lib/synthetic-scale.mjs";
import { pinClock, seedRandomUuids } from "../../packages/storage/bench/lib/work-baseline.mjs";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const MIB = 1024 * 1024;
const BATCH = 4 * MIB;
const workspace = makeTemporaryDirectory("wi-scale-rig-");
const repositoryRoot = fileURLToPath(new URL("../../", import.meta.url));

type Generated = Awaited<ReturnType<typeof generateScaleDatabase>>;
type Options = Partial<Parameters<typeof generateScaleDatabase>[0]>;

/** A file of its own, always generated at one path (the projects' roots are in it), as a run of its own would. */
async function generated<T>(name: string, tier: number, options: Options, read: (file: Generated) => T) {
  const directory = join(workspace, "generated");
  const clock = Date;
  const restoreUuids = seedRandomUuids();
  pinClock(undefined, { logical: true });
  const file = await generateScaleDatabase({ tier, directory, repositoryRoot, extra: plantTargets, ...options });
  restoreUuids();
  globalThis.Date = clock;
  const answer = read(file);
  file.store.close();
  renameSync(directory, join(workspace, name));
  return { answer, stats: file.stats, path: join(workspace, name, `scale-${tier}.sqlite`) };
}

/** Every table with its rows in rowid order; the id and the author each database draws for itself are left out. */
function tablesOf(path: string): Record<string, string> {
  const database = new DatabaseSync(path, { readOnly: true });
  const own = database.prepare("SELECT database_id, author FROM change_revisions").get()!;
  const text = (value: unknown) =>
    `${String(value).replaceAll(String(own["author"]), "author").replaceAll(String(own["database_id"]), "database")}\0`;
  const names = database
    .prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type IN ('table', 'shadow')")
    .all();
  const tables = names.map(({ name }) => {
    const hash = createHash("sha256");
    let rows = 0;
    for (const row of database.prepare(`SELECT * FROM "${String(name)}"`).iterate()) {
      for (const value of Object.values(row)) hash.update(value instanceof Uint8Array ? value : text(value));
      rows += 1;
    }
    return [String(name), `${rows} rows, ${hash.digest("hex").slice(0, 16)}`];
  });
  database.close();
  return Object.fromEntries(tables) as Record<string, string>;
}

const asked = ({ store, refs }: Generated) =>
  rigQuestions({ store, project: refs.projects[0]! }).map(({ ask, ...question }) => ({ ...question, hits: ask() }));

/** The unrelated history: what the generator copied, without its templates and the control group. */
function rowsOf(path: string): Record<string, number> {
  const database = new DatabaseSync(path, { readOnly: true });
  const count = (where: string) => Number(database.prepare(`SELECT count(*) AS n FROM ${where}`).get()!["n"]);
  const rows = { sessions: count("sessions WHERE id GLOB 's-*'"), events: count("work_events WHERE id GLOB 'e-*'") };
  database.close();
  return rows;
}

/** One question a line: its name and the hits it found. */
const hitsOf = (answer: ReturnType<typeof asked>, grows: boolean) =>
  answer.filter((question) => question.grows === grows).map(({ name, hits }) => `${name}: ${hits}`);

describe("the scale rig's files", () => {
  let small: Awaited<ReturnType<typeof generated<ReturnType<typeof asked>>>>;
  let whole: typeof small;
  let batched: typeof small;

  beforeAll(async () => {
    small = await generated("small", 500, { storedSeparator: "\\" }, asked);
    whole = await generated("whole", 1_000, {}, asked);
    batched = await generated("batched", 1_000, { batchBytes: BATCH }, asked);
  }, 60_000);

  it("holds the same rows in every table, however they are cut into transactions", () => {
    expect(batched.stats["batches"]).toBeGreaterThan(Number(whole.stats["batches"]));
    expect(tablesOf(batched.path)).toEqual(tablesOf(whole.path));
  });

  it("writes no more in a batch than asked for and one Session", () => {
    expect(whole.stats["largestBatchBytes"]).toBeGreaterThan(BATCH);
    expect(batched.stats["largestBatchBytes"]).toBeLessThan(BATCH + MIB);
  });

  it("finds the control group's hits at any size, with either separator, while only the history grows", () => {
    expect(hitsOf(small.answer, false)).toEqual(hitsOf(whole.answer, false));
    expect(hitsOf(small.answer, true)).not.toEqual(hitsOf(whole.answer, true));
    for (const question of [...small.answer, ...whole.answer])
      expect(question).toMatchObject({ hits: question.expected });
    expect(Object.values(rowsOf(small.path)).map((rows) => 2 * rows)).toEqual(Object.values(rowsOf(whole.path)));
  });

  it("gives the registered tiers their own numbers", () => {
    for (const tier of Object.values(TIERS)) expect(specOfSize(tier.sessions)).toEqual(tier);
  });
});
