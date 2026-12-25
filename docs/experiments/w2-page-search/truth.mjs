// The expected answer, from the list of changes alone. No product code: a text is the list of words it was written
// with, so there is no tokenizer here. For a
// budget it takes how many pages, in index order, were read (`scanned`).
export const VOCABULARY = ["rotation", "rotor", "ledger", "signing", "api", "v2", "backup", "schedule", "簽章", "輪替", "排程", "備份還原", "金鑰", "帳冊", "部署流程", "例外"];

const matches = (word, words) =>
  words.some((other) => other === word || (/^[a-z0-9]{4,}$/.test(word) && other.startsWith(word)));

/** Folds the changes into the pages as they stand. */
export function stateOf(changes) {
  const projects = new Map();
  const pages = new Map();
  for (const change of changes) {
    if (change.op === "project") projects.set(change.project, { status: change.status });
    else if (change.op === "delete") pages.delete(change.page);
    else if (change.op === "write") {
      const before = pages.get(change.page);
      pages.set(change.page, { ...change, version: (before?.version ?? 0) + 1 });
    }
  }
  return { projects, pages };
}

/** The pages a search may read, in (project id, slug) order. */
export function readablePages(state, projectIds) {
  const order = (left, right) => (left < right ? -1 : left > right ? 1 : 0);
  return [...state.pages.values()]
    .filter((page) => state.projects.get(page.project).status === "tracked")
    .sort((a, b) => order(projectIds.get(a.project), projectIds.get(b.project)) || order(a.page, b.page));
}

export function truth(state, query, { ids, projectIds, scanned: limit = Infinity }) {
  const all = readablePages(state, projectIds);
  const scanned = all.slice(0, limit);
  const found = [];
  for (const page of scanned) {
    const inTitle = query.filter((word) => matches(word, page.title));
    const own = page.sections.map((section) => query.filter((word) => matches(word, [...section.heading, ...section.words])).length);
    const everywhere = [page.title, ...page.sections.map((section) => [...section.heading, ...section.words])];
    if (!query.every((word) => everywhere.some((words) => matches(word, words)))) continue;
    const titleMatched = inTitle.length === query.length;
    const rows = [];
    for (let count = query.length; count > 0; count -= 1)
      own.forEach((value, index) => value === count && rows.push(index));
    found.push({ page, titleMatched, best: Math.max(0, ...own), rows: rows.slice(0, titleMatched ? 1 : 2) });
  }
  const before = (a, b) => {
    if (a.titleMatched !== b.titleMatched) return a.titleMatched;
    if (a.best !== b.best) return a.best > b.best;
    if (a.page.at !== b.page.at) return a.page.at > b.page.at;
    return ids.get(a.page.page) < ids.get(b.page.page);
  };
  const top = found.filter((entry) => found.filter((other) => other !== entry && before(other, entry)).length < 5);
  top.sort((a, b) => (before(a, b) ? -1 : 1));
  return {
    partial: scanned.length < all.length,
    items: top.map(({ page, titleMatched, rows }) => ({
      page: page.page,
      project: page.project,
      version: page.version,
      titleMatched,
      sections: rows.map((index) => ({ index, uid: page.sections[index].uid })),
    })),
  };
}

/** Differences between an answer and the truth; empty when they agree. */
export function compare(answer, expected, state, query, { ids }) {
  const nameOf = new Map([...ids].map(([page, id]) => [id, page]));
  const problems = [];
  const seen = answer.items.map((item) => ({
    page: nameOf.get(item.pageId),
    project: item.projectName,
    version: item.version,
    titleMatched: item.titleMatched,
    sections: item.sections.map(({ index }) => ({ index, uid: state.pages.get(nameOf.get(item.pageId))?.sections[index]?.uid })),
  }));
  if (JSON.stringify(seen) !== JSON.stringify(expected.items))
    problems.push(`items ${JSON.stringify(seen)} expected ${JSON.stringify(expected.items)}`);
  if ((answer.completeness.state === "partial") !== expected.partial) problems.push(`completeness ${answer.completeness.state}`);
  for (const item of answer.items) {
    const page = state.pages.get(nameOf.get(item.pageId));
    for (const section of item.sections) {
      const source = page?.sections[section.index];
      if (!source) continue;
      const inText = query.filter((word) => matches(word, source.words));
      if (inText.length > 0 && !inText.some((word) => section.excerpt.toLowerCase().includes(word)))
        problems.push(`excerpt of ${item.title} holds none of ${inText}`);
      if (section.excerpt.length > 162) problems.push("excerpt too long");
    }
  }
  return problems;
}

const heading = (section) => section.heading.join(" ");
const alone = (page, section) => page.sections.filter((other) => heading(other) === heading(section)).length === 1;

/**
 * The hit section is gone and another one, written new, now has its heading, which named one section before and names
 * one now. The product takes a heading as a section's identity (`previousBaselines`), so nothing stored tells this from
 * an edit: a known limit, counted by the runner and never mixed with a wrong landing.
 */
export function inherited(landing, hit, before, now) {
  const old = before.sections[hit.index];
  const landed = now?.sections[landing.index];
  return Boolean(
    landed && landed.uid !== old.uid && now.version > before.version && heading(landed) === heading(old) &&
      alone(before, old) && alone(now, landed) && !now.sections.some((section) => section.uid === old.uid && heading(section) === heading(old)),
  );
}

/**
 * Checks a landing by the hidden identity each section is written with (`uid`, kept through edits and moves, new for a
 * new section): never another section (but for `inherited`), and the right one whenever its heading names it alone
 * before and after.
 */
export function landingProblem(landing, hit, before, now) {
  if (!now) return landing.gone ? undefined : "opened a page that is gone";
  if (landing.gone) return "said a live page is gone";
  const old = before.sections[hit.index];
  if (landing.index !== undefined)
    return now.sections[landing.index]?.uid === old.uid || inherited(landing, hit, before, now)
      ? undefined
      : `landed on another section (${landing.index})`;
  const still = now.sections.some((section) => section.uid === old.uid && heading(section) === heading(old));
  return still && (now.version === before.version || (alone(before, old) && alone(now, old))) ? "did not find a section that is there" : undefined;
}
