// An imported row is skipped unread only where no column of it differs from the stored one (#659).
import { describe, expect, it } from "vitest";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { isSameRow } from "../../packages/storage/src/project-data-row-verdict.js";

const TABLES = Object.keys(projectDataExportTableColumns) as Array<keyof typeof projectDataExportTableColumns>;

describe("two copies of one row", () => {
  it.each(TABLES)("are the same only where every column a file carries is: %s", (table) => {
    const columns = projectDataExportTableColumns[table];
    const stored = Object.fromEntries(columns.map((column) => [column, "stored"]));

    expect(isSameRow(table, stored, { ...stored })).toBe(true);
    for (const column of columns) {
      expect(isSameRow(table, stored, { ...stored, [column]: "other" }), column).toBe(false);
      expect(isSameRow(table, stored, { ...stored, [column]: null }), column).toBe(false);
    }
  });

  it("are the same where one leaves out a column the other holds as null", () => {
    const [first, ...rest] = projectDataExportTableColumns.sessions;
    const stored = Object.fromEntries(rest.map((column) => [column, null]));

    expect(isSameRow("sessions", { ...stored, [first!]: "id" }, { [first!]: "id" })).toBe(true);
  });
});
