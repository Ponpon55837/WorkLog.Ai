/* A product database with Sessions written straight into `sessions` (the product's triggers fill the queue). */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createReaders } from "./readers.mjs";
import { createSessionPaths } from "./projection.mjs";
import { open, settle } from "./world.mjs";

export const START = Date.UTC(2026, 0, 1);
export const DAY = 86_400_000;

export class CaseWorld {
  constructor({ K } = {}) {
    this.open = open();
    this.db = this.open.db;
    this.store = this.open.store;
    this.projection = createSessionPaths({ K });
    this.serial = 0;
  }
  project(id, name = id) {
    const at = new Date(0).toISOString();
    const rootPath = join(this.open.directory, name);
    mkdirSync(rootPath);
    this.db.prepare("INSERT INTO projects (id, name, root_path, status, created_at, updated_at) VALUES (?, ?, ?, 'tracked', ?, ?)").run(id, name, rootPath, at, at);
    return { id, name, rootPath };
  }
  /** `at` in milliseconds after 2026-01-01. */
  session(project, files, { at = 0, status = "passed", changes = [], id = `s${(this.serial += 1)}` } = {}) {
    const time = new Date(START + at).toISOString();
    this.db.prepare(`INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at,
      changed_files_json, changed_file_changes_json, changed_files_confirmed, verification_json) VALUES (?, ?, ?, 't', 's', 'finalized', ?, ?, ?, ?, 1, ?)`)
      .run(id, project.id, id, time, time, JSON.stringify(files), JSON.stringify(changes), JSON.stringify({ status }));
    return id;
  }
  void(id) {
    this.db.prepare("UPDATE sessions SET voided_at = '2026-02-01T00:00:00.000Z' WHERE id = ?").run(id);
  }
  settle() {
    settle(this.db, this.projection);
  }
  readers(options = {}) {
    return createReaders(this.db, { projection: this.projection, ...options });
  }
  close() {
    this.store.close();
    rmSync(this.open.directory, { recursive: true, force: true });
  }
}
