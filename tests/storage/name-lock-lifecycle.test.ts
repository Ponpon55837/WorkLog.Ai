import { readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { BarrierSandbox } from "../helpers/old-writer-barrier.js";
import {
  initializeStaging,
  insertAgentRead,
  insertProject,
  integrity,
  OtherProcess,
  projectNames,
  restoreInAnotherProcess,
} from "../helpers/restore-world.js";

/*
 * #659 M-r2, advice-p1x5 Y1 (rules I5 and U, decision D2): a product connection over its whole usable life. A is a
 * connection from the product's factory; at one of three points a whole restore runs in another process from a backup of
 * this very database (restored once before, so the pages match), and if it published, another process opens the new file,
 * writes another table and stays open. Then A reads and, when writable, writes a marker. Each cell's outcome is pinned
 * and the isolation is asserted: the name holds one database (one source plus the writes made on it), A never reads both.
 */
const hook = vi.hoisted(() => ({ afterIdentity: undefined as (() => void) | undefined }));
vi.mock("../../packages/shared/src/file-identity.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../packages/shared/src/file-identity.js")>();
  return {
    ...actual,
    readFileIdentity: (path: string) => {
      const result = actual.readFileIdentity(path);
      hook.afterIdentity?.();
      return result;
    },
  };
});

const sandboxes: BarrierSandbox[] = [];
const others: OtherProcess[] = [];
afterEach(async () => {
  hook.afterIdentity = undefined;
  vi.restoreAllMocks();
  for (const other of others.splice(0)) await other.kill();
  for (const sandbox of sandboxes.splice(0)) {
    await sandbox.stopAll();
    rmSync(sandbox.root, { recursive: true, force: true });
  }
});

function place(mode: "WAL" | "DELETE") {
  const sandbox = new BarrierSandbox();
  sandboxes.push(sandbox);
  const { root, databasePath } = sandbox;
  const source = new WorkIntelligenceStore(join(root, "b-source.sqlite"));
  for (const project of ["Cellar", "Dovecote"]) source.addProject(project, join(root, project));
  const b = join(root, "b.sqlite");
  source.exportTo(b);
  source.close();
  const store = new WorkIntelligenceStore(databasePath);
  for (const project of ["Cellar", "Dovecote"]) store.addProject(project, join(root, project));
  rmSync(b);
  store.exportTo(b);
  store.close();
  restoreDatabase({ source: b, databasePath, backupDirectory: join(root, "backups"), initializeStaging });
  const again = new WorkIntelligenceStore(databasePath);
  again.addProject("Live", join(root, "live"));
  again.close();
  if (mode === "DELETE") {
    const plain = new DatabaseSync(databasePath);
    plain.exec("PRAGMA journal_mode = DELETE");
    plain.close();
  }
  return { sandbox, root, databasePath, backupDirectory: join(root, "backups"), b };
}

const kinds = ["read-only", "writable"] as const;
const modes = ["WAL", "DELETE"] as const;
const points = ["before first read", "after identity, before handover", "idle after handover"] as const;
/*
 * Before the first read nothing holds the name yet: a restore may publish, and A then opens the new file (I5). From the
 * identity check on, A holds S under rule U (rollback) or SQLite's lifelong shared lock (WAL), so the restore is refused
 * (decision D2: read-only rollback connections too). A writable open's "before first read" point comes after its
 * read-only look for an unfinished change, when in WAL mode the connection under test has already run a statement and
 * holds SQLite's shared lock, so the restore is refused there as well.
 *
 * Windows: before the first read A already has the database file open (SQLite opens it without FILE_SHARE_DELETE), and
 * Windows does not rename a file that is open so. The restore's claim (the first rename of `takeAside`) fails, nothing
 * has moved yet, and the restore stops with RESTORE_FILES_LOCKED and no `previousKeptAs`: the same refused state as
 * RESTORE_DATABASE_IN_USE, asserted below for both.
 */
const UNLOCKED_BEFORE_FIRST_READ = process.platform === "win32" ? "RESTORE_FILES_LOCKED" : "restored";
const EXPECTED: Record<string, string> = {
  "WAL/read-only/before first read": UNLOCKED_BEFORE_FIRST_READ,
  "WAL/writable/before first read": "RESTORE_DATABASE_IN_USE",
  "DELETE/read-only/before first read": UNLOCKED_BEFORE_FIRST_READ,
  "DELETE/writable/before first read": UNLOCKED_BEFORE_FIRST_READ,
};
for (const mode of ["WAL", "DELETE"])
  for (const kind of ["read-only", "writable"])
    for (const point of ["after identity, before handover", "idle after handover"])
      EXPECTED[`${mode}/${kind}/${point}`] = "RESTORE_DATABASE_IN_USE";

