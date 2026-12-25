/**
 * The truth the prototype is held to, written another way on purpose: days are counted as whole numbers (no Date, no
 * time zone), filters are compared as tables, and the views are a plain Map that remembers what was asked for.
 */
const MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const leap = (year) => (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
const lengthOf = (year, month) => (month === 2 && leap(year) ? 29 : MONTH_DAYS[month - 1]);

/** One calendar day earlier, by the calendar's own rule. */
export function dayBefore(day) {
  let [year, month, date] = day.split("-").map(Number);
  date -= 1;
  if (date === 0) {
    month -= 1;
    if (month === 0) [year, month] = [year - 1, 12];
    date = lengthOf(year, month);
  }
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(date).padStart(2, "0")}`;
}

export function daysBefore(day, count) {
  let result = day;
  for (let index = 0; index < count; index += 1) result = dayBefore(result);
  return result;
}

/** The range of an intent: `{ kind: "fixed", from, to }`, `{ kind: "last7" }` or `{ kind: "any" }`. */
export function rangeOf(intent, today) {
  if (intent.kind === "any") return { from: "", to: "" };
  if (intent.kind === "last7") return { from: daysBefore(today, 6), to: today };
  return { from: intent.from, to: intent.to };
}

/** The Sessions a request answers, newest first: every filter given holds, and a project that is not tracked has none. */
export function sessionsOf(world, filter, range) {
  const tracked = new Set(world.projects.filter((project) => project.status === "tracked").map((project) => project.id));
  return world.sessions
    .filter(
      (session) =>
        tracked.has(session.project) &&
        (filter.project === "" || session.project === filter.project) &&
        (filter.agent === "" || session.agent === filter.agent) &&
        (filter.q === "" || session.title.includes(filter.q)) &&
        (filter.voided === "include" || session.voided === (filter.voided === "only")) &&
        (range.from === "" || session.day >= range.from) &&
        (range.to === "" || session.day <= range.to),
    )
    .map((session) => session.id);
}
