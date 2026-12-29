import type { ProjectDataRow, ProjectDataTable } from "@work-intelligence/core";
import { recordKeyOf } from "./record-key.js";

/**
 * The idempotency key of an arriving row, whose computer chose it without knowing the keys used here:
 *
 *   key(r) = the key here     r is here: a call made here finds its row again, whatever the file calls it
 *          = the file's key   no row here or of this import holds it
 *          = record:<id>      otherwise
 *
 * A call under a key another row holds is told so by its content, so these rows keep their key while they can.
 */
export function keepKeyHere(row: ProjectDataRow, current: ProjectDataRow | undefined): void {
  if (current && Object.hasOwn(current, "idempotency_key")) row.idempotency_key = current.idempotency_key!;
}

/** Gives a row that is not here a free key; returns why it still cannot be written, or undefined. */
export function takeFreeKey(
  table: ProjectDataTable,
  row: ProjectDataRow,
  takenReason: (row: ProjectDataRow) => string | undefined,
): string | undefined {
  const reason = takenReason(row);
  // A Session's key is told apart by finalize alone, which does not know an address yet.
  if (reason === undefined || table === "sessions" || typeof row.idempotency_key !== "string") return reason;
  row.idempotency_key = recordKeyOf(String(row.id));
  return takenReason(row);
}
