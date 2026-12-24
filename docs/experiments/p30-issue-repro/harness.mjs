// Shared plumbing: a throwaway database written through the built store's public methods (`pnpm build` first), and the
// runner that holds a case against its hand-written answers, its truth function and its wrong answers.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isMainModule } from "../../../scripts/main-module.mjs";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";

export const directory = mkdtempSync(join(tmpdir(), "p30-issue-repro-"));
process.on("exit", () => rmSync(directory, { recursive: true, force: true }));

let files = 0;
const nextFile = () => join(directory, `db-${(files += 1)}.db`);

/** Stored times are milliseconds: the next write starts in a later one, so "later" is never a tie. */
export function tick() {
  const now = Date.now();
  while (Date.now() === now);
}

export class World {
  #names = new Map();
  #keys = 0;

  constructor(from) {
    this.file = nextFile();
    if (from) copyFileSync(from, this.file);
    this.store = new WorkIntelligenceStore(this.file, { backup: { directory: join(directory, "backups") } });
    // Throwaway data: skipping fsync keeps the large cases inside the time limit and changes no answer.
    this.store.databaseHandle.exec("PRAGMA synchronous = OFF");
  }

  close() {
    this.store.close();
    rmSync(this.file, { force: true });
  }

  /** A closed copy of the database as it is now; the world goes on. */
  snapshot() {
    this.store.databaseHandle.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const file = nextFile();
    copyFileSync(this.file, file);
    return file;
  }

  root(project) {
    return join(directory, `root-${project}`);
  }

  project(name, status = "tracked") {
    mkdirSync(this.root(name), { recursive: true });
    const found = this.store.databaseHandle.prepare("SELECT id FROM projects WHERE name = ?").get(name);
    const id = found?.id ?? this.store.addProject(name, this.root(name)).id;
    this.store.updateProject(id, { status });
    return id;
  }

  projectId(name) {
    return this.store.databaseHandle.prepare("SELECT id FROM projects WHERE name = ?").get(name).id;
  }

  /** The hand-written name of an id; an id no step named is shown as it is. */
  nameOf(id) {
    return this.#names.get(id) ?? id;
  }

