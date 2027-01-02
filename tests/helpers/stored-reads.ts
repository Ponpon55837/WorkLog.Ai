// The register of the places that read a stored cell (`tests/fixtures/stored-reads.jsonl`).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
export const textOf = (file: string): string => readFileSync(`${ROOT}${file}`, "utf8");

/** An entry of the matrix by its name there, or a file and the title of a test in it. */
export type Guard = string | readonly [file: string, title: string];

/** One place that reads. */
export interface StoredRead {
  /** File and function, or `sqlite_master` and the name of a trigger or an index. */
  readonly place: string;
  readonly how: "ts" | "sql";
  /** How often the place reads, over all its columns. */
  readonly reads: number;
  /** By `table.column`: the guard, and where the answer says it or why it needs not. */
  readonly columns?: Readonly<Record<string, readonly [Guard, said: string]>>;
  /** Words the scan takes for a column's name that name none there. */
  readonly besides?: readonly string[];
  /** Why what it reads is no stored cell, where it has no column. */
  readonly why?: string;
  /** Columns of which reading the unreadable as none just there turned no test red: what is named watches them together. */
  readonly elsewhere?: readonly string[];
  /** Columns whose evidence others name too, shown red with just this place wrong. */
  readonly alone?: readonly string[];
  /** How often the place gives one answer for nothing stored and for what nobody can read. */
  readonly silent?: number;
}

export const STORED_READS = textOf("tests/fixtures/stored-reads.jsonl")
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line) as StoredRead);

/**
 * The evidence several places name for a column though no call ties them together: what holds one of them to its answer
 * says nothing of the other. Places are tied by what uses what, over those that read the column.
 */
export function sharedApart(
  rows: readonly Pick<StoredRead, "place" | "columns" | "elsewhere" | "alone">[],
  uses: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const readers = new Map<string, Set<string>>();
  const named = new Map<string, Set<string>>();
  const add = (map: Map<string, Set<string>>, key: string, place: string) =>
    map.set(key, (map.get(key) ?? new Set()).add(place));
  for (const { place, columns, elsewhere = [], alone = [] } of rows)
    for (const [column, [guard]] of Object.entries(columns ?? {})) {
      add(readers, column, place);
      if (![...elsewhere, ...alone].includes(column)) add(named, JSON.stringify([column, guard]), place);
    }
  const tiedTo = (place: string, among: ReadonlySet<string>): Set<string> => {
    const tied = new Set([place]);
    for (const each of tied)
      for (const other of among) if (uses.get(each)?.has(other) || uses.get(other)?.has(each)) tied.add(other);
    return tied;
  };
  return [...named].flatMap(([key, places]) => {
    const [first, ...others] = places;
    const [column] = JSON.parse(key) as [string];
    const tied = others.length > 0 ? tiedTo(first!, readers.get(column)!) : undefined;
    const apart = others.filter((place) => !tied!.has(place));
    return apart.length > 0 ? [`${key}: ${[first, ...apart].join(", ")}`] : [];
  });
}

/** The entries of the matrix the register names, those of the MCP or those of the server, that `entries` lack. */
export function unknownEntries(of: "mcp" | "server", entries: readonly object[]): string[] {
  const known = new Set(entries.flatMap((each) => Object.keys(each)));
  const named = STORED_READS.flatMap(({ columns }) => Object.values(columns ?? {}).map(([guard]) => guard));
  return [...new Set(named)].filter(
    (guard): guard is string =>
      typeof guard === "string" && guard.startsWith("work_") === (of === "mcp") && !known.has(guard),
  );
}
