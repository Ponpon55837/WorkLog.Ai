import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import type { ProjectDataRow } from "../../packages/core/src/index.js";
import { advancedAtSql, VERSION_TIME_FIELDS, versionRank } from "../../packages/storage/src/version-rank.js";
import { RANKED_TABLES } from "../helpers/version-rank.js";

const NOW = "2030-01-01T00:00:00.000Z";
const LATER = "2031-01-01T00:00:00.000Z";
const LAST = "9999-12-31T23:59:59.999Z";

function advance(table: (typeof RANKED_TABLES)[number], values: (string | null)[]): string {
  const db = new DatabaseSync(":memory:");
  const fields = VERSION_TIME_FIELDS[table]!;
  db.exec(`CREATE TABLE ${table} (${fields.join(" TEXT, ")} TEXT)`);
  db.prepare(`INSERT INTO ${table} VALUES (${fields.map(() => "?").join(", ")})`).run(...values);
  const row = db
    .prepare(`UPDATE ${table} SET ${fields[0]} = ${advancedAtSql(table)} RETURNING ${fields[0]} AS value`)
    .get(NOW) as { value: string };
  db.close();
  return row.value;
}

describe("the advanced version time", () => {
  it("covers the 18 portable tables that have a version time", () => {
    expect(RANKED_TABLES).toHaveLength(18);
  });

  it.each(RANKED_TABLES)("of %s is now, or one millisecond after the rank the row had", (table) => {
    const fields = VERSION_TIME_FIELDS[table]!;
    expect(
      advance(
        table,
        fields.map(() => null),
      ),
    ).toBe(NOW);
    fields.forEach((_, index) => {
      const values = fields.map((__, other) => (other === index ? LATER : null));
      const next = advance(table, values);
      expect(next).toBe("2031-01-01T00:00:00.001Z");
      const after: ProjectDataRow = Object.fromEntries(fields.map((field, other) => [field, values[other]!]));
      after[fields[0]!] = next;
      const before: ProjectDataRow = Object.fromEntries(fields.map((field, other) => [field, values[other]!]));
      expect(versionRank(table, after)!).toBeGreaterThan(versionRank(table, before)!);
    });
  });

  it("is one millisecond after a rank of this instant", () => {
    expect(advance("session_decisions", [NOW])).toBe("2030-01-01T00:00:00.001Z");
  });

  it.each(["session_decisions", "knowledge"] as const)(
    "fails the write of %s at the last representable time",
    (table) => {
      const values = VERSION_TIME_FIELDS[table]!.map(() => LAST);
      expect(() => advance(table, values)).toThrow(/integer overflow/);
    },
  );
});
