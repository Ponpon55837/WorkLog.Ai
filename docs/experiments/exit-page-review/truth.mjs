// The truth the product and the model are judged by: pure functions of plain facts, no product code.
//
// facts = {
//   sessions: Map(label -> { shown, files }),   shown: live and finished; files: string[], or null when never recorded
//   links:    [[label, label]],                 live links, in either direction
//   page:     { version, sections: [{ heading, content, sources: [label] }] } | undefined
// }

/**
 * What the page's current content says of every shown Session it does not cite.
 *   relevant    a file or a link shared with a valid source
 *   irrelevant  nothing shared, and every section rests on known files of valid sources only
 *   partial     nothing shared, every section has some valid source files, but some source is missing, voided or without
 *               a file list. The decided text reads both ways here, so its breaches are reported apart.
 *   unknown     this Session has no file list, or some section has no valid source files
 * O(sources + files + links + sessions).
 */
export function relevanceOf({ sessions, links, page }) {
  const cited = new Set(page.sections.flatMap((section) => section.sources));
  const valid = new Set([...cited].filter((label) => sessions.get(label)?.shown));
  const files = new Set([...valid].flatMap((label) => sessions.get(label).files ?? []));
  const linked = new Set();
  for (const [left, right] of links) {
    if (valid.has(left)) linked.add(right);
    if (valid.has(right)) linked.add(left);
  }
  const grounded = page.sections.every(({ sources }) =>
    sources.some((label) => valid.has(label) && sessions.get(label).files?.length > 0),
  );
  const complete = [...cited].every((label) => valid.has(label) && sessions.get(label).files !== null);
  const result = new Map();
  for (const [label, session] of sessions) {
    if (!session.shown || cited.has(label)) continue;
    if (linked.has(label) || session.files?.some((file) => files.has(file))) result.set(label, "relevant");
    else if (session.files === null || !grounded) result.set(label, "unknown");
    else result.set(label, complete ? "irrelevant" : "partial");
  }
  return result;
}

/** One value per page body: two machines hold the same content exactly when these are equal. */
export const contentOf = (page) => JSON.stringify(page?.sections ?? []);

/** K1. The shown Sessions a fresh page never accounted for, each with the reading of the rules it breaks. */
export function leaksOf(facts, { given, evidence, unread, own }) {
  const leaks = [];
  for (const [label, relevance] of relevanceOf(facts)) {
    if (relevance === "irrelevant" || unread.has(label) || evidence.has(label)) continue;
    let property = "K1 fresh hides nothing";
    if (given.has(label)) property = "K5 a reading counts only for its content";
    else if (own.has(label)) property = "K1 (the Session that maintained the page)";
    else if (relevance === "partial") property = "K1 (section with only some source files)";
    leaks.push({ property, label, relevance });
  }
  return leaks;
}

/**
 * K2. The two groups that may only be counted. They can overlap; a report may put a Session in either, never in both.
 * A Session that was listed but never marked may still be counted, so listing lowers only the least number.
 */
export function countedOf(facts, { given, unread }) {
  const relevance = relevanceOf(facts);
  const old = [...relevance.keys()].filter((label) => unread.has(label));
  const passed = [...relevance.keys()].filter((label) => ["irrelevant", "partial"].includes(relevance.get(label)));
  const surelyOld = old.filter((label) => !passed.includes(label) && !given.has(label));
  return {
    old: old.length,
    surelyOld: surelyOld.length,
    passed: passed.length,
    all: new Set([...old, ...passed]).size,
  };
}

export function countsAreRight({ unread, irrelevant }, counted) {
  return (
    unread >= counted.surelyOld &&
    unread <= counted.old &&
    irrelevant >= 0 &&
    irrelevant <= counted.passed &&
    unread + irrelevant <= counted.all
  );
}
