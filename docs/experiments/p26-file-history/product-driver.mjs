// Driver over the file history read as built (`pnpm build` first): writes go through the store's public methods, except
// `raw` rows, whose JSON is written as given. What the read cannot do is answered "unsupported", never skipped.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { projectionSettler } from "../../../packages/storage/bench/lib/settle-projections.mjs";

/** Brings the derived rows up to the stored facts, as the App does between calls. */
const settle = await projectionSettler(fileURLToPath(new URL("../../..", import.meta.url)));

function must(result, outcome) {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, received ${JSON.stringify(result)}`);
  return result;
}

export class ProductDriver {
  name = "product as built";
  #directory = mkdtempSync(join(tmpdir(), "p26-file-history-"));
  #store;
  #projects = new Map();
  /** Per project, a second computer at the same root: what an import brings in. */
  #others = new Map();

  constructor() {
    this.#store = new WorkIntelligenceStore(join(this.#directory, "facts.db"), {
      backup: { directory: join(this.#directory, "backups") },
    });
  }

  apply(step) {
    const id = step.id === undefined ? undefined : this.#idOf(step.id);
    switch (step.op) {
      case "project": {
        const known = this.#projects.get(step.project);
        const root = known?.root ?? join(this.#directory, `root-${step.project}`);
        if (!known) {
          mkdirSync(root, { recursive: true });
          this.#projects.set(step.project, { id: this.#store.addProject(step.project, root).id, root });
        }
        this.#store.updateProject(this.#projects.get(step.project).id, { status: step.status ?? "tracked" });
        break;
      }
      case "finalize":
        if (!id && this.#projects.has(step.project)) this.#finalize(this.#store, step.project, step);
        break;
      case "import": {
        if (!this.#projects.has(step.project)) break;
        const other = this.#other(step.project);
        for (const row of step.sessions) this.#finalize(other.store, step.project, row);
        const bundle = other.store.exportProjectData({ projectIds: [other.id] });
        this.#store.importProjectData({ bundle: JSON.parse(JSON.stringify(bundle)), remap: [] });
        break;
      }
      case "files":
        if (!id) break;
        if (step.raw) this.#writeRaw(id, step);
        else
          must(
            this.#store.updateSessionMetadata({
              sessionId: id,
              changedFiles: step.files,
              changedFilesMode: "replace",
              changedFileChanges: step.changes ?? [],
            }),
            "updated",
          );
        break;
      case "rename":
        if (!id) break;
        must(
          this.#store.updateSessionMetadata({
            sessionId: id,
            changedFiles: [step.to, step.from],
            changedFilesMode: "merge",
            changedFileChanges: [{ path: step.to, previousPath: step.from, status: "renamed" }],
          }),
          "updated",
        );
        break;
      case "void":
      case "restore":
        if (id) this.#void(id, step.op === "void");
        break;
      case "retime":
        if (id) must(this.#store.updateSessionMetadata({ sessionId: id, completedAt: step.at }), "updated");
        break;
      case "delete":
        if (!id) break;
        this.#void(id, true);
        must(this.#store.deleteSession(id), "session_deleted");
        break;
      default:
        throw new Error(`Unknown step ${step.op}.`);
    }
  }

  facts() {
    const db = this.#store.db;
    return {
      projects: db.prepare("SELECT name, status FROM projects ORDER BY name").all(),
      outstanding: db
        .prepare(
          `SELECT s.idempotency_key AS session, o.status FROM outstanding_items o
           JOIN sessions s ON s.id = o.source_session_id`,
        )
        .all(),
      sessions: db
        .prepare(
          `SELECT s.idempotency_key AS id, p.name AS project, s.completed_at, s.walk_seq, s.voided_at,
             s.verification_json, s.changed_files_json, s.changed_file_changes_json
           FROM sessions s JOIN projects p ON p.id = s.project_id`,
        )
        .all()
        .map((row) => ({
          id: row.id,
          project: row.project,
          completedAt: row.completed_at,
          walkSeq: row.walk_seq,
          voided: row.voided_at !== null,
          status: JSON.parse(row.verification_json ?? "{}").status ?? "not_supplied",
          filesJson: row.changed_files_json,
          changesJson: row.changed_file_changes_json,
        })),
    };
  }

  read({ project, paths, mode, cursor, pageSize }) {
    if (mode === "exact") return { outcome: "unsupported", capability: "exact mode" };
    settle(this.#store);
    const result = this.#store.getFileHistory({
      projectRoot: this.#projects.get(project).root,
      paths,
      limit: pageSize,
      ...(cursor === undefined ? {} : { cursor }),
    });
    const unsupported = ["renameHints", "spellings", "oversize"];
    if (result.outcome === "file_history_page")
      return { outcome: "ok", unsupported, files: [this.#page(result.path, result.items, result.completeness)] };
    if (result.outcome !== "file_history") return { outcome: result.outcome };
    return {
      outcome: "ok",
      unsupported,
      files: result.files.map((file) => ({
        ...this.#page(file.path, file.recent.items, file.recent.completeness),
        totals: {
          sessions: file.totals.sessions,
          verification: file.totals.verification,
          pending: file.totals.pendingItems,
        },
        attention: { ids: file.attention.map((item) => this.#keyOf(item.id)), omitted: file.omitted.attention },
      })),
    };
  }

  close() {
    for (const { store } of this.#others.values()) store.close();
    this.#store.close();
    rmSync(this.#directory, { recursive: true, force: true });
  }

  #page(path, items, completeness) {
    return {
      path,
      items: items.map((item) => ({
        id: this.#keyOf(item.id),
        completedAt: item.completedAt,
        status: item.verificationStatus,
        pending: (item.pendingItems?.length ?? 0) + (item.pendingItemsOmitted ?? 0),
      })),
      nextCursor: completeness.nextCursor,
    };
  }

  #idOf(key) {
    return this.#store.db.prepare("SELECT id FROM sessions WHERE idempotency_key = ?").get(key)?.id;
  }

  #keyOf(id) {
    return this.#store.db.prepare("SELECT idempotency_key AS key FROM sessions WHERE id = ?").get(id).key;
  }

  #void(id, voided) {
    must(this.#store.setSessionVoid({ sessionId: id, voided, reason: "Synthetic." }), "session_void_updated");
  }

  #other(project) {
    let other = this.#others.get(project);
    if (!other) {
      const store = new WorkIntelligenceStore(":memory:");
      const { id } = store.addProject(project, this.#projects.get(project).root);
      store.updateProject(id, { status: "tracked" });
      other = { store, id };
      this.#others.set(project, other);
    }
    return other;
  }

  #finalize(store, project, step) {
    const result = store.finalizeSession({
      projectRoot: this.#projects.get(project).root,
      idempotencyKey: step.id,
      title: `Session ${step.id}`,
      summary: "Synthetic.",
      completedAt: step.at,
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: Array.from({ length: step.pending ?? 0 }, (_, index) => `Open item ${index} of ${step.id}`),
      },
      changedFiles: step.raw ? [] : (step.files ?? []),
      changedFileChanges: step.raw ? [] : (step.changes ?? []),
      verification: { status: step.status ?? "passed" },
    });
    must(result, "finalized");
    if (step.raw) this.#writeRaw(result.session.id, step);
  }

  /** The row as given; the change it leaves marks its derived rows. */
  #writeRaw(id, { files, changes = [] }) {
    const db = this.#store.db;
    db.prepare("UPDATE sessions SET changed_files_json = ?, changed_file_changes_json = ? WHERE id = ?").run(
      JSON.stringify(files),
      JSON.stringify(changes),
      id,
    );
  }
}
