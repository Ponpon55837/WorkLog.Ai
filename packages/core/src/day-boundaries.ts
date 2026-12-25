/**
 * Calendar days of a named time zone as UTC instants. A range of calendar dates (YYYY-MM-DD, both inclusive) is read
 * as the instants from the start of its first day to the start of the day after its last, and a per-day count is the
 * rows between two neighbouring day starts, so a list and its totals use the same boundaries. Day starts come from the
 * IANA rules (through `Intl`), so a day across a daylight saving change is 23 or 25 hours long.
 */

/** One calendar day of a zone: its date and the UTC instant it starts at. */
export interface CalendarDayStart {
  date: string;
  start: string;
}

export interface DayBoundaries {
  /** The zone's canonical IANA name. */
  timeZone: string;
  /** Every day from `from` to `to`, in order. */
  days: CalendarDayStart[];
  /** Start of the day after `to`: the range's exclusive end. */
  end: string;
}

/** `Area/Location` or a slashless name such as `UTC` or `EST5EDT`; an offset (`+08:00`) starts with a sign. */
const ZONE_NAME = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;
const CALENDAR_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;
/** Wider than any UTC offset in use (-12 to +14 hours), so a day's start always lies within this much of 00:00 UTC. */
const OFFSET_SPAN_MS = 18 * 3_600_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let format = formatters.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      era: "short",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatters.set(timeZone, format);
  }
  return format;
}

/**
 * Milliseconds since the epoch of a UTC wall clock. Every year is taken as written: `Date.UTC` reads years 0 to 99 as
 * 1900 to 1999, `setUTCFullYear` does not.
 */
export function utcMilliseconds(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.setUTCHours(hour, minute, second, 0);
}

function wallClock(timeZone: string, instant: number): { date: string; hour: number; utcMs: number } {
  const parts: Record<string, string> = {};
  for (const part of formatter(timeZone).formatToParts(instant)) parts[part.type] = part.value;
  const hour = Number(parts.hour);
  // The Gregorian era counts 1 BC, 2 BC... before AD 1; the astronomical year (0, -1...) keeps the count running.
  const year = parts.era === "BC" ? 1 - Number(parts.year) : Number(parts.year);
  const utcMs = utcMilliseconds(
    year,
    Number(parts.month),
    Number(parts.day),
    hour,
    Number(parts.minute),
    Number(parts.second),
  );
  // Intl writes the year without padding ("50"); a calendar date has four digits. A day before AD 1 is no calendar date
  // and is written with its sign, so it still sorts before every one.
  const yearText = year < 0 ? `-${String(-year).padStart(4, "0")}` : String(year).padStart(4, "0");
  return { date: `${yearText}-${parts.month}-${parts.day}`, hour, utcMs };
}

function parseDate(date: string): number | undefined {
  const match = CALENDAR_DATE.exec(date);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const utc = utcMilliseconds(year, month, day);
  const check = new Date(utc);
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
    ? utc
    : undefined;
}

/** True for a YYYY-MM-DD string naming a day that exists (not 2026-02-30). */
export function isCalendarDate(value: string): boolean {
  return parseDate(value) !== undefined;
}

/** Days from `from` to `to`, both counted: 1 for one day, 0 or less when `to` is before `from`. Both must be dates. */
export function calendarDaySpan(from: string, to: string): number {
  return (parseDate(to)! - parseDate(from)!) / DAY_MS + 1;
}

/** True for an IANA zone name this runtime knows, such as `Asia/Taipei` or `UTC`; fixed offsets are not zone names. */
export function isTimeZone(value: string): boolean {
  if (!ZONE_NAME.test(value)) return false;
  try {
    formatter(value);
    return true;
  } catch {
    return false;
  }
}

/** The canonical spelling of a zone name (`asia/taipei` → `Asia/Taipei`); throws for a name `isTimeZone` refuses. */
export function canonicalTimeZone(value: string): string {
  if (!isTimeZone(value)) throw new RangeError(`Unknown time zone: ${value}`);
  return formatter(value).resolvedOptions().timeZone;
}

/**
 * The zone of the machine or browser running this code, always a name `isTimeZone` accepts. Depending on `TZ`, `Intl`
 * reports `+00:00`, `Etc/Unknown` or nothing at all for the host. Such a host is read by `Date`'s own offset
 * (`fixedHourZone`), and as `UTC` when that gives no zone.
 */
