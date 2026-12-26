/**
 * The one function from text to a stored instant. Every path that stores a time (the write boundary, import, the upgrade
 * of migration 57, the handoff importer) and the cursor's `timestamp` kind call it, so the same text gives the same value
 * whichever way it arrives.
 *
 * Input: an ISO 8601 time with its zone. A four-digit year, or JavaScript's expanded form `±YYYYYY` (what `toISOString`
 * writes for an instant before year 0000 or after 9999), then month, day, hour and minute, optional seconds and fraction,
 * and a zone (`Z` or `±HH:MM`, up to `±23:59`). Every field is checked against the calendar: no 30 February, hour 24 or
 * second 60, which a lenient parser would roll over into another instant. A text without a zone is not an instant
 * (JavaScript would read it in the local zone, SQLite in UTC).
 *
 * The domain is the UTC instants of years 0000 to 9999, stored as `YYYY-MM-DDTHH:mm:ss.SSSZ` (`INSTANT_LAYOUT`), so text
 * order is time order. Digits past the millisecond are dropped (never rounded, so a value cannot move into the next
 * second, day or year). An instant outside the domain is never moved into it: it is read exactly and answered as
 * `outside`, which every caller refuses. 1.7 stored such values for local year 0000 with a positive offset.
 */

/** The stored form of an instant, one letter per field: the fraction has its own letter so its width is its own. */
export const INSTANT_LAYOUT = "YYYY-MM-DDTHH:mm:ss.SSSZ";
export const FIRST_INSTANT = "0000-01-01T00:00:00.000Z";
export const LAST_INSTANT = "9999-12-31T23:59:59.999Z";

/** What a text denotes: an instant of the domain, a valid instant outside it (read exactly), or no instant at all. */
export type InstantReading =
  | { kind: "instant"; value: string }
  | { kind: "outside"; side: "before" | "after"; exact: string }
  | { kind: "unreadable" };

const INSTANT =
  /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;
const DAY_MS = 86_400_000n;
const FIRST_MS = BigInt(Date.parse(FIRST_INSTANT));
const LAST_MS = BigInt(Date.parse(LAST_INSTANT));

/**
 * The calendar fields of the layout, with their bounds as text (the shape fixes width and digits, so text bounds are
 * number bounds). The day's upper bound depends on the month and year and is written separately.
 */
const BOUNDED_FIELDS: ReadonlyArray<readonly [letter: string, lowest: string, highest: string]> = [
  ["M", "01", "12"],
  ["H", "00", "23"],
  ["m", "00", "59"],
  ["s", "00", "59"],
];
const DIGIT_LETTERS = "YMDHmsS";

function isLeapYear(year: number): boolean {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year: number, month: number): number {
  return month === 2 && isLeapYear(year) ? 29 : MONTH_DAYS[month - 1]!;
}

function floorDiv(value: bigint, divisor: bigint): bigint {
  const quotient = value / divisor;
  return quotient * divisor > value ? quotient - 1n : quotient;
}

/** Days from 1970-01-01 to a proleptic Gregorian date, for any year (H. Hinnant's `days_from_civil`). */
function daysFromCivil(year: bigint, month: bigint, day: bigint): bigint {
  const shifted = month <= 2n ? year - 1n : year;
  const era = floorDiv(shifted, 400n);
  const yearOfEra = shifted - era * 400n;
  const dayOfYear = (153n * (month + (month > 2n ? -3n : 9n)) + 2n) / 5n + day - 1n;
  const dayOfEra = yearOfEra * 365n + yearOfEra / 4n - yearOfEra / 100n + dayOfYear;
  return era * 146_097n + dayOfEra - 719_468n;
}

/** The date of a day count from 1970-01-01, for any day (H. Hinnant's `civil_from_days`). */
function civilFromDays(days: bigint): [year: bigint, month: bigint, day: bigint] {
  const shifted = days + 719_468n;
  const era = floorDiv(shifted, 146_097n);
  const dayOfEra = shifted - era * 146_097n;
  const yearOfEra = (dayOfEra - dayOfEra / 1460n + dayOfEra / 36_524n - dayOfEra / 146_096n) / 365n;
  const dayOfYear = dayOfEra - (365n * yearOfEra + yearOfEra / 4n - yearOfEra / 100n);
  const monthIndex = (5n * dayOfYear + 2n) / 153n;
  const day = dayOfYear - (153n * monthIndex + 2n) / 5n + 1n;
  const month = monthIndex < 10n ? monthIndex + 3n : monthIndex - 9n;
  return [yearOfEra + era * 400n + (month <= 2n ? 1n : 0n), month, day];
}

