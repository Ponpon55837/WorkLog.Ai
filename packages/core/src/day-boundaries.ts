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

const IANA_NAME = /^(?:UTC|[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)+)$/;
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

function wallClock(timeZone: string, instant: number): { date: string; hour: number; utcMs: number } {
  const parts: Record<string, string> = {};
  for (const part of formatter(timeZone).formatToParts(instant)) parts[part.type] = part.value;
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const utcMs = Date.UTC(year, month - 1, day, Number(parts.hour), Number(parts.minute), Number(parts.second));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), utcMs };
}

function parseDate(date: string): number | undefined {
  const match = CALENDAR_DATE.exec(date);
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const utc = Date.UTC(year, month - 1, day);
  const check = new Date(utc);
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day
    ? utc
    : undefined;
}

/** True for an IANA zone name this runtime knows, such as `Asia/Taipei` or `UTC`; fixed offsets are not zone names. */
export function isTimeZone(value: string): boolean {
  if (!IANA_NAME.test(value)) return false;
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

/**
 * The first instant of a calendar date in a zone, as a UTC ISO timestamp; undefined for a string that is not a date.
 * Where a daylight saving change skips midnight the day starts at the change.
 */
export function dayStartIn(timeZone: string, date: string): string | undefined {
  const midnightUtc = parseDate(date);
  if (midnightUtc === undefined) return undefined;
  const offsetAt = (instant: number) => wallClock(timeZone, instant).utcMs - Math.floor(instant / 1000) * 1000;
  // Two rounds settle the offset unless the day starts inside a change; the check below catches that case.
  const guess = midnightUtc - offsetAt(midnightUtc - offsetAt(midnightUtc));
  if (calendarDateIn(timeZone, guess) === date && calendarDateIn(timeZone, guess - 1000) < date) {
    return new Date(guess).toISOString();
  }
  // The first second whose date is not before `date`.
  let low = Math.floor((midnightUtc - OFFSET_SPAN_MS) / 1000);
  let high = Math.ceil((midnightUtc + OFFSET_SPAN_MS) / 1000);
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (calendarDateIn(timeZone, middle * 1000) >= date) high = middle;
    else low = middle + 1;
  }
  return new Date(low * 1000).toISOString();
}

/** Every day start from `from` to `to` (inclusive) and the range's exclusive end; undefined when a date is invalid. */
export function dayBoundaries(timeZone: string, from: string, to: string): DayBoundaries | undefined {
  const first = parseDate(from);
  const last = parseDate(to);
  const after = addCalendarDays(to, 1);
  if (first === undefined || last === undefined || after === undefined || last < first) return undefined;
  const zone = canonicalTimeZone(timeZone);
  const days: CalendarDayStart[] = [];
  let previous: number | undefined;
  for (let utc = first; utc <= last + DAY_MS; utc += DAY_MS) {
    const date = new Date(utc).toISOString().slice(0, 10);
    const start = nextDayStart(zone, date, previous);
    if (utc <= last) days.push({ date, start: new Date(start).toISOString() });
    previous = start;
  }
  return { timeZone: zone, days, end: new Date(previous!).toISOString() };
}

/**
 * The start of `date` given the start of the day before: 24 hours later when that instant reads 00:00:00 on `date`, which
 * holds unless the offset changed in between; a day across a change falls back to the full search. A long range then
 * costs one `Intl` call a day.
 */
function nextDayStart(timeZone: string, date: string, previousStart: number | undefined): number {
  if (previousStart !== undefined) {
    const candidate = previousStart + DAY_MS;
    const clock = wallClock(timeZone, candidate);
    if (clock.date === date && clock.utcMs % DAY_MS === 0) return candidate;
  }
  return Date.parse(dayStartIn(timeZone, date)!);
}
