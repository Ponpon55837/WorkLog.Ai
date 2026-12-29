import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  FIRST_INSTANT,
  instantRecognizerSql,
  LAST_INSTANT,
  parseInstant,
  readInstant,
} from "../../packages/core/src/index.js";

/** Gate B5's corpus: the years at the range's ends, offsets that cross a year, 1 to 9 fraction digits, impossible fields. */
const INSTANT_CORPUS: readonly string[] = [
  "0000-01-01T00:00:00.000Z",
  "0000-01-01T00:00:00+01:00",
  "0000-01-01T00:30:00-01:00",
  "0000-02-29T00:00:00Z",
  "0000-12-31T23:59:59.999Z",
  "0001-01-01T00:00:00.000Z",
  "0050-06-15T00:00:00.000Z",
  "0099-12-31T23:00:00-01:00",
  "0100-02-29T00:00:00Z",
  "1900-02-29T00:00:00Z",
  "2000-02-29T00:00:00Z",
  "2024-02-29T00:00:00.5Z",
  "2026-02-29T00:00:00Z",
  "2026-02-30T00:00:00Z",
  "2026-04-31T00:00:00Z",
  "2026-13-01T00:00:00Z",
  "2026-00-01T00:00:00Z",
  "2026-01-00T00:00:00Z",
  "2026-01-01T24:00:00Z",
  "2026-01-01T00:60:00Z",
  "2026-01-01T00:00:60Z",
  "2026-01-01T00:00Z",
  "2026-01-01T00:00+08:00",
  "2026-01-01t00:00:00z",
  "2026-01-01T00:00:00z",
  "2026-01-01T00:00:00",
  "2026-01-01T00:00:00+0100",
  "2026-01-01T00:00:00+01",
  "2026-01-01T00:00:00+23:59",
  "2026-01-01T00:00:00-23:59",
  "2026-01-01T00:00:00+24:00",
  "2026-01-01T00:00:00+08:60",
  "2026-01-01T00:00:00.Z",
  "2026-01-01T00:00:00.1Z",
  "2026-01-01T00:00:00.12Z",
  "2026-01-01T00:00:00.123Z",
  "2026-01-01T00:00:00.1239Z",
  "2026-01-01T00:00:00.12399Z",
  "2026-01-01T00:00:00.123999Z",
  "2026-01-01T00:00:00.1239999Z",
  "2026-01-01T00:00:00.12399999Z",
  "2026-01-01T00:00:00.999999999Z",
  "2026-12-31T23:59:59.9996Z",
  "2026-12-31T23:59:59.9996-01:00",
  "9999-12-31T23:59:59.999Z",
  "9999-12-31T23:59:59-01:00",
  "-000001-12-31T23:00:00.000Z",
  "-000001-12-31T22:59:59.999Z",
  "-000002-06-01T00:00:00.000Z",
  "-000000-01-01T00:00:00.000Z",
  "+010000-01-01T00:00:00.000Z",
  "+010000-01-01T00:00:00+23:59",
  "+275760-09-13T00:00:00.000Z",
  "+999999-12-31T23:59:59.999Z",
  "10000-01-01T00:00:00.000Z",
  "2026-1-01T00:00:00Z",
  " 2026-01-01T00:00:00Z",
  "2026-01-01T00:00:00Z ",
  "2026-01-01 00:00:00Z",
  "yesterday",
  "",
];

/** Every canonical value the corpus produces, so the recognizer is also checked on texts that are canonical. */
const CANONICAL_CORPUS = [
  ...new Set(INSTANT_CORPUS.flatMap((text) => parseInstant(text) ?? [])),
  FIRST_INSTANT,
  LAST_INSTANT,
];