describe("#659 M-r2: rules I5 and U over a connection's life (advice-p1x5 Y1)", () => {
  for (const mode of modes)
    for (const kind of kinds)
      for (const point of points)
        it(`${mode} / ${kind} / ${point}`, () => {
          const world = place(mode);
          let restore: unknown;
          let newcomer: OtherProcess | undefined;
          let swapped = false;
          const swap = (): void => {
            if (swapped) return;
            swapped = true;
            hook.afterIdentity = undefined;
            vi.restoreAllMocks();
            restore = restoreInAnotherProcess(world.sandbox, {
              root: world.root,
              databasePath: world.databasePath,
              backupDirectory: world.backupDirectory,
              source: world.b,
            });
            if ((restore as { code?: string }).code === undefined) {
              newcomer = new OtherProcess(world.root);
              others.push(newcomer);
              newcomer.open(world.databasePath);
              newcomer.ask(`db.exec(${JSON.stringify(insertAgentRead())}); 0`);
            }
          };
          if (point === "before first read") {
            // A writable open first looks read-only for an unfinished change; the open under test is the last one.
            let constructed = 0;
            const wanted = kind === "writable" ? 2 : 1;
            const original = DatabaseSync.prototype.prepare;
            vi.spyOn(DatabaseSync.prototype, "prepare").mockImplementation(function (this: DatabaseSync, sql: string) {
              if (/journal_size_limit|schema_version/.test(sql)) {
                constructed += 1;
                if (constructed === wanted) swap();
              }
              return original.call(this, sql);
            });
          } else if (point === "after identity, before handover") {
            let calls = 0;
            const last = kind === "writable" ? 4 : 2;
            hook.afterIdentity = () => {
              calls += 1;
              if (calls === last) swap();
            };
          }
          let a: DatabaseSync | undefined;
          let opened = "handed over";
          try {
            a = openDatabaseConnection(world.databasePath, kind === "read-only" ? { readOnly: true } : {});
          } catch (error) {
            opened = `open failed: ${(error as Error).message}`;
          }
          if (point === "idle after handover") swap();
          let read = "-";
          let wrote = "-";
          if (a) {
            try {
              read = (a.prepare("SELECT name FROM projects ORDER BY name").all() as Array<{ name: string }>)
                .map((row) => row.name)
                .join(",");
            } catch (error) {
              read = `error: ${(error as Error).message}`;
            }
            if (kind === "writable") {
              try {
                a.exec(insertProject("AMarker"));
                wrote = "ok";
              } catch (error) {
                wrote = `error: ${(error as Error).message}`;
              }
            }
            try {
              a.close();
            } catch {
              // reported by the reads below
            }
          }
          let newSeesAfter = "-";
          if (newcomer) {
            try {
              newcomer.ask(`db.exec(${JSON.stringify(insertProject("NewAgain"))}); 0`);
              newSeesAfter = newcomer
                .ask<string[]>(`db.prepare("SELECT name FROM projects ORDER BY name").all().map((r) => r.name)`)
                .join(",");
            } catch (error) {
              newSeesAfter = `error: ${(error as Error).message}`;
            }
            try {
              newcomer.ask("db.close(); 0");
            } catch {
              // below
            }
          }
          let atName: string;
          let whole: string;
          try {
            atName = projectNames(world.databasePath).join(",");
            whole = integrity(world.databasePath);
          } catch (error) {
            atName = `error: ${(error as Error).message}`;
            whole = "unreadable";
          }
          const answer = (restore as { code?: string }).code ?? "restored";
          const readList = read.startsWith("error") || read === "-" ? [] : read.split(",");
          expect(swapped).toBe(true);
          expect(opened).toBe("handed over");
          expect(answer).toBe(EXPECTED[`${mode}/${kind}/${point}`]);
          expect(whole).toBe("ok");
          if (answer === "restored") {
            // One database at the name: the restored source and the writes made on it, A's included; never the old one.
            expect(readList).not.toContain("Live");
            expect(atName.split(",")).toEqual(
              kind === "writable" ? ["AMarker", "Cellar", "Dovecote", "NewAgain"] : ["Cellar", "Dovecote", "NewAgain"],
            );
            expect(newSeesAfter).toBe(atName);
          } else {
            // Refused with nothing moved: no kept set beside the name, none reported.
            expect((restore as { previousKeptAs?: string }).previousKeptAs).toBeUndefined();
            expect(readdirSync(world.root).filter((name) => name.includes(".replaced-"))).toEqual([]);
            // A read the old database whole and the name still holds it, with A's write when it made one.
            expect(readList).toEqual(["Cellar", "Dovecote", "Live"]);
            expect(atName.split(",")).toEqual(
              kind === "writable" ? ["AMarker", "Cellar", "Dovecote", "Live"] : readList,
            );
          }
          if (kind === "read-only") expect(wrote).toBe("-");
        });
});
