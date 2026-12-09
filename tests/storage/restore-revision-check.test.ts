import { execFileSync } from "node:child_process";
import { readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox } from "../helpers/old-writer-barrier.js";

// #659 M-r2: the database a restore replaces is kept whole in its safety backup. A program that writes and closes while
// the restore builds its copy (a hook, a command, another process) holds no lock for the second in-use look to see, so
// the restore reads `(database_id, data_revision, audit_revision)` again there and refuses with
// `RESTORE_DATABASE_IN_USE` when they differ from the reading before the safety backup. The write stays in the database.
const sandboxes: BarrierSandbox[] = [];

interface World {
  readonly root: string;
  readonly databasePath: string;
  readonly backupDirectory: string;
  readonly source: string;
}

function world(): World {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  const { root, databasePath } = sandbox;
  const sourceStore = new WorkIntelligenceStore(join(root, "source.sqlite"));
  try {
    sourceStore.addProject("Apiary", join(root, "apiary"));
    sourceStore.exportTo(join(root, "a.sqlite"));
  } finally {
    sourceStore.close();
  }
  const live = new WorkIntelligenceStore(databasePath);
  try {
    live.addProject("Live", join(root, "live"));
  } finally {
    live.close();
  }
  return { root, databasePath, backupDirectory: join(root, "backups"), source: join(root, "a.sqlite") };
}

function projectNames(path: string): string[] {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return (db.prepare("SELECT name FROM projects ORDER BY name").all() as Array<{ name: string }>).map((r) => r.name);
  } finally {
    db.close();
  }
}

/** A restore with `meanwhile` run while it builds its copy, after the safety backup; its error code, if any. */
function restoreWhile(place: World, meanwhile: () => void): string | undefined {
  try {
    restoreDatabase({
      source: place.source,
      databasePath: place.databasePath,
      backupDirectory: place.backupDirectory,
      initializeStaging: (db) => {
        initializeWorkIntelligenceDatabase(db, ":memory:");
        meanwhile();
      },
    });
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
  return undefined;
}

function stagingLeft(root: string): string[] {
  return readdirSync(root).filter((name) => name.startsWith(".wi-"));
}

afterEach(async () => {
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

describe("a restore whose database changed after its safety backup", () => {
  it("refuses when this process wrote and closed meanwhile, and the write stays", () => {
    const place = world();

    const code = restoreWhile(place, () => {
      const writer = new WorkIntelligenceStore(place.databasePath);
      try {
        writer.addProject("Granary", join(place.root, "granary"));
      } finally {
        writer.close();
      }
    });

    expect(code).toBe("RESTORE_DATABASE_IN_USE");
    expect(projectNames(place.databasePath)).toEqual(["Granary", "Live"]);
    expect(stagingLeft(place.root)).toEqual([]);
  });

  it("refuses when another process wrote and exited meanwhile, and the write stays", () => {
    const place = world();
    const script = `const {DatabaseSync}=require("node:sqlite");const d=new DatabaseSync(process.argv[1]);d.exec("PRAGMA busy_timeout=5000");d.prepare("INSERT INTO projects (id,name,root_path,status,created_at,updated_at) VALUES ('00000000-0000-4000-8000-000000000001','OtherProcess','/x/other','tracked','2026-12-01T00:00:00.000Z','2026-12-01T00:00:00.000Z')").run();d.close();`;

    const code = restoreWhile(place, () => {
      execFileSync(process.execPath, ["-e", script, place.databasePath], { stdio: "pipe" });
    });

    expect(code).toBe("RESTORE_DATABASE_IN_USE");
    expect(projectNames(place.databasePath)).toEqual(["Live", "OtherProcess"]);
    expect(stagingLeft(place.root)).toEqual([]);
  });

  // A restore by this program always raises the revisions past both files', so only a file put in place some other way
  // (a copy, a sync folder) can match them: its database id tells it apart.
  it("refuses when another database with the same revisions was put in its place meanwhile", () => {
    const place = world();
    const elsewhere = join(place.root, "elsewhere.sqlite");
    const other = new WorkIntelligenceStore(elsewhere);
    try {
      other.addProject("Elsewhere", join(place.root, "elsewhere"));
    } finally {
      other.close();
    }
    const live = new DatabaseSync(place.databasePath, { readOnly: true });
    const revisions = live.prepare("SELECT data_revision, audit_revision FROM change_revisions").get() as {
      data_revision: number;
      audit_revision: number;
    };
    live.close();
    const copy = new DatabaseSync(elsewhere);
    try {
      copy
        .prepare("UPDATE change_revisions SET data_revision = ?, audit_revision = ?")
        .run(revisions.data_revision, revisions.audit_revision);
    } finally {
      copy.close();
    }

    const code = restoreWhile(place, () => renameSync(elsewhere, place.databasePath));

    expect(code).toBe("RESTORE_DATABASE_IN_USE");
    expect(projectNames(place.databasePath)).toEqual(["Elsewhere"]);
    expect(stagingLeft(place.root)).toEqual([]);
  });
});
