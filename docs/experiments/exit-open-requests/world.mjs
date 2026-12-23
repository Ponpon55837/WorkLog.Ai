// The product behind the interface the cases and the sequences run: two real stores, the two import entries, a clock and
// random ids the script sets. Reads the built product (`pnpm build` first); WI_PRODUCT_ROOT names another checkout.
/* global structuredClone */
import { Buffer } from "node:buffer";
import crypto from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomOf } from "./sequences.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const PRODUCT_ROOT = resolve(process.env.WI_PRODUCT_ROOT ?? join(HERE, "../../.."));
const storage = await import(pathToFileURL(join(PRODUCT_ROOT, "packages/storage/dist/index.js")).href);
export const migrations = await import(
  pathToFileURL(join(PRODUCT_ROOT, "packages/storage/dist/schema-migrations.js")).href
);
export const TABLE = "metadata_backfill_requests";
export const CANDIDATES = "knowledge_candidate_requests";

const scratch = mkdtempSync(join(tmpdir(), "wi-exit-open-requests-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
let folders = 0;
export const folder = (name) => {
  const path = join(scratch, `${(folders += 1)}`, name);
  mkdirSync(path, { recursive: true });
  return path;
};

// The order of a file's rows follows the ids, so a run repeats exactly only when the ids do.
let random = randomOf(1);
const hex = (digits) => Array.from({ length: digits }, () => Math.floor(random() * 16).toString(16)).join("");
crypto.randomUUID = () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
syncBuiltinESMExports();
export const seedIds = (seed) => {
  random = randomOf(seed);
};

mock.timers.enable({ apis: ["Date"], now: Date.UTC(2030, 0, 1, 8) });
export const setClock = (ms) => mock.timers.setTime(ms);

/** Contract column -> stored column; every read names its columns. */
const COLUMNS = {
  id: "id",
  key: "idempotency_key",
  projectId: "project_id",
  status: "status",
  requestedAt: "requested_at",
  startedAt: "started_at",
  completedAt: "completed_at",
  reason: "failure_reason",
};
/** A candidate request has no key and always a project. */
const columnsOf = (table) => Object.entries(COLUMNS).filter(([name]) => table === TABLE || name !== "key");

export const rowsIn = (db, table = TABLE) =>
  db
    .prepare(
      `SELECT ${columnsOf(table)
        .map(([name, column]) => `${column} AS ${name}`)
        .join(", ")} FROM ${table} ORDER BY id`,
    )
    .all()
    .map((row) => ({ ...row }));

export function insertRow(db, row, sources = "[]", table = TABLE) {
  const stored = columnsOf(table).map(([name, column]) => [column, row[name] ?? null]);
  stored.push(["source_session_ids_json", sources]);
  if (table === TABLE) stored.push(["scope_type", row.scopeType ?? (row.projectId === null ? "all" : "project")]);
  db.prepare(
    `INSERT INTO ${table} (${stored.map(([column]) => column).join(", ")}) VALUES (${stored.map(() => "?").join(", ")})`,
  ).run(...stored.map(([, value]) => value));
}

/** Makes a database one of an older version for `table`: without the partial unique index batch b3 adds. */
export function withoutOpenIndex(db, table = TABLE) {
  const names = db.prepare(`SELECT name FROM pragma_index_list('${table}') WHERE "unique" = 1 AND partial = 1`).all();
  for (const { name } of names) db.exec(`DROP INDEX ${name}`);
  return names.length > 0;
}

export class ProductMachine {
  projects = {};
  #keys = 0;

  #copy;

  /** `copy`: the folder of a database made for this machine alone, deleted when it closes. */
  constructor(path = ":memory:", copy = undefined) {
    this.#copy = copy;
    this.store = new storage.WorkIntelligenceStore(path);
    this.db = this.store.db;
  }

  addProject(name) {
    const root = folder(name);
    const { id } = this.store.addProject(name, root);
    this.store.updateProject(id, { status: "tracked" });
    this.projects[name] = { id, root };
  }

  /** A Session with both metadata gaps, so a request of its project has something to fill. */
  session(name) {
    const { root } = this.projects[name];
    const result = this.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `session-${(this.#keys += 1)}-${hex(6)}`,
      title: "Fictional Session",
      summary: "Fictional summary.",
      changedFiles: [],
      verification: { status: "not_run" },
    });
    if (result.outcome !== "finalized") throw new Error(`finalize answered ${result.outcome}`);
    return result.session.id;
  }

  rows() {
    return rowsIn(this.db);
  }

  create(name, idempotencyKey) {
    const scope = name === null ? {} : { projectId: this.projects[name].id };
    const result = this.store.createMetadataBackfillRequest({ ...scope, ...(idempotencyKey && { idempotencyKey }) });
    return result.request?.id;
  }

  read(requestId) {
    return this.store.getMetadataBackfillContext({ requestId });
  }

  cancel(requestId) {
    return this.store.cancelMetadataBackfillRequest(requestId);
  }

  apply(requestId, sessionIds) {
    const updates = sessionIds.map((sessionId) => ({
      sessionId,
      changedFiles: ["src/fictional.ts"],
      verification: { status: "passed", summary: "Fictional." },
    }));
    return this.store.applyMetadataBackfill({ requestId, updates });
  }

  /** Fills every gap of the request, as its Agent would. */
  complete(requestId) {
    const context = this.read(requestId);
    if (context.outcome !== "metadata_backfill_context" || context.request.status !== "processing") return;
    this.apply(
      requestId,
      context.items.map((item) => item.sessionId),
    );
  }

  /** What the next call after a silent half hour does first. */
  timeOut() {
    this.store.listMetadataBackfillRequests({ limit: 1 });
  }

  file() {
    return structuredClone(this.store.exportProjectData({ type: "all" }));
  }

  /** Runs `use` with the request of one entry: the bundle in memory, or the rows the streaming reader spilled. */
  through(entry, bundle, options, use) {
    if (entry === "bundle") return use({ bundle: structuredClone(bundle), ...options });
    const spillPath = join(folder("spill"), "import.spill");
    const bytes = Buffer.from(JSON.stringify({ bundle, ...options }));
    const input = storage.readProjectDataImportBytes(bytes, { envelope: "request", spillPath });
    try {
      return use(input);
    } finally {
      input.dispose();
    }
  }

  preview(bundle, { strategy, entry }) {
    return this.through(entry, bundle, { strategy }, (input) => this.store.previewProjectDataImport(input));
  }

  import(bundle, { strategy, entry, expectedPlanDigest }) {
    const options = { strategy, ...(expectedPlanDigest && { expectedPlanDigest }) };
    return this.through(entry, bundle, options, (input) => this.store.importProjectData(input));
  }

  close() {
    this.store.close();
    if (this.#copy) rmSync(this.#copy, { recursive: true, force: true });
  }
}

/** Marks `step` as not applied, without the unique indexes it creates, so that it runs again. */
export function unapply(db, step) {
  for (const [, name] of migrations.schemaMigrationSql(step, db).matchAll(/CREATE UNIQUE INDEX (\w+)/g))
    db.exec(`DROP INDEX IF EXISTS ${name}`);
  db.prepare("DELETE FROM schema_migrations WHERE version = ?").run(step);
}

/**
 * Closes `machine` as a database from before the migration that consolidates `table` (after 65, which last touched
 * these tables), with the rows `seed` writes, so opening its path again runs it. False when the product has no such migration or index yet.
 */
export function beforeUpgrade(machine, table, seed) {
  const step = migrations.SCHEMA_MIGRATION_VERSIONS.findLast(
    (version) => version > 65 && migrations.schemaMigrationSql(version, machine.db)?.includes(table),
  );
  const indexed = withoutOpenIndex(machine.db, table);
  const found = step !== undefined && indexed;
  if (found) {
    unapply(machine.db, step);
    seed(machine.db);
  }
  machine.close();
  return found;
}

const built = new Map();

/**
 * Two machines that track the same two projects: `b` got them from a file of `a`. A new database runs every migration,
 * so the pair is made once, on disk, and each caller opens its own copy.
 */
export function twoMachines() {
  if (!built.has("pair")) built.set("pair", buildPair());
  const { files, projects } = built.get("pair");
  const open = (name) => {
    const copy = folder("copy");
    const path = join(copy, "work.db");
    copyFileSync(files[name], path);
    const machine = new ProductMachine(path, copy);
    machine.projects = structuredClone(projects[name]);
    return machine;
  };
  return { a: open("a"), b: open("b") };
}

function buildPair() {
  const names = ["p1", "p2"];
  const files = { a: join(folder("template"), "a.db"), b: join(folder("template"), "b.db") };
  const a = new ProductMachine(files.a);
  for (const name of names) {
    a.addProject(name);
    a.session(name);
  }
  const b = new ProductMachine(files.b);
  b.import(a.file(), { strategy: "merge", entry: "bundle" });
  for (const name of names) {
    const { id } = a.projects[name];
    const root = folder(name);
    b.db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(root, id);
    b.store.updateProject(id, { status: "tracked" });
    b.projects[name] = { id, root };
  }
  const projects = { a: a.projects, b: b.projects };
  for (const machine of [a, b]) {
    machine.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    machine.close();
  }
  return { files, projects };
}

/**
 * What an older version's import left: the request `id` of `from` open on both machines. Written to the table, as no
 * entry of a version that carries no open request can bring it.
 */
export function share(from, to, id) {
  const row = from.rows().find((entry) => entry.id === id);
  const { sources } = from.db.prepare(`SELECT source_session_ids_json AS sources FROM ${TABLE} WHERE id = ?`).get(id);
  insertRow(to.db, row, sources);
}
