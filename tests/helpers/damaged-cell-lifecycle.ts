/*
 * The operations on a whole database or file, each tried with every JSON column damaged in one row. As in
 * `damaged-cell-grid.ts`, one damage for each column by default and all five with `DAMAGED_CELLS=every`.
 */
import { appendFileSync, copyFileSync, mkdtempSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import {
  DAMAGES,
  damageCell,
  jsonColumns,
  parts,
  type Column,
  type Damage,
  type DamagedWorlds,
} from "./damaged-cell.js";
import { changesBetween, rowsOf, type Rows as TableRows } from "./row-changes.js";
import type { WriteWorld } from "./write-world.js";

export type Rows = ReadonlyMap<string, TableRows>;

/** The columns that make an operation fail or lose what the bad text does not cover, each with its finding. */
export type KnownColumns = Readonly<Record<Column, string>>;

/** The database the damage goes into. */
export interface Subject {
  readonly db: DatabaseSync;
  readonly done?: () => void;
}

export interface Operation<Opened extends Subject> {
  readonly open: () => Opened;
  /** Runs it, and returns the records it leaves. Throws where it does not do its work. */
  readonly run: (opened: Opened) => Rows;
}

const EVERY = process.env.DAMAGED_CELLS === "every";

const failureOf = (error: unknown) => {
  const { name, message } = error as Error;
  return `${name}: ${message}`.slice(0, 300);
};

/** Counters that the damage itself moved on, what is made from them, and the counts of an import or a statistic. */
const COUNTED = / walk_seq$|^knowledge_pages source_marks_json$|^(graph_file_totals|project_data_import_audits) /u;

/** What else than the damaged column differs, and whether the bad text itself was replaced. */
function lossOf(whole: Rows, after: Rows, column: Column, text: string): string {
  const [table, name] = parts(column);
  const own = `${table} ${name}`;
  const moved = changesBetween(whole, after);
  const others = moved.filter((change) => change !== own && !COUNTED.test(change));
  if (others.length > 0) return `differs in ${others.join(", ")}`;
  const isKept = [...(after.get(table)?.values() ?? [])].some((row) => row[name] === text);
  return moved.includes(own) && !isKept ? "replaced the bad text" : "";
}

/** What went wrong in one run, "" where nothing did, or nothing where the schema refuses the damage. */
function faultOf<Opened extends Subject>(
  operation: Operation<Opened>,
  column: Column,
  damage: Damage,
  whole: Rows,
): string | undefined {
  const opened = operation.open();
  try {
    const hit = damageCell(opened.db, column, damage, "first");
    return hit && lossOf(whole, operation.run(opened), column, hit.text);
  } catch (error) {
    return failureOf(error);
  } finally {
    opened.done?.();
  }
}

export function tryOnEveryColumn<Opened extends Subject>(
  title: string,
  operation: Operation<Opened>,
  known: KnownColumns,
): void {
  it(`${title} with one bad text`, { timeout: 1_200_000 }, () => {
    const start = operation.open();
    const columns = jsonColumns(start.db);
    let whole: Rows;
    try {
      whole = operation.run(start);
    } finally {
      start.done?.();
    }
    const faults: Record<Column, string> = {};
    for (const [index, column] of columns.entries()) {
      for (const damage of EVERY ? DAMAGES : [DAMAGES[index % DAMAGES.length]!]) {
        const fault = faultOf(operation, column, damage, whole);
        if (process.env.DAMAGED_CELLS_OUT)
          appendFileSync(process.env.DAMAGED_CELLS_OUT, `${JSON.stringify({ title, column, damage, fault })}\n`);
        if (fault) faults[column] = fault;
      }
    }
    if (EVERY) expect(Object.keys(faults).sort()).toEqual(Object.keys(known).sort());
    else expect(Object.entries(faults).filter(([column]) => !(column in known))).toEqual([]);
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
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-damaged-"));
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
