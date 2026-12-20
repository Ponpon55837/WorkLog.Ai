import { describe, expect, it } from "vitest";
import {
  BOUNDED_MESSAGE_UNITS,
  storedTimeFindingLine,
  TIME_COLUMN_LIST,
  TIME_JSON_FIELDS,
  timeJsonFieldColumn,
  type TimeColumn,
} from "../../packages/core/src/index.js";
import { ProjectDataTimeFindings } from "../../packages/schema/src/index.js";

// #659 R L-3 (red team M2): an import refusal for stored times is a summary whose size does not follow the file's.
// One line per group of a column and a kind, at most 10 lines, the groups after them named by column and counted, in
// the order of the column lists. A group of one value reads as the upgrade's line for it.
const COLUMNS: readonly TimeColumn[] = [...TIME_COLUMN_LIST, ...TIME_JSON_FIELDS.map(timeJsonFieldColumn)];
const nameOf = (column: TimeColumn) => `${column.table}.${column.column}`;
const outside = (digits: number) => `+275760-09-13T00:00:00.${"9".repeat(digits)}Z`;
const column = (index: number): TimeColumn => COLUMNS[index]!;

function messageOf(adds: ReadonlyArray<readonly [TimeColumn, unknown]>): string {
  const times = new ProjectDataTimeFindings();
  for (const [target, value] of adds) times.add(target, value);
  return times.issue()?.message ?? "";
}
const lines = (message: string) => message.split("\n");
// Header, one line per group listed, the line naming the rest (when there is one), the guidance.
const lineCount = (groups: number) => 2 + Math.min(groups, 10) + (groups > 10 ? 1 : 0);

