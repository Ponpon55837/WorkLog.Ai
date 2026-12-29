/*
 * One measured operation in its own process: `node child.mjs <command> --root=<built repo> ...`. Prints one JSON line.
 * Peak memory is the process's own maxRSS. With --count=1 the same operation is instrumented (statements, VM steps,
 * rows written, time per SQL text) and its wall time is not a measurement.
 */
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import { DatabaseSync, StatementSync } from "node:sqlite";

const [command, ...rest] = process.argv.slice(2);
const option = Object.fromEntries(rest.map((a) => a.slice(2).split(/=(.*)/s).slice(0, 2)));
const dist = (file) => import(pathToFileURL(join(option.root, "packages", "storage", "dist", file)).href);

const probe = option.count ? installProbe() : undefined;

function installProbe() {
  const statements = new Map(); // statement -> { sql, executions, ms }
  const databases = new Set();
  const closedChanges = [];
  const execs = new Map();
  const prepare = DatabaseSync.prototype.prepare;
  const exec = DatabaseSync.prototype.exec;
  const close = DatabaseSync.prototype.close;
  const key = (sql) => sql.replace(/\s+/g, " ").trim();
  // Read after each execution: a statement of a closed database answers no more.
  const readSteps = (statement, entry) => {
    if (typeof statement.stat === "function") entry.steps = statement.stat("vmStep");
  };
  const totalChanges = (db) => prepare.call(db, "SELECT total_changes() AS n").get().n;
  DatabaseSync.prototype.prepare = function (sql, ...args) {
    databases.add(this);
    const statement = prepare.call(this, sql, ...args);
    statements.set(statement, { sql: key(sql), executions: 0, ms: 0, steps: 0, stepsBefore: 0 });
    return statement;
  };
  DatabaseSync.prototype.exec = function (sql) {
    databases.add(this);
    const begun = performance.now();
    try {
      return exec.call(this, sql);
    } finally {
      const name = key(sql).slice(0, 200);
      const total = execs.get(name) ?? { executions: 0, ms: 0 };
      total.executions += 1;
      total.ms += performance.now() - begun;
      execs.set(name, total);
    }
  };
  DatabaseSync.prototype.close = function () {
    if (databases.delete(this) && this.isOpen) closedChanges.push(totalChanges(this) - (this.changesBefore ?? 0));
    return close.call(this);
  };
  for (const method of ["run", "get", "all"]) {
    const original = StatementSync.prototype[method];
    StatementSync.prototype[method] = function (...args) {
      const begun = performance.now();
      try {
        return original.apply(this, args);
      } finally {
        const entry = statements.get(this);
        if (entry) {
          entry.executions += 1;
          entry.ms += performance.now() - begun;
          readSteps(this, entry);
        }
      }
    };
  }
  const iterate = StatementSync.prototype.iterate;
  StatementSync.prototype.iterate = function (...args) {
    const entry = statements.get(this);
    if (entry) entry.executions += 1;
    const iterator = iterate.apply(this, args);
    const next = iterator.next.bind(iterator);
    iterator.next = () => {
      const begun = performance.now();
      let step;
      try {
        step = next();
        return step;
      } finally {
        if (entry) {
          entry.ms += performance.now() - begun;
          if (step?.done) readSteps(this, entry);
        }
      }
    };
    return iterator;
  };
  return {
    start() {
      for (const entry of statements.values()) {
        entry.executions = 0;
        entry.ms = 0;
        entry.stepsBefore = entry.steps;
      }
      execs.clear();
      closedChanges.length = 0;
      for (const db of databases) if (db.isOpen) db.changesBefore = totalChanges(db);
    },
    report() {
      const bySql = new Map();
      for (const entry of statements.values()) {
        if (!entry.executions) continue;
        const total = bySql.get(entry.sql) ?? { executions: 0, vmSteps: 0, ms: 0 };
        total.executions += entry.executions;
        total.ms += entry.ms;
        total.vmSteps += entry.steps - entry.stepsBefore;
        bySql.set(entry.sql, total);
      }
      const rows = [...bySql].map(([sql, t]) => ({ sql, ...t }));
      const open = [...databases].filter((db) => db.isOpen);
      return {
        statements: rows.reduce((n, r) => n + r.executions, 0),
        vmSteps: rows.reduce((n, r) => n + r.vmSteps, 0),
        changes:
          closedChanges.reduce((n, c) => n + c, 0) +
          open.reduce((n, db) => n + totalChanges(db) - (db.changesBefore ?? 0), 0),
        execCalls: [...execs.values()].reduce((n, e) => n + e.executions, 0),
        sql: rows,
        exec: [...execs].map(([sql, e]) => ({ sql, ...e })),
      };
    },
  };
}

