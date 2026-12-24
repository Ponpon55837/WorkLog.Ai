// The answers by hand: one pass over the plain Session rows. It knows no index, no bucket, no SQL and no day start of
// the product; a Session's day is the date a clock of the zone shows at its completion.
const clocks = new Map();

export function dateIn(zone, instant) {
  if (!clocks.has(zone))
    clocks.set(
      zone,
      new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }),
    );
  const parts = Object.fromEntries(
    clocks
      .get(zone)
      .formatToParts(new Date(instant))
      .map(({ type, value }) => [type, value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function add(counts, session) {
  const verification = session.verification_json === null ? {} : JSON.parse(session.verification_json);
  counts.sessions += 1;
  if (verification.status === "passed") counts.passed += 1;
  if (verification.status === "failed") counts.failed += 1;
  if (verification.status === "passed" && (verification.gaps ?? []).length > 0) counts.partial += 1;
  return counts;
}
const none = () => ({ sessions: 0, passed: 0, failed: 0, partial: 0 });
const counted = (session, projects) => session.voided_at === null && projects.includes(session.project_id);

export function daily(sessions, projects, zone, from, to) {
  const days = new Map();
  for (const session of sessions) {
    if (!counted(session, projects)) continue;
    const date = dateIn(zone, session.completed_at);
    if (date < from || date > to) continue;
    if (!days.has(date)) days.set(date, none());
    add(days.get(date), session);
  }
  return days;
}

export function total(sessions, projects, start, end) {
  const counts = none();
  for (const session of sessions)
    if (counted(session, projects) && start <= session.completed_at && session.completed_at < end) add(counts, session);
  return counts;
}

/** In progress at `at`: a start that is there and not after the completion, before `at`, and a completion not before it. */
export function crossing(sessions, projects, at) {
  const list = sessions.filter(
    (session) =>
      counted(session, projects) &&
      session.started_at !== null &&
      session.started_at <= session.completed_at &&
      session.started_at < at &&
      at <= session.completed_at,
  );
  list.sort((a, b) =>
    a.completed_at === b.completed_at ? b.walk_seq - a.walk_seq : a.completed_at < b.completed_at ? 1 : -1,
  );
  return { counts: list.reduce(add, none()), ids: list.map(({ id }) => id) };
}