describe("the stored-time refusal of an import", () => {
  it("is no refusal when no value is refused", () => {
    expect(new ProjectDataTimeFindings().issue()).toBeUndefined();
    expect(new ProjectDataTimeFindings().add(column(0), "2026-01-01T00:00:00.000Z")).toBe(false);
  });

  it("reads a group of one value as the upgrade's line for it", () => {
    const message = messageOf([[column(0), "last tuesday"]]);
    const finding = {
      kind: "unreadable" as const,
      table: column(0).table,
      column: column(0).column,
      value: "last tuesday",
      count: 1,
    };
    expect(lines(message)).toHaveLength(lineCount(1));
    expect(lines(message)[0]).toBe(
      "1 stored time value(s) in the file are not valid times for this version; nothing was imported:",
    );
    expect(lines(message)[1]).toBe(storedTimeFindingLine(finding));
    expect(lines(message)[1]).toContain(`${nameOf(column(0))} "last tuesday" ×1 — unreadable: not a time`);
  });

  it("counts the other values of a group of several, with the rows they are in", () => {
    const message = messageOf([
      [column(0), "first"],
      [column(0), "first"],
      [column(0), "second"],
      [column(0), "third"],
      [column(0), "third"],
      [column(0), "third"],
    ]);
    expect(lines(message)[0]).toMatch(/^6 stored time value\(s\)/);
    expect(lines(message)).toHaveLength(lineCount(1));
    expect(lines(message)[1]).toBe(
      `  ${nameOf(column(0))} "first" ×2 and 2 other value(s) in 4 row(s) — unreadable: not a time`,
    );
  });

  it("keeps the two kinds of one column apart", () => {
    const message = messageOf([
      [column(0), "bad"],
      [column(0), outside(3)],
      [column(0), "worse"],
    ]);
    expect(lines(message)).toHaveLength(lineCount(2));
    expect(lines(message)[1]).toContain(`${nameOf(column(0))} "${outside(3)}" ×1 — outside:after`);
    expect(lines(message)[2]).toContain(`${nameOf(column(0))} "bad" ×1 and 1 other value(s) in 1 row(s) — unreadable`);
  });

  it("quotes at most 64 units of a value, whatever the value and the number of values", () => {
    const longValues = [1, 2, 3].map((index) => `${index}${"x".repeat(100_000)}`);
    const manyValues = Array.from(
      { length: 2_000 },
      (_, index) => `${"y".repeat(46)}${String(index).padStart(4, "0")}`,
    );
    const small = messageOf([1, 2, 3].map((index) => [column(0), `v${index}`] as const));
    const long = messageOf(longValues.map((value) => [column(0), value] as const));
    const many = messageOf(manyValues.map((value) => [column(0), value] as const));
    expect(lines(long)).toHaveLength(lineCount(1));
    expect(long).toContain(`"1${"x".repeat(63)}…"`);
    expect(long).not.toContain("x".repeat(64));
    // The size of the quoted value differs, and nothing else: the red team's 300,405 and 219,127 units.
    expect(long.length - small.length).toBe(65 - "v1".length);
    expect(long.length).toBeLessThan(500);
    expect(many.length).toBeLessThan(500);
  });

  it("lists 1, 10 and 11 groups, then names the rest by column (boundary table)", () => {
    const groups = (count: number) => messageOf(COLUMNS.slice(0, count).map((target) => [target, "bad"] as const));
    for (const count of [1, 5, 10, 11, 21]) expect(lines(groups(count)), String(count)).toHaveLength(lineCount(count));
    expect(lines(groups(10)).at(-2)).toContain(nameOf(column(9)));
    expect(lines(groups(11)).at(-2)).toBe(`  and 1 more group(s) in: ${nameOf(column(10))}`);
    const names = COLUMNS.slice(10, 21).map(nameOf);
    expect(lines(groups(21)).at(-2)).toBe(
      `  and 11 more group(s) in: ${names.slice(0, 10).join(", ")} and 1 more column(s)`,
    );
  });

  it("words a file the same whatever order its tables and rows come in", () => {
    const adds = COLUMNS.slice(0, 25).flatMap((target) => [[target, "bad"] as const, [target, outside(2)] as const]);
    const forward = messageOf(adds);
    const byTable = [...adds].sort((a, b) => b[0].table.localeCompare(a[0].table));
    expect(messageOf(byTable)).toBe(forward);
    // The groups are in the order of the column lists, an `outside` group before the `unreadable` one of its column.
    expect(lines(forward)[1]).toContain(`${nameOf(column(0))} "${outside(2)}"`);
    expect(lines(forward)[2]).toContain(`${nameOf(column(0))} "bad"`);
  });

  it("holds for the values a JSON column carries: numbers, booleans, objects and a 100,000-element array", () => {
    const json = column(COLUMNS.length - 1);
    expect(json.column).toContain("[]");
    const message = messageOf([
      [json, 5],
      [json, true],
      [json, { a: 1 }],
      [json, Array.from({ length: 100_000 }, (_, index) => index)],
    ]);
    expect(lines(message)).toHaveLength(lineCount(1));
    expect(message.length).toBeLessThan(600);
  });

  it("is at most the size the column lists allow, with every column in both kinds and the worst values", () => {
    const worst = COLUMNS.flatMap((target) => [
      [target, '"'.repeat(100_000)] as const,
      [target, outside(50_000)] as const,
    ]);
    const message = messageOf(worst);
    expect(COLUMNS.length).toBeGreaterThanOrEqual(80);
    expect(lines(message)).toHaveLength(lineCount(COLUMNS.length * 2));
    // The bound, from the lists: the longest column name, a quoted value of at most 65 units (an escape is two), the
    // counts at their widest (a file is at most 256 MiB, nine digits), the longest meaning, the lines after the ones listed.
    const longestName = Math.max(...COLUMNS.map((target) => nameOf(target).length));
    const meaning = (kind: "outside" | "unreadable") =>
      storedTimeFindingLine({
        kind,
        side: "before",
        exact: "-271821-04-20T00:00:00.000Z",
        table: "",
        column: "",
        value: "",
        count: 0,
      }).split(" — ")[1]!.length;
    const nine = "9".repeat(9);
    const line =
      2 +
      longestName +
      1 +
      (2 * 65 + 2) +
      ` ×${nine} and ${nine} other value(s) in ${nine} row(s) — `.length +
      Math.max(meaning("outside"), meaning("unreadable"));
    const header = lines(message)[0]!.length + 12;
    const rest = `  and ${COLUMNS.length * 2} more group(s) in: ${COLUMNS.slice(0, 10)
      .map(() => "x".repeat(longestName))
      .join(", ")} and ${COLUMNS.length} more column(s)`.length;
    const bound = header + 10 * line + rest + lines(message).at(-1)!.length + 13;
    for (const text of lines(message).slice(1, 11)) expect(text.length).toBeLessThanOrEqual(line);
    expect(message.length).toBeLessThanOrEqual(bound);
    // The structural limit never cuts a message the rules word: even their bound is under it.
    expect(bound).toBeLessThan(BOUNDED_MESSAGE_UNITS);
    // Not vacuous: the measured size is near it.
    expect(message.length).toBeGreaterThan(bound / 2);
  });
});
