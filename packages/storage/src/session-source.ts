import type { DatabaseSync } from "node:sqlite";
import type { SessionCheckout, SessionSource } from "@work-intelligence/core";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { sessionCheckout } from "./session-record-codecs.js";

export type Sourced<Row> = Omit<Row, "checkout"> & { checkout: SessionSource };

/** Where a record was made, as every Agent answer writes it: what is stored, or that nothing was observed. */
export function sessionSource(stored: SessionCheckout | undefined): SessionSource {
  return stored ?? "unknown";
}

/** `sessionSource` of the column itself. */
export function storedSource(column: string | null | undefined): SessionSource {
  return sessionSource(sessionCheckout(column));
}

/** A Session row that holds its stored checkout, as an Agent reads it. */
export function withSource<Row extends { checkout?: SessionCheckout }>(row: Row): Sourced<Row> {
  return { ...row, checkout: sessionSource(row.checkout) };
}

/** The sources of Sessions named by their ids: each id is read once, the ids new to a call in one statement. */
export class SessionSources {
  private readonly known = new Map<string, SessionSource>();

  public constructor(private readonly db: DatabaseSync) {}

  public of(ids: readonly string[]): ReadonlyMap<string, SessionSource> {
    const missing = ids.filter((id) => !this.known.has(id));
    if (missing.length === 0) return this.known;
    const rows = this.db
      .prepare(`SELECT s.id, s.checkout FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`)
      .all(idListJson(missing)) as Array<{ id: string; checkout: string | null }>;
    const stored = new Map(rows.map((row) => [row.id, row.checkout]));
    for (const id of missing) this.known.set(id, storedSource(stored.get(id)));
    return this.known;
  }

  /** The rows, each with the source of the Session `idOf` names. */
  public mark<Row extends object>(rows: readonly Row[], idOf: (row: Row) => string): Array<Sourced<Row>> {
    const sources = this.of(rows.map(idOf));
    return rows.map((row) => ({ ...row, checkout: sources.get(idOf(row))! }));
  }
}
