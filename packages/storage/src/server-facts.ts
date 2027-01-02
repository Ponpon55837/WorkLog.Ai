import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { prepared } from "./prepared-statements.js";
import { refuseOversizedRow } from "./stored-value-limits.js";
import { readEventDetails, withoutWord } from "./stored-json.js";
import { CELLS } from "./stored-cells.js";
import { storedCaseSql } from "./stored-cell-sql.js";

/*
 * What the server says of a Session, kept apart from what an Agent says (#706 A3 r3, M-3).
 *
 *   Trusted(e) ⟺ e.origin = 'server' ⟺ the row was written as a server fact (`insertEvent` of a `serverFact`)
 *   origin     = 'server'      the server's own fact: trusted, and kept when a start record is completed in place
 *              = NULL          an event an Agent sent: said, replaced by the next request's events
 *              = 'unverified'  every other row (older version, imported, a writer outside `insertEvent`): a record, never a fact
 *   history(e) ⟺ origin(e) ∈ {'server', 'unverified'} ∧ details(e) has the key `previous`
 *   kept(e)    ⟺ history(e) ∨ (field(e) ∈ K ∧ origin(e) ∈ {'server', 'unverified'})       K = the fields the completion keeps
 *
 * An event that tells a replaced value is the only place that value is left, whichever write replaced it and whatever its
 * field: so what it holds makes it history, and not a list of fields that every new note would have to join.
 *
 * A work event is a `type`, a summary and free `details`. An Agent sends events with its finalize, and the server writes
 * its own (where the work began, the fingerprint of the baseline, the HEAD a start record lent, an audit of a
 * correction) in the same table and under a `details.field` key. A key is something any writer can fill, so it grants
 * nothing: the origin is a column the Agent's input never reaches, because it is decided by which function inserts the
 * row, not by a property of the event. A row without it (every row of an older version, every imported row, every
 * Agent event) is read as what it says and as nothing the server vouches for.
 *
 * One reader, one deleter and one writer for every fact, so a new fact cannot be read by a rule that forgot the origin.
 * A read costs one index seek on (session_id, occurred_at) and a filter on the rows of that Session.
 */

/**
 * K_local: the fields of the facts that hold the identity of a checkout (`localIdentityOf`), each with the key of the
 * details that holds it. A field listed here is removed when its record leaves in progress, and its key is in no answer.
 */
export const LOCAL_FACT_KEYS: ReadonlyMap<unknown, string> = new Map([
  ["segmentBase", "local"],
  ["baselineFingerprint", "worktree"],
]);

/** The note a correction of voided evidence leaves. */
export const EVIDENCE_SUMMARY_FIELD = "evidence.summary";

export type ServerEvent = {
  type: "note";
  summary: string;
  details: Record<string, unknown>;
  occurredAt?: string;
};

const FACTS_AT_ONCE = 5_000;

declare const serverFactBrand: unique symbol;

/** An event the server wrote: made only by `serverFact`, and the only kind `insertServerFacts` takes. */
export type ServerFact = ServerEvent & { readonly [serverFactBrand]: true };

const made = new WeakSet<object>();

/** The event as a server fact: what a constructor of a fact (a note the server writes of itself) returns. */
export function serverFact(event: ServerEvent): ServerFact {
  const fact = { ...event } as ServerFact;
  made.add(fact);
  return fact;
}

/** Whether the server made this object: an Agent's event never is, whatever it says of itself. */
function isServerFact(event: object): event is ServerFact {
  return made.has(event);
}

/** One of `answers` for the stored details of the event `e`. */
export const detailsCaseSql = (answers: Parameters<typeof storedCaseSql>[2]): string =>
  storedCaseSql("e.details_json", CELLS.work_events.details_json, answers);
/** The `field` those details name. */
export const DETAIL_FIELD_SQL = detailsCaseSql({
  value: "json_extract(e.details_json, '$.field')",
  absent: "NULL",
  unreadable: "NULL",
});

/** Whether the event `e` is history: it tells a value that was replaced, and no Agent of this database said it. */
export const HISTORY_EVENT_SQL = `(e.origin IS NOT NULL AND ${detailsCaseSql({
  value: "json_type(e.details_json, '$.previous') IS NOT NULL",
  absent: "0",
  unreadable: "0",
})})`;

/** `source` in the details of the closing event the server writes into a Session it imports from a handoff file. */
export const HANDOFF_IMPORT_SOURCE = "handoff-import";

/**
 * Whether the event `e` is a note the server wrote. Every fact names its `field`, so an `unverified` one that does is
 * read as a fact here: this only leaves it out of what Agents said and trusts nothing it holds.
 */
export const SERVER_NOTE_SQL = `(e.origin IS 'server' OR ${detailsCaseSql({
  value: `((e.origin IS NOT NULL AND json_type(e.details_json, '$.field') IS NOT NULL)
    OR json_extract(e.details_json, '$.source') IS '${HANDOFF_IMPORT_SOURCE}')`,
  absent: "0",
  unreadable: "0",
})})`;