const fileBytes = (path) => {
  try {
    return statSync(path).size;
  } catch {
    return 0;
  }
};

async function measured(operation) {
  probe?.start();
  const rssBeforeKiB = process.resourceUsage().maxRSS;
  const begun = performance.now();
  const detail = await operation();
  const ms = performance.now() - begun;
  const peakKiB = process.resourceUsage().maxRSS;
  const counts = probe?.report();
  if (counts && option.sql) writeFileSync(option.sql, JSON.stringify(counts));
  if (counts) {
    delete counts.sql;
    delete counts.exec;
  }
  return { ms, rssBeforeKiB, peakKiB, ...detail, ...(counts ? { counts } : {}) };
}

async function openStore(path, options) {
  const { WorkIntelligenceStore } = await dist("index.js");
  return new WorkIntelligenceStore(path, { backup: { directory: `${path}.backups` }, ...options });
}

async function settle(store) {
  const { projectionSettler } = await import(
    pathToFileURL(join(option.repo, "packages/storage/bench/lib/settle-projections.mjs")).href
  );
  (await projectionSettler(option.root))(store);
}

const commands = {
  /** The 1.7 file, written by the 1.7 build with this repo's scale generator. */
  async fixture() {
    const { generateScaleDatabase, listTheirOwnRows } = await import(
      pathToFileURL(join(option.repo, "packages/storage/bench/lib/synthetic-scale.mjs")).href
    );
    const generated = await generateScaleDatabase({
      tier: option.tier,
      directory: option.directory,
      repositoryRoot: option.root,
      log: (m) => process.stderr.write(`${m}\n`),
    });
    await listTheirOwnRows({ ...generated, repositoryRoot: option.root });
    generated.store.close();
    const db = new DatabaseSync(generated.databasePath);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    db.close();
    writeFileSync(join(option.directory, `refs-${option.tier}.json`), JSON.stringify(generated.refs));
    return { path: generated.databasePath, bytes: fileBytes(generated.databasePath) };
  },

  /** Opens an old file (the real upgrade), then builds what the App's sweep builds in the background. */
  async upgrade() {
    let openMs;
    let openPeakKiB;
    let store;
    const result = await measured(async () => {
      const begun = performance.now();
      store = await openStore(option.db);
      openMs = performance.now() - begun;
      openPeakKiB = process.resourceUsage().maxRSS;
      await settle(store);
      return {};
    });
    const walBytes = fileBytes(`${option.db}-wal`);
    store.close();
    return { ...result, openMs, openPeakKiB, walAtEndBytes: walBytes, dbBytes: fileBytes(option.db) };
  },

  /** Upgrades the 1.7 file in place into this build's settled database, checkpointed into one file. */
  async prepare() {
    const store = await openStore(option.db);
    await settle(store);
    store.databaseHandle.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    store.close();
    return { bytes: fileBytes(option.db) };
  },

  async create() {
    const store = await openStore(option.db);
    store.databaseHandle.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    store.close();
    return {};
  },

  /** Projects taken in order while the file stays at most --rows rows (the product's cap is 200,000). */
  async export() {
    const store = await openStore(option.db);
    const limit = Number(option.rows);
    const rowsOf = (ids) => {
      const target = `${option.out}.probe`;
      try {
        store.writeProjectDataExport({ projectIds: ids }, target);
      } catch (error) {
        if (error.code !== "export_too_large") throw error;
        return Infinity;
      }
      const tables = JSON.parse(readFileSync(target, "utf8")).tables;
      rmSync(target);
      return Object.values(tables).reduce((n, rows) => n + rows.length, 0);
    };
    const projects = store.databaseHandle
      .prepare(
        "SELECT id FROM projects WHERE name LIKE 'Synthetic project %' ORDER BY CAST(substr(name, 19) AS INTEGER)",
      )
      .all();
    const chosen = [];
    let total = 0;
    for (const { id } of projects) {
      const rows = rowsOf([id]);
      if (total + rows > limit) continue;
      total += rows;
      chosen.push(id);
    }
    store.writeProjectDataExport({ projectIds: chosen }, option.out);
    store.close();
    return { rows: total, projects: chosen.length, projectIds: chosen, bytes: fileBytes(option.out) };
  },

  /** The other computer's later work: every (or every second) Session and Knowledge of the projects is edited. */
  async edit() {
    const store = await openStore(option.db);
    const db = store.databaseHandle;
    const ids = readFileSync(option.projects, "utf8");
    const every = Number(option.every);
    const later = "2027-01-01T00:00:00.000Z";
    const where = `project_id IN (SELECT value FROM json_each(?)) AND rowid % ${every} = 0`;
    // Another computer writes under its own author code (#659). Without this the edited copy's counts are the very ones
    // this database would give next, and the import's version write changes nothing.
    if (
      db
        .prepare("PRAGMA table_info(change_revisions)")
        .all()
        .some(({ name }) => name === "author")
    )
      db.prepare("UPDATE change_revisions SET author = ? WHERE singleton = 1").run("b3RoZXItcGM");
    db.exec("BEGIN IMMEDIATE");
    const sessions = db
      .prepare(
        `UPDATE sessions SET summary = summary || ' (edited)', updated_at = ?, content_updated_at = ? WHERE ${where}`,
      )
      .run(later, later, ids).changes;
    const knowledge = db
      .prepare(`UPDATE knowledge SET body = body || ' (edited)', updated_at = ? WHERE ${where}`)
      .run(later, ids).changes;
    db.exec("COMMIT");
    await settle(store);
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    store.close();
    return { sessions, knowledge };
  },

  async import() {
    const store = await openStore(option.db);
    const { readProjectDataImportFile } = await dist("index.js");
    const strategy = option.strategy;
    const spillPath = `${option.db}.spill`;
    const result = await measured(async () => {
      let parsedAt;
      const begun = performance.now();
      let input;
      if (option.path === "stream") {
        input = readProjectDataImportFile(option.bundle, { envelope: "bundle", spillPath }).withOptions({ strategy });
      } else {
        input = { bundle: JSON.parse(readFileSync(option.bundle, "utf8")), strategy };
      }
      parsedAt = performance.now();
      const imported = store.importProjectData(input);
      input.dispose?.();
      const sum = (counts) => Object.values(counts ?? {}).reduce((n, v) => n + (typeof v === "number" ? v : 0), 0);
      return {
        readMs: parsedAt - begun,
        writeMs: performance.now() - parsedAt,
        additions: sum(imported.additions),
        updates: sum(imported.updates),
        skipped: sum(imported.skipped),
        conflicts: sum(imported.conflicts),
        keptLocal: sum(imported.keptLocal),
      };
    });
    const walBytes = fileBytes(`${option.db}-wal`);
    store.close();
    return { ...result, walBytes };
  },

  /** --n everyday writes of one kind on an M database, through the store's public methods. */
  async writes() {
    const store = await openStore(option.db);
    const db = store.databaseHandle;
    const n = Number(option.n);
    const projects = db
      .prepare("SELECT id, root_path AS root FROM projects WHERE name LIKE 'Synthetic project %' ORDER BY name")
      .all();
    for (const { root } of projects) mkdirSync(root, { recursive: true });
    const rootOf = new Map(projects.map((p) => [p.id, p.root]));
    const pick = (sql) => db.prepare(sql).all(n);
    const kinds = {
      finalize: () => (i) => {
        const result = store.finalizeSession({
          projectRoot: projects[i % projects.length].root,
          idempotencyKey: `measure-${i}`,
          title: `Measured session ${i}`,
          summary: "Synthetic measured task.",
          workSummary: {
            outcomes: ["Synthetic outcome"],
            scope: ["src"],
            decisions: [],
            verification: ["pnpm test passed"],
            nextSteps: [`Synthetic measured step ${i}`],
          },
          changedFiles: [`src/area-${i % 20}/mod-${i % 20}/file-${i % 50}.ts`],
          verification: { status: "passed", summary: "synthetic" },
          events: [{ type: "closing", summary: "Synthetic event" }],
        });
        if (result.outcome !== "finalized") throw new Error(`finalize: ${result.outcome}`);
      },
      item: () => {
        const items = pick(
          "SELECT id FROM outstanding_items WHERE status = 'pending' AND id LIKE 'oi-%' ORDER BY id LIMIT ?",
        );
        return (i) => {
          const result = store.updateOutstandingItemStatus(items[i].id, "completed", "web");
          if (result.outcome !== "outstanding_item_updated") throw new Error(`item: ${result.outcome}`);
        };
      },
      knowledge: () => {
        const rows = pick("SELECT id, project_id AS project FROM knowledge WHERE id LIKE 'k-%' ORDER BY id LIMIT ?");
        return (i) => {
          const result = store.updateKnowledge(
            { projectRoot: rootOf.get(rows[i].project), knowledgeId: rows[i].id, body: `Synthetic edited body ${i}.` },
            "user",
          );
          if (result.outcome !== "knowledge_updated") throw new Error(`knowledge: ${result.outcome}`);
        };
      },
    };
    const write = kinds[option.kind]();
    const result = await measured(async () => {
      for (let i = 0; i < n; i += 1) write(i);
      return { n };
    });
    const walBytes = fileBytes(`${option.db}-wal`);
    store.close();
    return { ...result, walBytes };
  },
};

process.stdout.write(`RESULT ${JSON.stringify(await commands[command]())}\n`);
