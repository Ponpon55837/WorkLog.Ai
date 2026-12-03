/**
 * The one function from text to a stored instant. Every path that stores a time a key or a range compares as text (the
 * write boundary, import, the upgrade of migration 55) and the cursor's `timestamp` kind call it, so the same text
 * gives the same value whichever way it arrives.
 *
 * Input: what a product writer could have stored. A four-digit year, or JavaScript's expanded form `±YYYYYY` (what
 * `toISOString` writes for an instant before year 0000 or after 9999), then month, day, hour and minute, optional
 * seconds and fraction, and a zone (`Z` or `±HH:MM`, up to `±23:59`). Every field is checked against the calendar: no 30
 * February, hour 24 or second 60, which a lenient parser would roll over into another instant. A text without a zone
 * is not an instant (JavaScript would read it in the local zone, SQLite in UTC).
 *
 * Output: the same instant in UTC as `YYYY-MM-DDTHH:mm:ss.sssZ`, years 0000 to 9999, so text order is time order. The
 * form has a finite precision and a finite range, and the function is total over both: digits past the millisecond
 * are dropped (never rounded, so a value cannot move into the next second, day or year), and an instant outside the
 * range becomes the range's nearest end. In practice the second rule meets only the day before year 0000, which the
 * write boundary stored for local year 0000 with a positive offset.
 */

const INSTANT =
  /^(\d{4}|[+-]\d{6})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;
const FIRST_MS = Date.parse("0000-01-01T00:00:00.000Z");
const LAST_MS = Date.parse("9999-12-31T23:59:59.999Z");
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

function daysInMonth(year: number, month: number): number {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return month === 2 && leap ? 29 : MONTH_DAYS[month - 1]!;
}

/** The canonical instant of `text`, or undefined when the text is not an instant in the input form. */
export function parseInstant(text: string): string | undefined {
  const parts = INSTANT.exec(text);
  // Year zero has no sign in the expanded form; JavaScript refuses `-000000` too.
  if (!parts || parts[1] === "-000000") return undefined;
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
    return undefined;
  }
  // An offset moves an instant by less than a day, so these years stay outside the range whatever the zone (and some
  // are outside what a Date can hold).
  if (year > 10_000) return new Date(LAST_MS).toISOString();
  if (year < -1) return new Date(FIRST_MS).toISOString();
  // `setUTCFullYear` takes every year as written; `Date.UTC` would read years 0 to 99 as 1900 to 1999.
  const local = new Date(0);
  local.setUTCFullYear(year, fields.month - 1, fields.day);
  local.setUTCHours(fields.hour, fields.minute, Number(second), Number(fraction.slice(0, 3).padEnd(3, "0")));
  const offsetMs = (sign === "-" ? -1 : 1) * (Number(offsetHour) * 60 + Number(offsetMinute)) * 60_000;
  return new Date(Math.min(LAST_MS, Math.max(FIRST_MS, local.getTime() - offsetMs))).toISOString();
}