/** An instant as ISO text, in the expanded form `±YYYYYY` outside years 0000 to 9999 (as `toISOString` writes it). */
function isoText(ms: bigint): string {
  const days = floorDiv(ms, DAY_MS);
  const rest = ms - days * DAY_MS;
  const [year, month, day] = civilFromDays(days);
  const pad = (value: bigint, width: number) => String(value).padStart(width, "0");
  const yearText =
    year >= 0n && year <= 9999n ? pad(year, 4) : `${year < 0n ? "-" : "+"}${pad(year < 0n ? -year : year, 6)}`;
  return (
    `${yearText}-${pad(month, 2)}-${pad(day, 2)}T${pad(rest / 3_600_000n, 2)}:${pad((rest / 60_000n) % 60n, 2)}:` +
    `${pad((rest / 1000n) % 60n, 2)}.${pad(rest % 1000n, 3)}Z`
  );
}

/** What `text` denotes. Never an instant other than the one written: outside the domain it says so. */
export function readInstant(text: string): InstantReading {
  const parts = INSTANT.exec(text);
  // Year zero has no sign in the expanded form; JavaScript refuses `-000000` too.
  if (!parts || parts[1] === "-000000") return { kind: "unreadable" };
  const [
    ,
    yearText,
    month,
    day,
    hour,
    minute,
    second = "0",
    fraction = "",
    sign,
    offsetHour = "0",
    offsetMinute = "0",
  ] = parts;
  const year = Number(yearText);
  const fields = { month: Number(month), day: Number(day), hour: Number(hour), minute: Number(minute) };
  if (
    fields.month < 1 ||
    fields.month > 12 ||
    fields.day < 1 ||
    fields.day > daysInMonth(year, fields.month) ||
    fields.hour > 23 ||
    fields.minute > 59 ||
    Number(second) > 59 ||
    Number(offsetHour) > 23 ||
    Number(offsetMinute) > 59
  ) {
    return { kind: "unreadable" };
  }
  // The pattern admits one spelling of this length, the stored one, and a text already in it is its own instant.
  if (text.length === INSTANT_LAYOUT.length) return { kind: "instant", value: text };
  const offsetMinutes = (sign === "-" ? -1 : 1) * (Number(offsetHour) * 60 + Number(offsetMinute));
  const ms =
    daysFromCivil(BigInt(year), BigInt(fields.month), BigInt(fields.day)) * DAY_MS +
    BigInt(
      fields.hour * 3_600_000 +
        fields.minute * 60_000 +
        Number(second) * 1000 +
        Number(fraction.slice(0, 3).padEnd(3, "0")) -
        offsetMinutes * 60_000,
    );
  if (ms < FIRST_MS) return { kind: "outside", side: "before", exact: isoText(ms) };
  if (ms > LAST_MS) return { kind: "outside", side: "after", exact: isoText(ms) };
  return { kind: "instant", value: isoText(ms) };
}

/** The stored value of `text`: its instant when it denotes one inside the domain, otherwise undefined. */
export function parseInstant(text: string): string | undefined {
  const reading = readInstant(text);
  return reading.kind === "instant" ? reading.value : undefined;
}

/**
 * SQL that is true exactly when `x` (an SQL expression) holds a stored instant: text in `INSTANT_LAYOUT` with every field
 * on the calendar. Generated from the layout and its field table, with no date function (they differ between SQLite
 * builds). The byte-length term refuses what `GLOB` alone lets through, such as a NUL tail. A test proves it equal to
 * `parseInstant(x) === x`.
 */
export function instantRecognizerSql(x: string): string {
  const field = (letter: string) =>
    `substr(${x}, ${INSTANT_LAYOUT.indexOf(letter) + 1}, ${INSTANT_LAYOUT.lastIndexOf(letter) - INSTANT_LAYOUT.indexOf(letter) + 1})`;
  const year = `CAST(${field("Y")} AS INTEGER)`;
  const lastDay =
    `CASE ${field("M")} WHEN '02' THEN CASE WHEN ${year} % 4 = 0 AND (${year} % 100 <> 0 OR ${year} % 400 = 0) ` +
    `THEN '29' ELSE '28' END WHEN '04' THEN '30' WHEN '06' THEN '30' WHEN '09' THEN '30' WHEN '11' THEN '30' ELSE '31' END`;
  const shape = [...INSTANT_LAYOUT].map((letter) => (DIGIT_LETTERS.includes(letter) ? "[0-9]" : letter)).join("");
  return (
    `(typeof(${x}) = 'text' AND ${x} GLOB '${shape}' AND length(CAST(${x} AS BLOB)) = ${INSTANT_LAYOUT.length} AND ` +
    BOUNDED_FIELDS.map(([letter, lowest, highest]) => `${field(letter)} BETWEEN '${lowest}' AND '${highest}'`).join(
      " AND ",
    ) +
    ` AND ${field("D")} BETWEEN '01' AND ${lastDay})`
  );
}
