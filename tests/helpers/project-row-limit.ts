import { DatabaseSync } from "node:sqlite";
import { isStampColumn } from "./stamp-invariant.js";

/** The row limit the mocked tests run with, in place of the product's 200,000. */
export const TEST_ROW_LIMIT = 40;

/** Copies one row of `table` under new ids; `where` picks the row to copy. */
export function addSyntheticRows(
  databasePath: string,
  table: "sessions" | "work_events",
  where: string,
  count: number,
): void {
  const db = new DatabaseSync(databasePath);
  try {
    const template = db.prepare(`SELECT * FROM ${table} WHERE ${where} LIMIT 1`).get() as Record<
      string,
      string | number | null
    >;
    const columns = Object.keys(template).filter((column) => !isStampColumn(column));
    const statement = db.prepare(
      `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    );
    for (let index = 0; index < count; index += 1) {
      const id = `${table}-extra-${template.id}-${index}`;
      const row: Record<string, string | number | null> = { ...template, id };
      if (table === "sessions") row.idempotency_key = id;
      statement.run(...columns.map((column) => row[column] ?? null));
    }
  } finally {
    db.close();
  }
}