/** A small deterministic generator, so a failure names a reproducible text. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

const FIRST_MS = Date.parse(FIRST_INSTANT);
const LAST_MS = Date.parse(LAST_INSTANT);

interface Fields {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second?: number;
  fraction?: string;
  offset?: { sign: "+" | "-"; hour: number; minute: number };
  expanded: boolean;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, "0");
}

function textOf(fields: Fields): string {
  const year =
    !fields.expanded && fields.year >= 0 && fields.year <= 9999
      ? pad(fields.year, 4)
      : `${fields.year < 0 ? "-" : "+"}${pad(Math.abs(fields.year), 6)}`;
  const seconds =
    fields.second === undefined ? "" : `:${pad(fields.second, 2)}${fields.fraction ? `.${fields.fraction}` : ""}`;
  const zone = fields.offset
    ? `${fields.offset.sign}${pad(fields.offset.hour, 2)}:${pad(fields.offset.minute, 2)}`
    : "Z";
  return `${year}-${pad(fields.month, 2)}-${pad(fields.day, 2)}T${pad(fields.hour, 2)}:${pad(fields.minute, 2)}${seconds}${zone}`;
}

/** The oracle: JavaScript's own calendar (`Date`), field by field, independent of `readInstant`'s arithmetic. */
function expected(fields: Fields): ReturnType<typeof readInstant> {
  const second = fields.second ?? 0;
  const offset = fields.offset ?? { sign: "+", hour: 0, minute: 0 };
  const date = new Date(0);
  date.setUTCFullYear(fields.year, fields.month - 1, fields.day);
  date.setUTCHours(fields.hour, fields.minute, second, Number((fields.fraction ?? "").slice(0, 3).padEnd(3, "0")));
  const onCalendar =
    date.getUTCFullYear() === fields.year &&
    date.getUTCMonth() === fields.month - 1 &&
    date.getUTCDate() === fields.day &&
    fields.hour <= 23 &&
    fields.minute <= 59 &&
    second <= 59 &&
    offset.hour <= 23 &&
    offset.minute <= 59 &&
    !(fields.year === 0 && fields.expanded && textOf(fields).startsWith("-"));
  if (!onCalendar) return { kind: "unreadable" };
  const ms = date.getTime() - (offset.sign === "-" ? -1 : 1) * (offset.hour * 60 + offset.minute) * 60_000;
  const exact = new Date(ms).toISOString();
  if (ms < FIRST_MS) return { kind: "outside", side: "before", exact };
  if (ms > LAST_MS) return { kind: "outside", side: "after", exact };
  return { kind: "instant", value: exact };
}

function randomFields(next: () => number): Fields {
  const pick = (low: number, high: number) => low + Math.floor(next() * (high - low + 1));
  const edge = next();
  const year =
    edge < 0.15
      ? pick(-2, 1)
      : edge < 0.3
        ? pick(9998, 10_001)
        : edge < 0.4
          ? pick(-200_000, 200_000)
          : pick(-5000, 12_000);
  const withSeconds = next() < 0.8;
  const fractionDigits = withSeconds && next() < 0.6 ? pick(1, 9) : 0;
  return {
    year,
    month: next() < 0.05 ? pick(0, 13) : pick(1, 12),
    day: next() < 0.15 ? pick(28, 32) : pick(1, 28),
    hour: next() < 0.05 ? 24 : pick(0, 23),
    minute: next() < 0.03 ? 60 : pick(0, 59),
    ...(withSeconds ? { second: next() < 0.03 ? 60 : pick(0, 59) } : {}),
    ...(fractionDigits > 0
      ? { fraction: Array.from({ length: fractionDigits }, () => String(pick(0, 9))).join("") }
      : {}),
    ...(next() < 0.6
      ? {
          offset: {
            sign: next() < 0.5 ? ("+" as const) : ("-" as const),
            hour: next() < 0.03 ? 24 : pick(0, 23),
            minute: next() < 0.03 ? 60 : pick(0, 59),
          },
        }
      : {}),
    expanded: year >= 0 && year <= 9999 && next() < 0.05,
  };
}