  idOf(name) {
    for (const [id, known] of this.#names) if (known === name) return id;
    throw new Error(`No record is named ${name}.`);
  }

  name(id, name) {
    this.#names.set(id, name);
    return id;
  }

  namesFrom(other) {
    this.#names = new Map(other.#names);
    return this;
  }

  key() {
    this.#keys += 1;
    return `${this.file}-${this.#keys}`;
  }

  session(project, name, { files: changedFiles = [], completedAt, ...extra } = {}) {
    tick();
    const result = this.store.finalizeSession({
      projectRoot: this.root(project),
      idempotencyKey: this.key(),
      title: `Session ${name}`,
      summary: "Synthetic.",
      changedFiles,
      verification: { status: "passed" },
      ...(completedAt ? { completedAt } : {}),
      ...extra,
    });
    assert.equal(result.outcome, "finalized");
    return this.name(result.session.id, name);
  }

  knowledge(project, name, { appliesTo, ...extra } = {}) {
    tick();
    const result = this.store.recordKnowledge({
      projectRoot: this.root(project),
      idempotencyKey: this.key(),
      kind: "gotcha",
      title: `Rule ${name}`,
      body: "Synthetic body.",
      ...(appliesTo ? { appliesTo } : {}),
      ...extra,
    });
    assert.equal(result.outcome, "knowledge_recorded");
    return this.name(result.knowledge.id, name);
  }

  /** Rows as stored, for the truth functions. Every column is named: a column added later reaches no truth unasked. */
  facts() {
    const db = this.store.databaseHandle;
    const read = (sql) => db.prepare(sql).all();
    return {
      projects: read("SELECT id, name, status FROM projects"),
      sessions: read("SELECT id, project_id, completed_at, voided_at, changed_files_json FROM sessions"),
      links: read("SELECT session_id, related_session_id FROM session_links WHERE removed_at IS NULL"),
      knowledge: read(
        `SELECT id, project_id, session_id, status, title, body, applies_to_json, created_at, updated_at, review_json
         FROM knowledge`,
      ),
      feedback: read("SELECT knowledge_id, session_id, kind, occurred_at, reversed_at FROM knowledge_feedback"),
      pages: read("SELECT id, project_id, slug, version, sections_json, update_requested_at FROM knowledge_pages"),
    };
  }
}

const differs = (actual, expected) => {
  try {
    assert.deepStrictEqual(actual, expected);
    return undefined;
  } catch (error) {
    if (error instanceof assert.AssertionError) return error;
    throw error;
  }
};

/**
 * A case is `{ issue, contract, wrong, scenarios, random }`. A scenario has `kind` ("repro" is what the issue promises,
 * "control" must stay right, "record" is shown and not judged), the answer written by hand, and `run()`, which returns
 * `{ answer, truth, ask }`. A wrong version is a function of `{ answer, truth, ask }`.
 */
export function runCase(each) {
  const faults = [];
  const results = [];
  for (const scenario of each.scenarios) {
    let seen;
    try {
      seen = scenario.run();
    } catch (error) {
      faults.push(`${scenario.name}: ${error.stack}`);
      continue;
    }
    if (scenario.kind === "record") {
      results.push({ ...scenario, seen });
      continue;
    }
    if (differs(seen.truth, scenario.expected))
      faults.push(
        `${scenario.name}: the truth is ${JSON.stringify(seen.truth)}, by hand ${JSON.stringify(scenario.expected)}`,
      );
    results.push({ ...scenario, seen, failure: differs(seen.answer, scenario.expected) });
  }
  const repros = results.filter((result) => result.kind === "repro");
  const red = repros.filter((result) => result.failure).length;
  const status =
    faults.length > 0 || repros.length === 0
      ? "未判定"
      : red > 0
        ? "重現"
        : "已不能重現";
  const judged = results.filter((result) => result.kind !== "record");
  const wrong = each.wrong.map(([name, make]) => ({
    name,
    caughtBy: judged
      .filter((result) => differs(make(result.seen), result.expected))
      .map((result) => result.name),
  }));
  return { status, faults, results, wrong };
}

/** `node cases/<issue>.mjs`: fails with the first assertion the product breaks, or says that all hold. */
export function startCase(meta, each) {
  if (!isMainModule(meta)) return;
  const { faults, results } = runCase(each);
  for (const fault of faults) console.error(fault);
  if (faults.length > 0) process.exitCode = 2;
  for (const { kind, name, failure, seen } of results)
    if (kind === "record") console.log(`record  ${name} ${JSON.stringify(seen.answer)}`);
    else console.log(`${failure ? "RED  " : "green"} ${kind.padEnd(7)} ${name}`);
  const first = results.find((result) => result.failure);
  if (first) throw first.failure;
  if (faults.length === 0) console.log(`#${each.issue}: every assertion holds.`);
}

/** Fixed seed, fixed sequence. */
export function seeded(seed) {
  let state = (seed * 2654435761) >>> 0 || 1;
  return (below) => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state % below;
  };
}

/** Drops one step at a time while the history still differs: a locally shortest one. */
export function shrink(steps, stillDiffers) {
  let current = steps;
  for (let at = current.length - 1; at >= 0; at -= 1) {
    const shorter = current.filter((_, index) => index !== at);
    if (stillDiffers(shorter)) current = shorter;
  }
  return current;
}

/** `compare(steps)` answers `{ answer, right }`. Every seed is asked; the first one that differs is shrunk. */
export function compareRandomly({ seeds, generate, compare }) {
  let differ = 0;
  let first;
  for (let seed = 1; seed <= seeds; seed += 1) {
    const steps = generate(seeded(seed));
    const { answer, right } = compare(steps);
    if (!differs(answer, right)) continue;
    differ += 1;
    if (first) continue;
    const shortest = shrink(steps, (shorter) => {
      const again = compare(shorter);
      return differs(again.answer, again.right) !== undefined;
    });
    first = { seed, steps: shortest, ...compare(shortest) };
  }
  return { asked: seeds, differ, first };
}
