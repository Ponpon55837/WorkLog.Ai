import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";

/*
 * What the server says of a Session, kept apart from what an Agent says (#706 A3 r3, M-3).
 *
 *   Trusted(e) ⟺ e.origin = 'server' ⟺ the row was written by insertServerFact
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

export type ServerEvent = {
  type: "note";
  summary: string;
  details: Record<string, unknown>;
  occurredAt?: string;
};

declare const serverFactBrand: unique symbol;

/** An event the server wrote: made only by `serverFact`, and the only kind `insertServerFact` takes. */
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

type Insertable = { type: string; summary: string; details?: Record<string, unknown>; occurredAt?: string };

/** The one place a work event is written: `origin` is 'server' for a fact and NULL for anything else. */
export function insertEvent(db: DatabaseSync, sessionId: string, event: Insertable, fallbackOccurredAt: string): void {
  db.prepare(
    `INSERT INTO work_events (id, session_id, type, summary, details_json, occurred_at, origin)
     VALUES (@id, @sessionId, @type, @summary, @details, @occurredAt, @origin)`,
  ).run({
    id: randomUUID(),
    sessionId,
    type: event.type,
    summary: event.summary,
    details: event.details ? JSON.stringify(event.details) : null,
    occurredAt: event.occurredAt ?? fallbackOccurredAt,
    origin: isServerFact(event) ? "server" : null,
  });
}

/** The details of the oldest server fact of `field`, or undefined. An event of that field an Agent sent is not read. */
export function readServerFact(
  db: DatabaseSync,
  sessionId: string,
  field: string,
): Record<string, unknown> | undefined {
  const row = db
    .prepare(
      `SELECT details_json FROM work_events
       WHERE session_id = ? AND origin = 'server' AND json_valid(details_json) AND json_extract(details_json, '$.field') = ?
       ORDER BY occurred_at ASC LIMIT 1`,
    )
    .get(sessionId, field) as { details_json: string } | undefined;
  if (!row) return undefined;
  try {
    const details = JSON.parse(row.details_json) as unknown;
    return details !== null && typeof details === "object" && !Array.isArray(details)
      ? (details as Record<string, unknown>)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Removes the server facts of `field`; an Agent's event of the same field is its own data and stays. */
export function deleteServerFact(db: DatabaseSync, sessionId: string, field: string): void {
  db.prepare(
    `DELETE FROM work_events
     WHERE session_id = ? AND origin = 'server' AND json_valid(details_json) AND json_extract(details_json, '$.field') = ?`,
  ).run(sessionId, field);
}

/** Removes every event of the Session except the server facts of the fields kept (a start record completed in place). */
export function deleteEventsExceptServerFacts(
  db: DatabaseSync,
  sessionId: string,
  keptFields: readonly string[],
): void {
  db.prepare(
    `DELETE FROM work_events WHERE session_id = ?
     AND NOT (COALESCE(origin = 'server', 0) AND COALESCE(json_valid(details_json) AND json_extract(details_json, '$.field') IN (SELECT value FROM json_each(?)), 0))`,
  ).run(sessionId, JSON.stringify(keptFields));
}