type Insertable = { type: string; summary: string; details?: Record<string, unknown>; occurredAt?: string };

const EVENT_COLUMNS = ["id", "session_id", "type", "summary", "details_json", "occurred_at", "origin"] as const;

/** The one place a work event is made a row: `origin` is 'server' for a fact and NULL for anything else. */
function eventRow(sessionId: string, event: Insertable, fallbackOccurredAt: string) {
  return {
    id: randomUUID(),
    session_id: sessionId,
    type: event.type,
    summary: event.summary,
    details_json: event.details ? JSON.stringify(event.details) : null,
    occurred_at: event.occurredAt ?? fallbackOccurredAt,
    origin: isServerFact(event) ? "server" : null,
  };
}

/** `field` names the event in the refusal of one over a limit of the import. */
export function insertEvent(
  db: DatabaseSync,
  sessionId: string,
  event: Insertable,
  fallbackOccurredAt: string,
  field = "event",
): void {
  const row = eventRow(sessionId, event, fallbackOccurredAt);
  refuseOversizedRow(
    "work_events",
    row,
    (column) => (column === "details_json" ? `${field}.details` : field),
    "resend",
  );
  prepared(db, `INSERT INTO work_events (${EVENT_COLUMNS.join(", ")}) VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    ...EVENT_COLUMNS.map((column) => row[column]),
  );
}

/**
 * Writes the facts of many Sessions, in order, by one statement for each `FACTS_AT_ONCE` of them: what an import has to
 * say has no bound of its own, and a JSON text of all of it would.
 */
export function insertServerFacts(
  db: DatabaseSync,
  facts: ReadonlyArray<{ sessionId: string; fact: ServerFact }>,
  occurredAt: string,
): void {
  const insert = db.prepare(
    `INSERT INTO work_events (${EVENT_COLUMNS.join(", ")})
     SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, value ->> 6 FROM json_each(?)`,
  );
  for (let at = 0; at < facts.length; at += FACTS_AT_ONCE) {
    const rows = facts
      .slice(at, at + FACTS_AT_ONCE)
      .map(({ sessionId, fact }) => Object.values(eventRow(sessionId, fact, occurredAt)));
    insert.run(JSON.stringify(rows));
  }
}

/** The details of the oldest server fact of `field`, or undefined. An event of that field an Agent sent is not read. */
export function readServerFact(
  db: DatabaseSync,
  sessionId: string,
  field: string,
): Readonly<Record<string, unknown>> | undefined {
  const row = db
    .prepare(
      `SELECT e.details_json FROM work_events AS e
       WHERE e.session_id = ? AND e.origin = 'server'
         AND ${DETAIL_FIELD_SQL} = ?
       ORDER BY e.occurred_at ASC LIMIT 1`,
    )
    .get(sessionId, field) as { details_json: string } | undefined;
  return withoutWord(readEventDetails(row?.details_json), "again");
}

/** Whether the server may have noted this `field` of the Session: what nobody can read of its notes may be that one. */
export function mayHoldServerFact(db: DatabaseSync, sessionId: string, field: string): boolean {
  const found = db
    .prepare(
      `SELECT 1 FROM work_events AS e WHERE e.session_id = ? AND e.origin = 'server'
         AND ${detailsCaseSql({ value: "json_extract(e.details_json, '$.field') IS ?", absent: "0", unreadable: "1" })}`,
    )
    .get(sessionId, field);
  return found !== undefined;
}

/** Removes the events of K_local, `unverified` ones too (older, imported); an Agent's of the same field stays. */
export function deleteLocalFacts(db: DatabaseSync, sessionId: string): void {
  db.prepare(
    `DELETE FROM work_events AS e
     WHERE e.session_id = ? AND e.origin IS NOT NULL
       AND ${DETAIL_FIELD_SQL} IN (SELECT value FROM json_each(?))`,
  ).run(sessionId, JSON.stringify([...LOCAL_FACT_KEYS.keys()]));
}

/**
 * Removes the events a start record completed in place replaces: all but its history and the facts of the fields kept.
 * An event an Agent sent carries no origin and is replaced whatever it says; one nobody can place (`unverified`: older,
 * imported) is a record and stays like the server's own. So does one whose details nobody can read.
 */
export function deleteReplacedEvents(db: DatabaseSync, sessionId: string, keptFields: readonly string[]): void {
  db.prepare(
    `DELETE FROM work_events AS e WHERE e.session_id = ? AND NOT ${HISTORY_EVENT_SQL}
     AND NOT (e.origin IS NOT NULL AND ${detailsCaseSql({
       value: "IFNULL(json_extract(e.details_json, '$.field') IN (SELECT value FROM json_each(?)), 0)",
       absent: "0",
       unreadable: "1",
     })})`,
  ).run(sessionId, JSON.stringify(keptFields));
}
