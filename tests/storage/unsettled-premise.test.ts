/*
 * The premise of every count of the records nobody can read that asks only the records an index is unsure of: a record
 * with a cell nobody can read is one the index passed over, or one it is behind on. Each record is decoded here by
 * itself, whatever its state; a voided one is no exception, as a list may ask for those.
 */
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { decode } from "../../packages/core/src/index.js";
import {
  projectionStanding,
  skippedRecordCount,
  unsettledIds,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { SESSION_TEXT } from "../../packages/storage/src/projector/session-text.js";
import { CELLS, WHOLE_CHANGED_FILES } from "../../packages/storage/src/stored-cells.js";
import { DAMAGED_TEXTS } from "../helpers/damaged-texts.js";
import { mulberry32 } from "../helpers/graph-world.js";
import { insertProject } from "../helpers/project-rows.js";
import { closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";

const INDEXES = [
  { projection: SESSION_PATHS, columns: ["changed_files_json", "changed_file_changes_json", "verification_json"] },
  { projection: SESSION_TEXT, columns: ["work_summary_json", "changed_files_json"] },
] as const;
type Column = (typeof INDEXES)[number]["columns"][number];
const COLUMNS: readonly Column[] = [...new Set(INDEXES.flatMap(({ columns }) => [...columns]))];

/** As the Session marks it: a list of files with one entry nobody can read is not whole. */
const unreadable = (column: Column, text: string | null): boolean =>
  decode<unknown>(column === "changed_files_json" ? WHOLE_CHANGED_FILES : CELLS.sessions[column], text).kind ===
  "unreadable";

/** The Sessions whose cells one of the index's columns cannot be read in, each cell decoded by itself. */
function unreadableSessions(db: DatabaseSync, columns: readonly Column[], where = "1"): string[] {
  const rows = db.prepare(`SELECT id, ${columns.join(", ")} FROM sessions WHERE ${where}`).all() as Array<
    Record<"id", string> & Record<Column, string | null>
  >;
  return rows.filter((row) => columns.some((column) => unreadable(column, row[column]))).map(({ id }) => id);
}

/** The unreadable Sessions the index neither passed over nor is behind on. */
function missed(db: DatabaseSync, projection: ProjectionDefinition, columns: readonly Column[]): string[] {
  db.exec("BEGIN");
  const unsettled = unsettledIds(db, projection, "session");
  db.exec("COMMIT");
  return unsettled ? unreadableSessions(db, columns).filter((id) => !unsettled.includes(id)) : [];
}

const opened: Opened[] = [];
afterEach(() => {
  for (const one of opened.splice(0)) closeStore(one);
});

function world(sessions: number): Opened & { readonly projectId: string; readonly ids: readonly string[] } {
  const one = openStore();
  opened.push(one);
  const projectId = "project-1";
  const at = "2031-01-01T00:00:00.000Z";
  insertProject(one.db, {
    id: projectId,
    name: "Orchard",
    root_path: join(one.directory, "orchard"),
    status: "tracked",
    created_at: at,
    updated_at: at,
  });
  const ids = Array.from({ length: sessions }, (_, index) => `s-${index}`);
  for (const [index, id] of ids.entries())
    one.db
      .prepare(
        `INSERT INTO sessions (id, project_id, idempotency_key, status, title, summary, work_summary_json, changed_files_json,
             changed_file_changes_json, started_at, completed_at, created_at)
           VALUES (?, ?, ?, 'finalized', ?, '', '{}', ?, '[]', ?, ?, ?)`,
      )
      .run(
        id,
        projectId,
        id,
        `Work ${index}`,
        `["src/${index}.ts"]`,
        ...Array(3).fill(`2031-01-0${index + 1}T00:00:00.000Z`),
      );
  return { ...one, projectId, ids };
}

describe("a Session with a cell nobody can read", () => {
  it("is one its index passed over or is behind on, over random histories", () => {
    const seen = { checks: 0, live: 0, voided: 0 };
    for (let seed = 1; seed <= 40; seed += 1) {
      const next = mulberry32(seed);
      const pick = <T>(items: readonly T[]): T => items[Math.floor(next() * items.length)]!;
      const { db, ids } = world(6);
      for (let step = 0; step < 25; step += 1) {
        const at = next();
        if (at < 0.5) {
          const column = pick(COLUMNS);
          const text = pick(DAMAGED_TEXTS) ?? (column === "verification_json" ? null : "");
          db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(text, pick(ids));
        } else if (at < 0.75) {
          db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(
            pick([null, "2031-02-01T00:00:00.000Z"]),
            pick(ids),
          );
        } else
          for (const { projection } of INDEXES)
            if (at < 0.9) settle(db, projection);
            else slice(db, projection, pick(["changes", "walk"]), 2);
        for (const { projection, columns } of INDEXES) {
          expect(missed(db, projection, columns), `seed ${seed}, step ${step}, ${projection.name}`).toEqual([]);
          seen.checks += 1;
          seen.live += unreadableSessions(db, columns, "voided_at IS NULL").length;
          seen.voided += unreadableSessions(db, columns, "voided_at IS NOT NULL").length;
        }
      }
    }
    expect(Math.min(...Object.values(seen)), JSON.stringify(seen)).toBeGreaterThan(200);
  });

  it("leaves no row out of the path index where it is voided, so no answer is said to lack one", () => {
    const { db, ids, projectId } = world(2);
    db.prepare("UPDATE sessions SET verification_json = '{' WHERE id = ?").run(ids[0]!);
    const said = () => {
      settle(db, SESSION_PATHS);
      return [[projectId], "tracked" as const].map((projects) => [
        projectionStanding(db, { projection: SESSION_PATHS }, projects)?.skipped,
        skippedRecordCount(db, SESSION_PATHS, projects),
      ]);
    };
    expect(said()).toEqual([
      [true, 1],
      [true, 1],
    ]);
    db.exec("UPDATE sessions SET voided_at = '2031-02-01T00:00:00.000Z'");
    expect(said()).toEqual([
      [false, 0],
      [false, 0],
    ]);
    expect(missed(db, SESSION_PATHS, ["verification_json"])).toEqual([]);
  });
});
