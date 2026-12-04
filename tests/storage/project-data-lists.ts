// Closed lists the project-data tests share; each entry carries its reason.

/**
 * Project-data tables that keep rows naming data a permanent project deletion removes. Closed list, each with its
 * reason; `tests/storage/project-deletion.test.ts` scans every other project-data table for removed IDs.
 */
export const KEEPS_ROWS_NAMING_REMOVED_DATA: Record<string, string> = {
  report_summary_replacements:
    "a record is a fact about its own group: a global group's record keeps the ID of a version the deletion removed, and the version is passed through when the group's current version is read",
};
