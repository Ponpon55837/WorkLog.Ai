/* The operations on a whole database or file, each tried as in `damaged-cell-grid.ts` with a bad text in the first row. */
import { copyFileSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { damageCell, isNone, jsonColumns, parts, type Column, type DamagedWorlds } from "./damaged-cell.js";
import { plain, tryCells, type Cell } from "./damaged-cell-known.js";
import { changesBetween, COUNTED, rowsOf, type Rows as TableRows } from "./row-changes.js";
import type { WriteWorld } from "./write-world.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

export type Rows = ReadonlyMap<string, TableRows>;

/** The database the damage goes into. */
export interface Subject {
  readonly db: DatabaseSync;
  readonly done?: () => void;
}

export interface Operation<Opened extends Subject> {
  readonly open: () => Opened;
  /** Runs it, and returns the records it leaves. Throws where it does not do its work. */
  readonly run: (opened: Opened) => Rows;
  /** Those to damage, where it is not every JSON column. */
  readonly columns?: readonly Column[];
  /** What the operation works out from a column, and so leaves otherwise where nobody can read it. */
  readonly follows?: Readonly<Record<Column, readonly string[]>>;
}

const failureOf = (error: unknown) => {
  const { name, message } = error as Error;
  return plain(`${name}: ${message}`);
};

const isKeptInHistory = (rows: Rows, text: string): boolean =>
  [...(rows.get("work_events")?.values() ?? [])].some(({ details_json: details }) =>
    String(details).includes(JSON.stringify(text).slice(1, -1)),
  );

/** What else than the damaged column differs, and whether the bad text itself was replaced. */
function lossOf(whole: Rows, after: Rows, column: Column, text: string, follows: readonly string[] = []): string {
  const [table, name] = parts(column);
  const own = `${table} ${name}`;
  const moved = changesBetween(whole, after).filter((change) => !follows.includes(change));
  // A file that has the value takes the bad text's place only where a history entry keeps that text.
  const isRestored = !moved.includes(own) && isKeptInHistory(after, text);
  const others = moved
    .filter((change) => change !== own && !COUNTED.test(change))
    .filter((change) => !(isRestored && change === "work_events +"));
  if (others.length > 0) return `differs in ${others.join(", ")}`;
  const isKept = [...(after.get(table)?.values() ?? [])].some((row) => row[name] === text);
  return moved.includes(own) && !isKept ? "replaced the bad text" : "";
}

/** What went wrong in one run, "" where nothing did; none where the schema refuses the damage. */
function resultOf<Opened extends Subject>(operation: Operation<Opened>, cell: Cell, whole: Rows): string | undefined {
  const { column, damage, row } = cell;
  const opened = operation.open();
  try {
    const hit = damageCell(opened.db, column, damage, row);
    if (!hit) return undefined;
    const after = operation.run(opened);
    return isNone(column, damage) ? "" : lossOf(whole, after, column, hit.text, operation.follows?.[column]);
  } catch (error) {
    return failureOf(error);
  } finally {
    opened.done?.();
  }
}

export function tryOnEveryColumn<Opened extends Subject>(title: string, operation: Operation<Opened>): void {
  it(`${title} with one bad text`, { timeout: 1_200_000 }, async () => {
    const start = operation.open();
    const columns = operation.columns ?? jsonColumns(start.db);
    let whole: Rows;
    try {
      whole = operation.run(start);
    } finally {
      start.done?.();
    }
    await tryCells(title, columns, { rows: ["first"], start: 0 }, (cell) => resultOf(operation, cell, whole));
  });
}

/** The seeded database, open. */
export const seeded = (worlds: () => DamagedWorlds) => () => {
  const w = worlds().open();
  return { w, db: w.user.databaseHandle };
};

/** The project of the seed, as a file. */
export const exported = ({ store, projectId }: WriteWorld): ProjectDataExport =>
  store.exportProjectData({ projectIds: [projectId] });

/** Copies the database to a folder of its own and hands the path to `work`, then reads what is there. */
export function onFile(
  db: DatabaseSync,
  work: (path: string, directory: string) => void,
  open: (path: string) => DatabaseSync,
): Rows {
  const directory = makeTemporaryDirectory("work-intelligence-damaged-");
  try {
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    const path = join(directory, "work-intelligence.sqlite");
    copyFileSync(db.location()!, path);
    work(path, directory);
    const left = open(path);
    try {
      return rowsOf(left);
    } finally {
      left.close();
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
