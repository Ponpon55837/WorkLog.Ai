// A product store whose writes are the product's own, `raw` rows (what an old import holds) written by SQL, and a reader
// over it. `bits` = 3 forces hash collisions, which the text check must survive.
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { dist } from "./prototype.mjs";

const { WorkIntelligenceStore } = await dist("index.js");
const { isProjectionCurrent, runProjectionSlice } = await dist("projector/projector.js");
const { sessionPathsProjection } = await dist("projector/session-paths.js");

const base = existsSync("/dev/shm") ? "/dev/shm" : tmpdir();
const scratch = mkdtempSync(join(base, "w2-path-case-"));
process.on("exit", () => rmSync(scratch, { recursive: true, force: true }));
const template = join(scratch, "empty.sqlite");
{
  const store = new WorkIntelligenceStore(template);
  store.databaseHandle.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  store.close();
}
let serial = 0;

const hash = (bits) => (project, text) => {
  const value = createHash("sha256").update(`${project}\0${text}`, "utf8").digest().readUIntBE(0, 6);
  return value % 2 ** bits;
};

export function openWorld(bits = 48) {
  const directory = join(scratch, `w${(serial += 1)}`);
  mkdirSync(directory);
  copyFileSync(template, join(directory, "w.sqlite"));
  const store = new WorkIntelligenceStore(join(directory, "w.sqlite"), {
    backup: { directory: join(directory, "backups"), keep: 1 },
  });
  const db = store.databaseHandle;
  db.exec("PRAGMA synchronous = OFF");
  const paths = { projection: sessionPathsProjection(hash(bits)), hash: hash(bits) };
  let sessions = 0;
  const must = (result, outcome) => {
    if (result.outcome !== outcome) throw new Error(`Expected ${outcome}: ${JSON.stringify(result).slice(0, 300)}`);
    return result;
  };
  return {
    store,
    db,
    addProject(name) {
      const root = join(directory, name);
      mkdirSync(root);
      const { id } = store.addProject(name, root);
      store.updateProject(id, { status: "tracked" });
      return { id, root };
    },
    finalize(project, { files = [], changes = [], status = "passed", pending = 0, day = 1, raw = false, key = "s" }) {
      sessions += 1;
      const { session } = must(
        store.finalizeSession({
          projectRoot: project.root,
          idempotencyKey: `${key}${sessions}`,
          title: `S${sessions}`,
          summary: "Synthetic.",
          completedAt: new Date(Date.UTC(2026, 0, day, 12)).toISOString(),
          workSummary: {
            outcomes: [],
            scope: [],
            decisions: [],
            verification: [],
            nextSteps: Array.from({ length: pending }, (_, index) => `Open ${index} of ${sessions}`),
          },
          changedFiles: raw ? [] : files,
          changedFileChanges: raw ? [] : changes,
          verification: { status },
        }),
        "finalized",
      );
      if (raw) this.raw(session.id, files, changes);
      return session.id;
    },
    raw(id, files, changes = []) {
      db.prepare("UPDATE sessions SET changed_files_json = ?, changed_file_changes_json = ? WHERE id = ?").run(
        JSON.stringify(files),
        JSON.stringify(changes),
        id,
      );
    },
    /** Sessions another computer recorded at the same root, brought in by the product's export and import. */
    importInto(project, name, sessions) {
      const other = openWorld();
      const theirs = { id: other.store.addProject(name, project.root).id, root: project.root };
      other.store.updateProject(theirs.id, { status: "tracked" });
      for (const session of sessions) other.finalize(theirs, { ...session, key: "imported" });
      const bundle = other.store.exportProjectData({ type: "project", projectId: theirs.id });
      store.importProjectData({ bundle: JSON.parse(JSON.stringify(bundle)), remap: [] });
      other.close();
    },
    void(id, voided) {
      must(store.setSessionVoid({ sessionId: id, voided, reason: "Synthetic." }), "session_void_updated");
    },
    retime(id, day) {
      must(
        store.updateSessionMetadata({ sessionId: id, completedAt: new Date(Date.UTC(2026, 0, day, 12)).toISOString() }),
        "updated",
      );
    },
    settle() {
      for (let i = 0; i < 1_000 && !isProjectionCurrent(db, paths.projection); i += 1)
        for (const work of ["changes", "walk"]) runProjectionSlice(db, paths.projection, work, { maxEntities: 500 });
      if (!isProjectionCurrent(db, paths.projection)) throw new Error("The path tables never became current.");
    },
    reader: (Reader) =>
      new Reader(db, { checkProjectRoot: (root) => store.checkProjectRoot(root), readOnly: true, paths }),
    close() {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
