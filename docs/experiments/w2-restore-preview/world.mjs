// Synthetic worlds: a live database with its backups, the writes a person or an Agent makes, and one attempt to restore
// with a preview, a confirmation and other writers let in between.
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { backupDatabase, PROJECT_DATA_TABLES, restoreDatabase, stagingDirectoryOwner, storage } from "./product.mjs";
import { checks, preview, PreviewChanged, RULES } from "./model.mjs";
import { contentOf } from "./truth.mjs";

const scratch = mkdtempSync(join(tmpdir(), "wi-restore-preview-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));

const NAME = "work-intelligence.sqlite";
const at = (minute) => new Date(Date.UTC(2026, 0, 1) + minute * 60_000).toISOString();
export const content = (path) => contentOf(path, PROJECT_DATA_TABLES);

let worlds = 0;
export const folder = () => {
  worlds += 1;
  const root = join(scratch, `w${worlds}`);
  mkdirSync(root);
  return root;
};

/** Any SQL on a file past the product, triggers included. */
export function raw(path, run) {
  const db = new DatabaseSync(path);
  try {
    return run(db);
  } finally {
    db.close();
  }
}

export class World {
  constructor(root = folder()) {
    this.root = root;
    this.path = join(root, NAME);
    this.backups = join(root, "backups");
    this.projectRoot = join(root, "project");
    this.keys = 0;
    this.minute = 1000;
    mkdirSync(this.projectRoot, { recursive: true });
  }

  /** The service: a store that stays open, as the App's child keeps one. */
  start() {
    this.store ??= new storage.WorkIntelligenceStore(this.path, { backup: { directory: this.backups } });
    return this.store;
  }

  stop() {
    this.store?.close();
    this.store = undefined;
  }

  seed() {
    const store = this.start();
    store.updateProject(store.addProject("Apiary", this.projectRoot).id, { status: "tracked" });
    return this;
  }

  /** A write by whoever is there: the running service, or one that opens the database for this write only. */
  write(run) {
    const running = this.store !== undefined;
    try {
      return run(this.start());
    } finally {
      if (!running) this.stop();
    }
  }

  add(status = "passed", completed = (this.minute += 1)) {
    this.keys += 1;
    const result = this.write((store) =>
      store.finalizeSession({
        projectRoot: this.projectRoot,
        idempotencyKey: `session-key-${this.keys}`,
        title: `Synthetic ${this.keys}`,
        summary: `Synthetic work ${this.keys}`,
        completedAt: at(completed),
        ...(status ? { verification: { status, summary: "synthetic" } } : {}),
      }),
    );
    if (result.outcome !== "finalized") throw new Error(`not finalized: ${result.outcome}`);
    return result.session.id;
  }

  verify(id, status, summary = "corrected") {
    return this.write((store) => store.updateSessionVerification(id, { status, summary }, "web"));
  }
  voided(id, voided) {
    return this.write((store) => store.setSessionVoid({ sessionId: id, voided, ...(voided ? { reason: "wrong" } : {}) }));
  }
  /** Permanent deletion takes a voided Session only. */
  remove(id) {
    this.voided(id, true);
    return this.write((store) => store.deleteSession(id));
  }
  retitle(id, title) {
    return this.write((store) => store.updateSessionTitle({ sessionId: id, title }));
  }
  /** An Agent's read: audit only, no project data. */
  audit() {
    return this.write((store) => store.recordAgentRead({ tool: "work_recall", result: { outcome: "recall" } }));
  }
  ids() {
    return raw(this.path, (db) =>
      db
        .prepare("SELECT id FROM sessions ORDER BY rowid")
        .all()
        .map((row) => row.id),
    );
  }
  /** A backup by the product, copied to a name of its own so that no pruning removes it. */
  backup(name) {
    return this.write((store) => {
      const { created } = backupDatabase(store.db, this.path, { directory: this.backups });
      const kept = join(this.root, `${name}.bak`);
      cpSync(join(this.backups, created.fileName), kept);
      return kept;
    });
  }
}

/**
 * One restore as the App runs it: preview while the service serves, the dialog, the service stops, the restore.
 * `between` names what others do: "previewing", "confirming", and the points inside the restore, each
 * before the checks at it or, with ", checked", after them.
 */
export function attempt(world, source, { rules = RULES, between = {}, bound = true } = {}) {
  const letIn = (point) => between[point]?.();
  const shown = preview(source, world.path, rules, () => letIn("previewing"));
  const { expected, ...seen } = shown;
  letIn("confirming");
  world.stop();
  const check = bound ? checks(expected, source, rules) : () => undefined;
  let error;
  let result;
  try {
    result = restoreDatabase({
      source,
      databasePath: world.path,
      upgradeAllowedAt: world.path,
      initializeStaging: (database) => storage.initializeWorkIntelligenceDatabase(database, ":memory:"),
      backup: { directory: join(world.root, "safety") },
      at: (point, name) => {
        letIn(point);
        check(point, name);
        letIn(`${point}, checked`);
      },
    });
  } catch (thrown) {
    error = thrown;
  }
  return { seen, expected, result, error, refused: error instanceof PreviewChanged };
}

/** What a refusal must leave as it was under the lock: the names beside the database (its content is `content`). */
export function filesOf(world) {
  const names = readdirSync(world.root).filter((name) => !/-(wal|shm)$|\.name-lock$/.test(name));
  return {
    beside: names.filter((name) => stagingDirectoryOwner(name) === undefined).sort(),
    safety: existsSync(join(world.root, "safety")) ? readdirSync(join(world.root, "safety")).sort() : [],
    staging: names.filter((name) => stagingDirectoryOwner(name) !== undefined),
  };
}

/** What a refusal moved, wrote or left behind; empty when it did nothing. */
export function traces(world, before) {
  const after = filesOf(world);
  return ["beside", "safety"]
    .filter((part) => JSON.stringify(after[part]) !== JSON.stringify(before[part]))
    .concat(after.staging);
}
