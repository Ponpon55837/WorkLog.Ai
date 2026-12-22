// Compares a driver's pages with the truth. Every function returns a list of differences; an empty list is a pass.
import { pathExact, pathKey, truthOf } from "./truth.mjs";

export const PAGE_SIZES = [1, 2, 7, 50];
const MAX_PAGES = 10_000;

/** JSON with sorted object keys, so two equal values have one text. */
export function canonical(value) {
  return JSON.stringify(value, (_key, entry) =>
    entry && typeof entry === "object" && !Array.isArray(entry)
      ? Object.fromEntries(Object.entries(entry).sort(([left], [right]) => (left < right ? -1 : 1)))
      : entry,
  );
}

function differ(kind, actual, expected) {
  return canonical(actual) === canonical(expected)
    ? []
    : [{ kind, actual: canonical(actual), expected: canonical(expected) }];
}

/** One page's parts against the truth; `seen` is how many members this and the earlier pages listed. */
function checkPage(file, truth, seen, unsupported) {
  const problems = [];
  const members = new Set(truth.members);
  for (const item of file.items) {
    if (!members.has(item.id)) {
      problems.push({ kind: "item is not a member", actual: item.id, expected: canonical(truth.members) });
      continue;
    }
    problems.push(...differ("completion time", item.completedAt, truth.completedAt[item.id]));
    problems.push(...differ("status", item.status, truth.status[item.id]));
    problems.push(...differ("pending items of a Session", item.pending, truth.pendingBySession[item.id] ?? 0));
    if (!unsupported.has("renameHints") && !(item.hint?.omitted && truth.hints[item.id]))
      problems.push(...differ("rename hint", item.hint ?? null, truth.hints[item.id] ?? null));
  }
  if (file.totals) {
    const { sessions, verification, pending } = file.totals;
    const sum = Object.values(verification).reduce((total, count) => total + count, 0);
    problems.push(...differ("total", sessions, truth.members.length));
    problems.push(...differ("verification", verification, truth.verification));
    problems.push(...differ("verification sum", sum, sessions));
    problems.push(...differ("pending items", pending, truth.pending));
  }
  if (file.attention) {
    const rest = new Set(truth.members.slice(seen));
    const due = truth.attention.filter((id) => rest.has(id));
    const { ids, omitted } = file.attention;
    problems.push(...differ("attention", ids, due.slice(0, ids.length)));
    problems.push(...differ("attention count", ids.length + omitted, due.length));
    if (due.length > 0 && ids.length === 0) problems.push({ kind: "attention empty", actual: "0", expected: ">= 1" });
  }
  if (file.spellings) problems.push(...differ("spellings", file.spellings, truth.spellings));
  if (!unsupported.has("oversize")) problems.push(...differ("complete", file.complete, truth.complete));
  return problems;
}

/** Walks one list at one page size and compares the pages and their concatenation with the truth. */
export function checkWalk(driver, query, pageSize) {
  const truth = truthOf(driver.facts(), query);
  const listed = [];
  const problems = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const result = driver.read({ project: query.project, paths: [query.path], mode: query.mode, cursor, pageSize });
    if (result.outcome === "unsupported") return { unsupported: result.capability, problems };
    if (result.outcome !== "ok" || truth.outcome !== "ok")
      return { problems: differ("outcome", result.outcome, truth.outcome) };
    const [file] = result.files;
    if (page === 0 && !file.totals) problems.push({ kind: "first page has no totals", actual: "none", expected: "" });
    listed.push(...file.items.map((item) => item.id));
    problems.push(...checkPage(file, truth, listed.length, new Set(result.unsupported)));
    cursor = file.nextCursor;
    if (cursor === undefined) return { problems: [...problems, ...differ("walk", listed, truth.members)] };
    if (file.items.length === 0) break;
  }
  return { problems: [...problems, { kind: "walk does not end", actual: String(listed.length), expected: "an end" }] };
}

/** Every page size of one list. */
export function checkList(driver, query) {
  const problems = [];
  let unsupported;
  for (const pageSize of PAGE_SIZES) {
    const result = checkWalk(driver, query, pageSize);
    unsupported ??= result.unsupported;
    problems.push(...result.problems.map((problem) => ({ ...problem, query, pageSize })));
  }
  return { problems, unsupported };
}

/** A cursor of `from` must be refused by every other query: another path, mode or project. */
export function checkCursorBinding(driver, from, others) {
  const first = driver.read({ project: from.project, paths: [from.path], mode: from.mode, pageSize: 1 });
  if (first.outcome === "unsupported") return { unsupported: first.capability, problems: [] };
  const cursor = first.files?.[0].nextCursor;
  if (cursor === undefined) return { problems: [{ kind: "no cursor to test", actual: canonical(from), expected: "" }] };
  const problems = [];
  let unsupported;
  for (const other of others) {
    const answer = driver.read({ project: other.project, paths: [other.path], mode: other.mode, cursor, pageSize: 1 });
    if (answer.outcome === "unsupported") unsupported = answer.capability;
    else
      problems.push(...differ(`cursor of ${canonical(from)} on ${canonical(other)}`, answer.outcome, "invalid_cursor"));
  }
  return { problems, unsupported };
}

/** The spellings worth asking for: every recorded one, plus one that nobody recorded. */
export function queriesOf(facts, maxRows, limit = Infinity) {
  const queries = [];
  for (const { name: project } of facts.projects) {
    const exacts = new Set(["src/never-recorded.ts"]);
    for (const session of facts.sessions) {
      if (session.project !== project) continue;
      for (const file of JSON.parse(session.filesJson)) exacts.add(pathExact(file));
      for (const change of JSON.parse(session.changesJson))
        for (const end of [change.path, change.previousPath]) if (end) exacts.add(pathExact(end));
    }
    for (const path of [...exacts].slice(0, limit)) {
      queries.push({ project, path, mode: "exact", maxRows });
      queries.push({ project, path, mode: "key", maxRows });
      if (pathKey(path) !== path) queries.push({ project, path: path.toUpperCase(), mode: "key", maxRows });
    }
  }
  return queries;
}