describe("readInstant", () => {
  it("writes an instant with its zone as UTC with milliseconds, and refuses a text without a zone", () => {
    expect(readInstant("2026-10-06T17:00:00+08:00")).toEqual({ kind: "instant", value: "2026-10-06T09:00:00.000Z" });
    expect(parseInstant("2026-10-06T16:00+08:00")).toBe("2026-10-06T08:00:00.000Z");
    expect(parseInstant("2026-10-06T09:00:00.000Z")).toBe("2026-10-06T09:00:00.000Z");
    expect(parseInstant("2026-10-06T09:00:00.1239-01:30")).toBe("2026-10-06T10:30:00.123Z");
    expect(readInstant("2026-10-06T09:00:00")).toEqual({ kind: "unreadable" });
    expect(readInstant("yesterday")).toEqual({ kind: "unreadable" });
    expect(readInstant("")).toEqual({ kind: "unreadable" });
  });

  it("takes years 0000 to 0099 as written", () => {
    expect(parseInstant("0050-06-15T00:00:00.000Z")).toBe("0050-06-15T00:00:00.000Z");
    expect(parseInstant("0000-02-29T12:00:00Z")).toBe("0000-02-29T12:00:00.000Z");
    expect(parseInstant("0099-12-31T23:00:00-01:00")).toBe("0100-01-01T00:00:00.000Z");
  });

  it("has one spelling as long as the stored one, and gives every spelling the instant JavaScript gives it", () => {
    const fractions = [undefined, "", ...Array.from({ length: 9 }, (_, digits) => "123987654".slice(0, digits + 1))];
    const offsets = [undefined, { sign: "+", hour: 8, minute: 30 }, { sign: "-", hour: 23, minute: 59 }] as const;
    const storedLength = new Set<string>();
    for (const [year, expanded] of [
      [2024, false],
      [2024, true],
      [-1, true],
      [10_000, true],
    ] as const)
      for (const day of [28, 29, 30])
        for (const fraction of fractions)
          for (const offset of offsets) {
            const time = fraction === undefined ? {} : { second: 7, fraction };
            const fields = { year, month: 2, day, hour: 5, minute: 6, ...time, ...(offset && { offset }), expanded };
            const text = textOf(fields);
            expect(readInstant(text), text).toEqual(expected(fields));
            if (text.length === FIRST_INSTANT.length) storedLength.add(text);
          }
    expect([...storedLength]).toEqual(["28", "29", "30"].map((day) => `2024-02-${day}T05:06:07.123Z`));
  });

  it("checks every field against the calendar", () => {
    for (const text of [
      "2026-02-29T00:00:00Z",
      "1900-02-29T00:00:00Z",
      "2026-02-30T00:00:00Z",
      "2026-04-31T00:00:00Z",
      "2026-13-01T00:00:00Z",
      "2026-00-01T00:00:00Z",
      "2026-01-00T00:00:00Z",
      "2026-01-01T24:00:00Z",
      "2026-01-01T00:60:00Z",
      "2026-01-01T00:00:60Z",
      "2026-01-01T00:00:00+24:00",
      "2026-01-01T00:00:00+08:60",
      "-000000-01-01T00:00:00.000Z",
    ])
      expect(readInstant(text), text).toEqual({ kind: "unreadable" });
    expect(parseInstant("2000-02-29T00:00:00Z")).toBe("2000-02-29T00:00:00.000Z");
  });

  it("drops digits past the millisecond, so a value never moves into the next second, day or year", () => {
    expect(parseInstant("2026-01-01T00:00:00.1239Z")).toBe("2026-01-01T00:00:00.123Z");
    expect(parseInstant("2026-12-31T23:59:59.999999999Z")).toBe("2026-12-31T23:59:59.999Z");
    expect(parseInstant("9999-12-31T23:59:59.9999Z")).toBe(LAST_INSTANT);
    expect(parseInstant("2026-01-01T00:00:00.5Z")).toBe("2026-01-01T00:00:00.500Z");
  });

  it("reads an instant outside years 0000 to 9999 exactly and never moves it into the range (B18, r7n)", () => {
    // What 1.7.9 stored for `0000-01-01T00:00:00+01:00`.
    expect(readInstant("0000-01-01T00:00:00+01:00")).toEqual({
      kind: "outside",
      side: "before",
      exact: "-000001-12-31T23:00:00.000Z",
    });
    expect(readInstant("-000001-12-31T23:00:00.000Z")).toEqual({
      kind: "outside",
      side: "before",
      exact: "-000001-12-31T23:00:00.000Z",
    });
    expect(readInstant("0000-01-01T00:00:00+00:01")).toMatchObject({ kind: "outside", side: "before" });
    expect(readInstant("0000-01-01T00:00:00+23:59")).toMatchObject({ kind: "outside", side: "before" });
    expect(readInstant("9999-12-31T23:59:59-14:00")).toEqual({
      kind: "outside",
      side: "after",
      exact: "+010000-01-01T13:59:59.000Z",
    });
    expect(readInstant("9999-12-31T23:59:59.999-00:01")).toMatchObject({ kind: "outside", side: "after" });
    expect(readInstant("-271821-04-20T00:00:00.000Z")).toMatchObject({ kind: "outside", side: "before" });
    expect(readInstant("-004713-11-24T12:00:00.000Z")).toMatchObject({ kind: "outside", side: "before" });
    // The range's ends, and an expanded year whose offset brings it inside, are instants.
    expect(parseInstant("0000-01-01T00:00:00Z")).toBe(FIRST_INSTANT);
    expect(parseInstant("0000-01-01T23:59:59.999+23:59")).toBe("0000-01-01T00:00:59.999Z");
    expect(parseInstant("+010000-01-01T00:00:00+23:59")).toBe("9999-12-31T00:01:00.000Z");
    expect(parseInstant("+002026-01-01T00:00:00.000Z")).toBe("2026-01-01T00:00:00.000Z");
  });

  it("B18: agrees in class and value with JavaScript's calendar on 60,000 random texts", () => {
    const next = random(0x6b32);
    const counts = { instant: 0, outside: 0, unreadable: 0 };
    for (let index = 0; index < 60_000; index += 1) {
      const fields = randomFields(next);
      const text = textOf(fields);
      const read = readInstant(text);
      expect(read, text).toEqual(expected(fields));
      counts[read.kind] += 1;
    }
    // Each class is exercised in volume.
    expect(Math.min(counts.instant, counts.outside, counts.unreadable)).toBeGreaterThan(5_000);
  });

  it("B33: distinct instants read as instants give distinct texts in their own order, and each is its own reading", () => {
    const next = random(0xb33);
    for (let index = 0; index < 20_000; index += 1) {
      const a = FIRST_MS + Math.floor(next() * (LAST_MS - FIRST_MS + 1));
      const b = FIRST_MS + Math.floor(next() * (LAST_MS - FIRST_MS + 1));
      const left = readInstant(new Date(a).toISOString());
      const right = readInstant(new Date(b).toISOString());
      expect(left).toEqual({ kind: "instant", value: new Date(a).toISOString() });
      expect(right).toEqual({ kind: "instant", value: new Date(b).toISOString() });
      if (left.kind !== "instant" || right.kind !== "instant") continue;
      expect(Math.sign(left.value.localeCompare(right.value)), `${a} ${b}`).toBe(Math.sign(a - b));
      // The same instants written with an offset read as the same values.
      expect(parseInstant(textOf({ ...fieldsAt(a, 330) }))).toBe(left.value);
    }
  });

  // Gate B5 (r7 part): every returned value is its own reading, and text order is the instants' order.
  it("gives every value it returns back unchanged, and text order is time order", () => {
    const values = INSTANT_CORPUS.flatMap((text) => parseInstant(text) ?? []);
    for (const value of values) {
      expect(parseInstant(value)).toBe(value);
      expect(value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    }
    const byText = [...values].sort();
    const byTime = [...values].sort((left, right) => Date.parse(left) - Date.parse(right));
    expect(byText).toEqual(byTime);
  });
});

/** The fields of the instant `ms` written in a zone `offsetMinutes` east of UTC. */
function fieldsAt(ms: number, offsetMinutes: number): Fields {
  const local = new Date(ms + offsetMinutes * 60_000);
  return {
    year: local.getUTCFullYear(),
    month: local.getUTCMonth() + 1,
    day: local.getUTCDate(),
    hour: local.getUTCHours(),
    minute: local.getUTCMinutes(),
    second: local.getUTCSeconds(),
    fraction: pad(local.getUTCMilliseconds(), 3),
    offset: { sign: "+", hour: Math.floor(offsetMinutes / 60), minute: offsetMinutes % 60 },
    expanded: false,
  };
}

describe("the stored-instant recognizer (SQL)", () => {
  function recognized(db: DatabaseSync, value: unknown): boolean {
    // The expression names its operand many times; one named parameter binds them all.
    const row = db.prepare(`SELECT ${instantRecognizerSql("$x")} AS ok`).get({ x: value as string }) as { ok: number };
    return row.ok === 1;
  }

  // Gate B5: the SQL recognizer and the core parser agree on the corpus and on random texts (also B18).
  it("B18: is true exactly when readInstant(x) gives x back, on the corpus, random texts and their values", () => {
    const db = new DatabaseSync(":memory:");
    try {
      const next = random(0x5e1);
      const random_ = Array.from({ length: 20_000 }, () => textOf(randomFields(next)));
      const texts = [
        ...INSTANT_CORPUS,
        ...CANONICAL_CORPUS,
        ...random_,
        ...random_.flatMap((t) => parseInstant(t) ?? []),
      ];
      for (const text of texts) expect(recognized(db, text), text).toBe(parseInstant(text) === text);
    } finally {
      db.close();
    }
  });

  it("B18: refuses a NUL tail, wide characters of the same length, and values that are not text", () => {
    const db = new DatabaseSync(":memory:");
    try {
      expect(recognized(db, "2026-01-01T00:00:00.000Z")).toBe(true);
      expect(recognized(db, "2026-01-01T00:00:00.000Z\0")).toBe(false);
      expect(recognized(db, "2026-01-01T00:00:00.000Z\0junk")).toBe(false);
      expect(recognized(db, "2026-01-01T00:00:00.00０Z")).toBe(false);
      expect(recognized(db, 20_260_101)).toBe(false);
      expect(recognized(db, new TextEncoder().encode("2026-01-01T00:00:00.000Z"))).toBe(false);
      expect(recognized(db, null)).toBe(false);
      // The day's bound follows the month and the leap rule.
      expect(recognized(db, "2000-02-29T00:00:00.000Z")).toBe(true);
      expect(recognized(db, "1900-02-29T00:00:00.000Z")).toBe(false);
      expect(recognized(db, "0000-02-29T00:00:00.000Z")).toBe(true);
      expect(recognized(db, "2026-04-31T00:00:00.000Z")).toBe(false);
    } finally {
      db.close();
    }
  });

  it("uses no SQLite date function, so every SQLite build reads it alike", () => {
    expect(instantRecognizerSql("x")).not.toMatch(/strftime|julianday|datetime|date\(|time\(/i);
  });
});
