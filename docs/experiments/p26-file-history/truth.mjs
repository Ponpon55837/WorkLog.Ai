// The truth of a file history read, computed from the facts alone by the plainest loops: no index, no product code.
//
// Facts: { projects: [{ name, status }], outstanding: [{ session, status }],
//   sessions: [{ id, project, completedAt, walkSeq, voided, status, filesJson, changesJson }] }

/** Backslashes to `/`, runs of `/` to one, every leading `./` off, trailing `/` off. The order makes it idempotent. */
export function pathExact(stored) {
  let path = stored.split("\\").join("/");
  while (path.includes("//")) path = path.split("//").join("/");
  while (path.startsWith("./")) path = path.slice(2);
  while (path.endsWith("/")) path = path.slice(0, -1);
  return path;
}

/** The second NFC: lowercasing can make a composable pair (J + U+030C has no composed letter, j + U+030C has one). */
export function pathKey(exact) {
  return exact.normalize("NFC").toLowerCase().normalize("NFC");
}

function parseList(json) {
  try {
    const value = JSON.parse(json ?? "[]");
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

/** A Session's explicit renames, both ends as `pathExact`. */
function renamesOf(session) {
  const renames = [];
  for (const change of parseList(session.changesJson)) {
    if (change?.status !== "renamed" || !change.path || !change.previousPath) continue;
    renames.push({ from: pathExact(change.previousPath), to: pathExact(change.path) });
  }
  return renames;
}

/** Path rows of one Session: distinct `pathExact`, each with the set of directions it has (`old`, `new`). */
export function rowsOf(session) {
  const rows = new Map();
  const add = (exact, direction) => {
    if (exact === "") return;
    if (!rows.has(exact)) rows.set(exact, new Set());
    if (direction) rows.get(exact).add(direction);
  };
  for (const file of parseList(session.filesJson)) if (typeof file === "string") add(pathExact(file));
  for (const { from, to } of renamesOf(session)) {
    add(from, "old");
    add(to, "new");
  }
  return rows;
}

/**
 * The previous paths of `wanted` in one Session. Uncertain when more than one source is possible, or when a rename into
 * the path shares a file with another rename of the Session (a -> b with x -> a): the record holds no order.
 */
function hintOf(session, wanted, same) {
  const renames = renamesOf(session).filter(({ from, to }) => same(from) !== same(to));
  const into = renames.filter(({ to }) => same(to) === wanted);
  if (into.length === 0) return undefined;
  const previousPaths = [...new Set(into.map(({ from }) => from))].sort();
  const chained = into.some((edge) =>
    renames.some((other) => same(other.to) === same(edge.from) || same(other.from) === same(edge.to)),
  );
  return { previousPaths, uncertain: previousPaths.length > 1 || chained };
}

function newestFirst(left, right) {
  if (left.completedAt !== right.completedAt) return left.completedAt < right.completedAt ? 1 : -1;
  return right.walkSeq - left.walkSeq;
}

/** Everything a read of (`project`, `path`, `mode`) must agree with; `maxRows` is the contract's K. */
export function truthOf(facts, { project, path, mode, maxRows }) {
  if (!facts.projects.some((row) => row.name === project && row.status === "tracked")) return { outcome: "skipped" };
  const same = mode === "exact" ? (exact) => exact : pathKey;
  const wanted = same(pathExact(path));
  const members = [];
  const spellings = new Set();
  const excluded = [];
  for (const session of facts.sessions) {
    if (session.project !== project || session.voided) continue;
    const rows = rowsOf(session);
    if (rows.size > maxRows) {
      excluded.push(session.id);
      continue;
    }
    const matching = [...rows.keys()].filter((exact) => same(exact) === wanted);
    if (matching.length === 0) continue;
    members.push(session);
    for (const exact of matching) spellings.add(exact);
  }
  members.sort(newestFirst);
  const verification = {};
  const pendingBySession = {};
  let pending = 0;
  const hints = {};
  for (const session of members) {
    verification[session.status] = (verification[session.status] ?? 0) + 1;
    const items = facts.outstanding.filter((item) => item.session === session.id && item.status === "pending").length;
    if (items > 0) pendingBySession[session.id] = items;
    pending += items;
    const hint = hintOf(session, wanted, same);
    if (hint) hints[session.id] = { ...hint, until: { session: session.id, completedAt: session.completedAt } };
  }
  return {
    outcome: "ok",
    members: members.map((session) => session.id),
    completedAt: Object.fromEntries(members.map((session) => [session.id, session.completedAt])),
    status: Object.fromEntries(members.map((session) => [session.id, session.status])),
    verification,
    pending,
    pendingBySession,
    attention: members.filter((s) => s.status === "failed" || s.status === "not_run").map((s) => s.id),
    spellings: [...spellings].sort(),
    hints,
    complete: excluded.length === 0,
    excluded,
  };
}
