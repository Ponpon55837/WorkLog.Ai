// C. Random writes through the product's own entry points. After every one the table must be its definition over
// search_paths, by the two difference queries and by truth.mjs, which split the paths by different methods.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { redactDatabase, WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { maintainDatabase } from "../../../packages/storage/dist/database-maintenance.js";
import { SearchRepository } from "../../../packages/storage/dist/search-repository.js";
import { deepPath, longPath, random, randomPath } from "./data.mjs";
import { EXTRA_SQL, MISSING_SQL, install } from "./tails.mjs";
import { tableFromRows } from "./truth.mjs";

// Assembled so that no scanner takes this file for a leak; the redaction's own rule must match it.
const SECRET = ["ghp", "0123456789abcdefghijklmnopqrstuvwxyz"].join("_");

const must = (result, outcome) => {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, received ${JSON.stringify(result)}`);
  return result;
};

/** @returns {string[]} what is wrong with the table now; empty when it is exactly its definition. */
export function tableProblems(db) {
  const missing = db.prepare(MISSING_SQL).all();
  const extra = db.prepare(EXTRA_SQL).all();
  const problems = [];
  if (missing.length > 0) problems.push(`missing ${missing.length}, e.g. ${JSON.stringify(missing[0])}`);
  if (extra.length > 0) problems.push(`extra ${extra.length}, e.g. ${JSON.stringify(extra[0])}`);
  const expected = tableFromRows(db.prepare("SELECT project_id, path FROM search_paths").all());
  const actual = tableContents(db);
  const difference = expected.symmetricDifference(actual).size;
  if (difference !== missing.length + extra.length || difference > 0 !== problems.length > 0)
    problems.push(`the difference queries report ${missing.length + extra.length} rows, the segments ${difference}`);
  return problems;
}

export const tableContents = (db) =>
  new Set(
    db
      .prepare("SELECT project_id, tail, head FROM exp_path_tails")
      .all()
      .map((row) => JSON.stringify([row.project_id, row.tail, row.head])),
  );

export class World {
  directory = mkdtempSync(join(tmpdir(), "p26-path-tails-"));
  file = join(this.directory, "facts.db");
  backup = { directory: join(this.directory, "backups") };
  projects = [];
  serial = 0;
  done = {};

  constructor(mode) {
    this.open();
    install(this.db, mode);
  }

  get db() {
    return this.store.db;
  }

  open() {
    this.store = new WorkIntelligenceStore(this.file, { backup: this.backup });
  }

  closed(run) {
    this.store.close();
    try {
      return run();
    } finally {
      this.open();
    }
  }

  close() {
    this.store.close();
    rmSync(this.directory, { recursive: true, force: true });
  }

  sessions = () => this.db.prepare("SELECT id, project_id FROM sessions ORDER BY rowid").all();
  setFiles(id, files) {
    this.db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run(JSON.stringify(files), id);
  }

  addProject(name) {
    const root = join(this.directory, `root-${(this.serial += 1)}`);
    mkdirSync(root);
    const { id } = this.store.addProject(name, root);
    this.store.updateProject(id, { status: "tracked" });
    this.projects.push({ id, name, root });
    return this.projects.at(-1);
  }

  finalize(store, root, files) {
    const key = `session-${(this.serial += 1)}`;
    return must(
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: key,
        summary: "Synthetic.",
        completedAt: new Date(Date.UTC(2026, 0, 1 + (this.serial % 28))).toISOString(),
        changedFiles: files,
        verification: { status: "passed" },
      }),
      "finalized",
    ).session.id;
  }

  remember(project, references) {
    const key = `knowledge-${(this.serial += 1)}`;
    return must(
      this.store.recordKnowledge({
        projectRoot: project.root,
        idempotencyKey: key,
        kind: "gotcha",
        title: key,
        body: "Synthetic.",
        references,
      }),
      "knowledge_recorded",
    ).knowledge.id;
  }

  deleteSession(id) {
    must(this.store.setSessionVoid({ sessionId: id, voided: true, reason: "Synthetic." }), "session_void_updated");
    must(this.store.deleteSession(id), "session_deleted");
  }

  /** A second computer's export of a project with this root, imported here. */
  import(project, fileLists) {
    const other = new WorkIntelligenceStore(":memory:");
    try {
      const { id } = other.addProject(project.name, project.root);
      other.updateProject(id, { status: "tracked" });
      for (const files of fileLists) this.finalize(other, project.root, files);
      const bundle = JSON.parse(JSON.stringify(other.exportProjectData({ type: "project", projectId: id })));
      this.store.importProjectData({ bundle, remap: [] });
    } finally {
      other.close();
    }
  }

  /**
   * A reference that holds a secret, as an old version left it: the redaction changes the path's text. It masks a
   * Knowledge's references and not a Session's changed files, so only the first can leave a path behind.
   */
  redact(project) {
    const id = this.remember(project, ["src/kept.ts"]);
    this.db
      .prepare("UPDATE knowledge SET references_json = ? WHERE id = ?")
      .run(JSON.stringify([`keys/${SECRET}/a.ts`, "src/kept.ts"]), id);
    this.store.syncSearchIndex();
    this.closed(() => redactDatabase({ databasePath: this.file, apply: true, backup: this.backup }));
    const kept = this.db.prepare("SELECT 1 FROM search_paths WHERE instr(path, ?) > 0").get(SECRET);
    if (kept) throw new Error("the redaction left the secret in search_paths, so this step tests nothing");
  }
}

const OPERATIONS = {
  finalize: (world, next, files) => world.finalize(world.store, world.pick(world.projects).root, files(5, false)),
  files: (world, next, files) => world.withSession((id) => world.setFiles(id, files(6))),
  "same files": (world) =>
    world.withSession((id) => world.db.prepare("UPDATE sessions SET title = title || '.' WHERE id = ?").run(id)),
  "no files": (world) => world.withSession((id) => world.setFiles(id, [])),
  void: (world) =>
    world.withSession((id) => world.store.setSessionVoid({ sessionId: id, voided: true, reason: "Synthetic." })),
  restore: (world) =>
    world.withSession((id) => world.store.setSessionVoid({ sessionId: id, voided: false, reason: "Synthetic." })),
  "delete session": (world) => world.withSession((id) => world.deleteSession(id)),
  knowledge: (world, next, files) => world.remember(world.pick(world.projects), files(3, false)),
  "delete knowledge": (world) => {
    const row = world.db.prepare("SELECT id FROM knowledge ORDER BY rowid LIMIT 1").get();
    if (row) world.db.prepare("DELETE FROM knowledge WHERE id = ?").run(row.id);
  },
  "rename project": (world, next) => {
    const project = world.pick(world.projects);
    project.name = `${world.pick(["src", "lib", "a", "Renamed"])}`.concat(next() < 0.5 ? "" : String(world.serial));
    if (world.projects.some((other) => other !== project && other.name === project.name)) project.name += "-other";
    world.store.updateProject(project.id, { name: project.name });
    // A rename alone changes no search row: the product reads the paths again only when a document is written again or
    // the index is rebuilt, and then a leading `<new name>/` is gone.
    if (next() < 0.5) return;
    for (const { id, project_id: owner } of world.sessions())
      if (owner === project.id) world.setFiles(id, ["src/x.ts", "lib/y/z.ts"]);
  },
  "delete project": (world) => {
    if (world.projects.length < 2) return;
    const [project] = world.projects.splice(Math.floor(world.next() * world.projects.length), 1);
    must(world.store.deleteProject(project.id, project.name), "project_deleted");
    world.addProject(`project-${world.serial}`);
  },
  import: (world, next, files) => world.import(world.pick(world.projects), [files(4, false), files(4, false)]),
  // A rebuild gives other paths than the rows it empties only where a rename left them behind, so it makes one first.
  "rebuild index": (world) =>
    world.withSession((id, owner) => {
      const project = world.projects.find((known) => known.id === owner);
      project.name = `renamed-${(world.serial += 1)}`;
      world.setFiles(id, [`${project.name}/stale.ts`, "src/kept.ts"]);
      world.store.syncSearchIndex();
      world.store.updateProject(project.id, { name: project.name });
      world.closed(() => maintainDatabase({ databasePath: world.file, backup: world.backup }));
    }),
  redact: (world) => world.redact(world.pick(world.projects)),
};
/** How often each is drawn; the entries that copy or close the file least. */
const WEIGHT = {
  finalize: 10,
  files: 10,
  knowledge: 6,
  "same files": 3,
  redact: 2,
  "delete session": 2,
  "rename project": 2,
};

/** @returns the first step after which the table is wrong, or undefined; and how often each operation ran. */
export function runSequence({ seed, steps, mode, operations = Object.keys(OPERATIONS) }) {
  const next = random(seed);
  const world = new World(mode);
  const ran = {};
  const drawn = operations.flatMap((name) => Array(WEIGHT[name] ?? 1).fill(name));
  world.next = next;
  world.pick = (list) => list[Math.floor(next() * list.length)];
  world.withSession = (run) => {
    const session = world.pick(world.sessions());
    if (session) run(session.id, session.project_id);
  };
  const past = [deepPath(64), deepPath(65), longPath(4096), longPath(4097)];
  const files = (count, shapes = true) =>
    Array.from({ length: 1 + Math.floor(next() * count) }, () => {
      if (shapes && next() < 0.05) return world.pick(past);
      const path = randomPath(next, 5);
      return shapes ? path : path.replace(/^\/+|\/+$/g, "").replace(/\/{2,}/g, "/") || "a.ts";
    });
  try {
    world.addProject("first");
    world.addProject("second");
    for (let step = 0; step < steps; step += 1) {
      const name = world.pick(drawn);
      OPERATIONS[name](world, next, files);
      ran[name] = (ran[name] ?? 0) + 1;
      // Without a sync the search rows are older than the facts, and the table must still match the rows.
      for (const synced of next() < 0.5 ? [false, true] : [true]) {
        if (synced) world.store.syncSearchIndex();
        const problems = tableProblems(world.db);
        if (problems.length > 0)
          return { failure: `seed ${seed}, step ${step} (${name}): ${problems.join("; ")}`, ran };
      }
    }
    // A rename leaves the rows of unwritten documents under the old name, in search_paths itself, and a rebuild reads
    // them again. So every document is written again first, by the incremental way, and then the two must be equal.
    world.db.exec(`INSERT OR IGNORE INTO search_dirty SELECT 'session', id FROM sessions;
      INSERT OR IGNORE INTO search_dirty SELECT 'knowledge', id FROM knowledge;`);
    world.store.syncSearchIndex();
    const incremental = tableContents(world.db);
    new SearchRepository(world.db).rebuildIndex();
    const rebuilt = tableContents(world.db);
    const different = incremental.symmetricDifference(rebuilt).size;
    const problems = tableProblems(world.db);
    if (different > 0) problems.push(`${different} rows differ from a rebuild`);
    if (problems.length > 0) return { failure: `seed ${seed}, rebuilt: ${problems.join("; ")}`, ran };
    return { ran, rows: incremental.size };
  } finally {
    world.close();
  }
}
