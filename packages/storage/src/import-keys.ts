import type { ProjectDataRow, ProjectDataTable } from "@work-intelligence/core";
import { recordKeyOf } from "./record-key.js";

/**
 * The idempotency key of an arriving row, whose computer chose it without knowing the keys used here:
 *
 *   key(r) = the key here     r is here: a call made here finds its row again, whatever the file calls it
 *          = record:<id>      r is a Session, which keeps the file's key as its first one
 *          = the file's key   no row here or of this import holds it
 *          = record:<id>      otherwise
 *
 * A call under a key another row holds is told so by its content, so a row keeps its key while it can. A Session's call
 * writes into a start record whatever its content is, so the key alone must not lead there. A request's key is its
 * address too, made with its other columns (`requestFromFile`).
 */
export function keepKeyHere(row: ProjectDataRow, current: ProjectDataRow | undefined): void {
  if (current && Object.hasOwn(current, "idempotency_key")) row.idempotency_key = current.idempotency_key!;
}

/** Gives a row that is not here its key; returns why it still cannot be written, or undefined. */
export function giveKey(
  table: ProjectDataTable,
  row: ProjectDataRow,
  takenReason: (row: ProjectDataRow) => string | undefined,
): string | undefined {
  if (table === "sessions") row.first_idempotency_key = row.idempotency_key!;
  else {
    const reason = takenReason(row);
    if (reason === undefined || typeof row.idempotency_key !== "string") return reason;
  }
  row.idempotency_key = recordKeyOf(String(row.id));
  return takenReason(row);
}
