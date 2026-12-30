/**
 * The two statuses of a Knowledge item. Its own is what a person or an Agent gave it. The stored one is what is shown:
 * archived too while a newer version is active, and `status_overridden` then says that nobody archived it.
 */
export interface StoredStatus {
  status: string;
  /** `status_overridden`: 0 or 1. */
  overridden: number;
}

export function ownStatus({ status, overridden }: StoredStatus): string {
  return overridden === 1 ? "active" : status;
}

/** `ownStatus` over a stored row; `row` is its alias with the dot. */
export const ownStatusSql = (row = ""): string =>
  `CASE WHEN ${row}status_overridden = 1 THEN 'active' ELSE ${row}status END`;
