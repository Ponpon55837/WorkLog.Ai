// The truth the product and the model are judged by: pure functions of plain facts, no product code. README.md names the
// design sentence behind each one.
//
// facts = {
//   sessions: Map(label -> { shown, files }),   in completion order; shown: live and finished; files: string[], or null
//                                               when never recorded
//   links:    [[label, label]],                 live links, in either direction
//   page:     { version, sections: [{ heading, content, sources: [label] }] } | undefined
// }
// status = what the page offers now: { version, fresh, newCount, late: [label], news: [label], claimed }

export const citedBy = (page) => new Set((page?.sections ?? []).flatMap((section) => section.sources));

/** One value per file list: null is unknown, which differs from a known empty list. */
export const filesKey = (session) => JSON.stringify(session?.files ? [...new Set(session.files)].sort() : null);

/** What a page's sources say together: every file they name, and how far their file lists are known. */
export function sourceFiles({ sessions, page }) {
  const cited = [...citedBy(page)];
  const filesOf = (label) => (sessions.get(label)?.shown ? sessions.get(label).files : null);
  return {
    files: new Set(cited.flatMap((label) => filesOf(label) ?? [])),
    grounded: page.sections.every(({ sources }) => sources.some((label) => filesOf(label)?.length > 0)),
    complete: cited.every((label) => filesOf(label) !== null),
  };
}

/**
 * What the page's current content says of every shown Session it does not cite. A voided or deleted source has an unknown
 * file list.
 *   relevant    a file or a link shared with a source
 *   irrelevant  nothing shared, every section has known source files, and so has every source
 *   partial     nothing shared, every section has known source files, but some source has none
 *   unknown     this Session has no file list, or some section has no known source files
 * O(sources + files + links + sessions).
 */
export function relevanceOf(facts) {
  const { sessions, links, page } = facts;
  const cited = citedBy(page);
  const { files, grounded, complete } = sourceFiles(facts);
  const linked = new Set();
  for (const [left, right] of links) {
    if (cited.has(left)) linked.add(right);
    if (cited.has(right)) linked.add(left);
  }
  const result = new Map();
  for (const [label, session] of sessions) {
    if (!session.shown || cited.has(label)) continue;
    if (linked.has(label) || session.files?.some((file) => files.has(file))) result.set(label, "relevant");
    else if (session.files === null || !grounded) result.set(label, "unknown");
    else result.set(label, complete ? "irrelevant" : "partial");
  }
  return result;
}

/** Whether a Session has to be listed; the other two kinds are only counted. */
export const matters = (relevance) => relevance === "relevant" || relevance === "unknown";

/** One value per page body: two machines hold the same content exactly when these are equal. */
export const contentOf = (page) => JSON.stringify(page?.sections ?? []);

/** K1. The shown Sessions a fresh page never accounted for. `own` maintained the page and accounts for itself only. */
export function leaksOf(facts, { given, evidence, unread, own }) {
  return [...relevanceOf(facts)]
    .filter(([label, relevance]) => matters(relevance) && ![unread, evidence, own].some((set) => set.has(label)))
    .map(([label, relevance]) => ({
      property: given.has(label) ? "K5 a reading counts only for its content" : "K1 fresh hides nothing",
      label,
      relevance,
    }));
}

/**
 * How a written page stood before a write. The new Sessions are a suffix in completion order, so the first one listed
 * says where the page's position is.
 *   waiting  before the position and still to be listed
 *   passed   before the position and not to be listed
 * When the late ones fill the list no new one shows the position: then every unlisted Session that matters is taken as
 * waiting, and no other as passed.
 */
function standing(facts, { late, news, newCount }) {
  const relevance = relevanceOf(facts);
  const order = [...facts.sessions.keys()];
  const hidden = news.length === 0 && newCount > late.length;
  const position = news.length > 0 ? order.indexOf(news[0]) : order.length;
  const waiting = new Set(late);
  const passed = new Set();
  for (const label of order.slice(0, position)) {
    if (!relevance.has(label) || waiting.has(label)) continue;
    if (!hidden) passed.add(label);
    else if (matters(relevance.get(label))) waiting.add(label);
  }
  return { relevance, waiting, passed };
}

/** The Sessions a content change made matter after they were passed as unrelated. */
export function newlyMattering(before, status, after) {
  const { relevance, passed } = standing(before, status);
  const now = relevanceOf(after);
  return new Set([...passed].filter((label) => !matters(relevance.get(label)) && matters(now.get(label))));
}

/**
 * What the person who made a Web edit checked: every Session there was, except the ones waiting before the position and
 * the ones the edit made matter. A Session the edit starts to cite was judged by writing it in; one the page already
 * cited is checked unless its files `changed` while it was cited.
 */
export function checkedByEdit(before, status, after, changed) {
  const shown = [...after.sessions.keys()].filter((label) => after.sessions.get(label).shown);
  if (!status.version) return new Set(shown);
  const cited = citedBy(before.page);
  const { waiting } = standing(before, status);
  const returned = newlyMattering(before, status, after);
  const writtenIn = citedBy(after.page);
  return new Set(
    shown.filter((label) =>
      cited.has(label) ? !changed.has(label) : writtenIn.has(label) || (!waiting.has(label) && !returned.has(label)),
    ),
  );
}

/**
 * K2. What a read says it did not list: the unread history exactly, before the first version only; afterwards no more
 * unrelated ones than there are, each under the name of its kind.
 */
export function countsAreRight(facts, { version, listed, said }) {
  const { unreadHistory = 0, confirmedUnrelated = 0, partialEvidence = 0 } = said;
  if (!version) {
    const shown = [...facts.sessions.values()].filter((session) => session.shown).length;
    return unreadHistory === shown - listed.length && confirmedUnrelated + partialEvidence === 0;
  }
  const kinds = [...relevanceOf(facts).values()];
  const most = (kind) => kinds.filter((value) => value === kind).length;
  return unreadHistory === 0 && confirmedUnrelated <= most("irrelevant") && partialEvidence <= most("partial");
}