export function localTimeZone(): string {
  const name: string | undefined = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return name && name !== "Etc/Unknown" && isTimeZone(name) ? name : (fixedHourZone() ?? "UTC");
}

/**
 * `Etc/GMT∓h` for a host whose offset is the same whole number of hours in January and July; its sign is the reverse of
 * the offset's (`Etc/GMT-8` is eight hours east). Undefined for UTC, a changing or part-hour offset, or one outside
 * -12 to +14 hours.
 */
function fixedHourZone(): string | undefined {
  const year = new Date().getFullYear();
  const [january, july] = [0, 6].map((month) => -new Date(year, month, 1).getTimezoneOffset() / 60) as [number, number];
  if (january !== july || !Number.isInteger(january) || january === 0 || january < -12 || january > 14)
    return undefined;
  return `Etc/GMT${january > 0 ? "-" : "+"}${Math.abs(january)}`;
}

/** The calendar date of an instant in a zone. */
export function calendarDateIn(timeZone: string, instant: string | number | Date): string {
  const ms = typeof instant === "number" ? instant : new Date(instant).getTime();
  return wallClock(timeZone, ms).date;
}

/** The hour (0-23) of an instant on the clock of a zone. */
export function hourIn(timeZone: string, instant: string): number {
  return wallClock(timeZone, new Date(instant).getTime()).hour;
}

/**
 * The date `days` calendar days after `date` (negative goes back); undefined for a string that is not a date or a
 * result outside years 0000-9999.
 */
export function addCalendarDays(date: string, days: number): string | undefined {
  const utc = parseDate(date);
  if (utc === undefined) return undefined;
  const result = new Date(utc + days * DAY_MS).toISOString();
  return CALENDAR_DATE.test(result.slice(0, 10)) ? result.slice(0, 10) : undefined;
}

/** An instant as a UTC ISO timestamp; undefined outside years 0000-9999, where there is none. */
function timestamp(ms: number): string | undefined {
  const text = new Date(ms).toISOString();
  return CALENDAR_DATE.test(text.slice(0, 10)) ? text : undefined;
}

/**
 * The first instant of a calendar date in a zone, as a UTC ISO timestamp; undefined for a string that is not a date,
 * and for a day that starts before year 0000 (the first day of year 0000 east of UTC). Where a daylight saving change
 * skips midnight the day starts at the change.
 */
export function dayStartIn(timeZone: string, date: string): string | undefined {
  const midnightUtc = parseDate(date);
  if (midnightUtc === undefined) return undefined;
  const offsetAt = (instant: number) => wallClock(timeZone, instant).utcMs - Math.floor(instant / 1000) * 1000;
  // Two rounds settle the offset unless the day starts inside a change; the check below catches that case.
  const guess = midnightUtc - offsetAt(midnightUtc - offsetAt(midnightUtc));
  if (calendarDateIn(timeZone, guess) === date && calendarDateIn(timeZone, guess - 1000) < date) {
    return timestamp(guess);
  }
  // The first second whose date is not before `date`.
  let low = Math.floor((midnightUtc - OFFSET_SPAN_MS) / 1000);
  let high = Math.ceil((midnightUtc + OFFSET_SPAN_MS) / 1000);
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (calendarDateIn(timeZone, middle * 1000) >= date) high = middle;
    else low = middle + 1;
  }
  return timestamp(low * 1000);
}

/**
 * Every day start from `from` to `to` (inclusive) and the range's exclusive end; undefined when a date is invalid or
 * the first day has no start (`dayStartIn`; the days after it always do). Each day's start is computed on its own, so
 * it never depends on the path that reached it.
 */
export function dayBoundaries(timeZone: string, from: string, to: string): DayBoundaries | undefined {
  const first = parseDate(from);
  const last = parseDate(to);
  const after = addCalendarDays(to, 1);
  if (first === undefined || last === undefined || after === undefined || last < first) return undefined;
  const zone = canonicalTimeZone(timeZone);
  if (dayStartIn(zone, from) === undefined) return undefined;
  const days: CalendarDayStart[] = [];
  for (let utc = first; utc <= last; utc += DAY_MS) {
    const date = new Date(utc).toISOString().slice(0, 10);
    days.push({ date, start: dayStartIn(zone, date)! });
  }
  return { timeZone: zone, days, end: dayStartIn(zone, after)! };
}
