// Prototype of the two new pieces: the page search read (storage) and where a chosen result opens (web).
// `bug` switches one rule off; run-mutants.mjs proves the checks see each of them.
import { excerptAround, parseQueryWords, tokenize } from "../../../packages/storage/dist/search-text.js";
import { perTrackedProjectRow } from "../../../packages/storage/dist/query/single-candidate.js";

export const PAGE_LIMIT = 5;
export const ROWS_PER_PAGE = 2;
export const EXCERPT_CHARS = 160;
/**
 * One meter for one search, in characters read. A row costs its title and stored sections plus ROW_COST (so empty rows
 * are bounded too), and a text split into tokens costs TOKENIZE_COST times its length more: measured, splitting a
 * character takes about 12 times as long as reading and folding it.
 */
export const WORK_BUDGET = 12_000_000;
export const ROW_COST = 256;
export const TOKENIZE_COST = 12;
export const SCAN_WINDOW = "knowledgePages.search";

// No ORDER BY: SQLite would sort each project's rows, sections included, before the first one, past any budget. The
// order only decides which pages a cut read leaves out; the index gives (project, slug).
const PAGES = `SELECT k.id, k.project_id, tracked_project.name AS project_name, k.title, k.sections_json, k.version, k.updated_at
  FROM ${perTrackedProjectRow("idx_knowledge_pages_project_slug", "k")}
  WHERE k.version > 0`;

const headingKey = (heading) => heading.trim().toLowerCase();

/** The rule of `ftsTermExpression`: a Latin term of four or more characters also matches the start of a token. */
export function hasTerm(tokens, term) {
  if (tokens.has(term)) return true;
  if (!/^[a-z0-9]{4,}$/.test(term)) return false;
  for (const token of tokens) if (token.startsWith(term)) return true;
  return false;
}

const foldText = (text) => text.normalize("NFKC").toLowerCase();

/**
 * A text with the word's tokens holds these terms as plain characters: a needed condition, cheap to check before
 * splitting. Not so for a mapped name (`c++` is stored as `cplusplus`) or a sigma, whose lower case depends on its place.
 */
function plainTerms({ terms }) {
  const mapped = new Set(["cplusplus", "csharp", "fsharp"]);
  return terms.filter((term) => !mapped.has(term) && !/[σς]/u.test(term));
}

export function searchPages(db, query, { budget = WORK_BUDGET, prefilter = true, bug } = {}) {
  let parsed = parseQueryWords(query);
  if (bug === "terms-any-unit") parsed = parsed.flatMap(({ terms }) => terms.map((term) => ({ terms: [term] })));
  if (parsed.length === 0) return { outcome: "knowledge_page_search", items: [], completeness: { state: "complete" } };
  const words = parsed.map((word) => ({ terms: word.terms, plain: prefilter ? plainTerms(word) : [] }));
  let used = 0;
  const possible = (text) => {
    const folded = foldText(text);
    return words.filter((word) => word.plain.every((term) => folded.includes(term)));
  };
  const hits = (text) => {
    const candidates = possible(text);
    if (candidates.length === 0) return new Set();
    used += TOKENIZE_COST * text.length;
    const tokens = new Set(tokenize(text));
    const holds = bug === "exact-tokens" ? (term) => tokens.has(term) : (term) => hasTerm(tokens, term);
    return new Set(candidates.filter((word) => word.terms.every(holds)));
  };
  let sql = PAGES;
  if (bug === "all-projects") sql = sql.replace("WHERE p.status = 'tracked'", "WHERE p.status <> 'x'");
  if (bug === "history")
    sql = `SELECT k.id, v.project_id, p.name AS project_name, v.title, v.sections_json, k.version, k.updated_at
      FROM knowledge_page_versions v JOIN knowledge_pages k ON k.id = v.page_id JOIN projects p ON p.id = v.project_id
      WHERE p.status = 'tracked' ORDER BY v.project_id, k.slug`;
  const matches = [];
  let cut = false;
  for (const row of db.prepare(sql).iterate()) {
    if (used >= budget && bug !== "budget-ignored") {
      cut = true;
      break;
    }
    used += ROW_COST + row.title.length + row.sections_json.length;
    // The stored JSON writes every letter and digit as itself, so it can be checked before it is parsed.
    const maybe = possible(`${row.title}\n${row.sections_json}`).length;
    if (maybe < words.length && bug !== "any-word") continue;
    const title = bug === "title-ignored" ? new Set() : hits(row.title);
    const stored = JSON.parse(row.sections_json);
    const sections = stored.map((section, index) => ({
      index,
      section,
      words: hits(bug === "heading-ignored" ? section.content : `${section.heading}\n${section.content}`),
    }));
    const found = (word) => title.has(word) || sections.some((section) => section.words.has(word));
    if (!(bug === "any-word" ? words.some(found) : words.every(found))) continue;
    const inTitle = title.size === words.length;
    const ranked = sections.filter((section) => section.words.size > 0);
    if (bug !== "document-order") ranked.sort((a, b) => b.words.size - a.words.size || a.index - b.index);
    matches.push({ row, stored, inTitle, best: ranked[0]?.words.size ?? 0, ranked });
  }
  const text = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  matches.sort(
    (a, b) =>
      (bug === "rank-no-title" ? 0 : Number(b.inTitle) - Number(a.inTitle)) ||
      b.best - a.best ||
      (bug === "oldest-first" ? 1 : -1) * text(a.row.updated_at, b.row.updated_at) ||
      text(a.row.id, b.row.id),
  );
  const items = matches.slice(0, PAGE_LIMIT).map(({ row, stored, inTitle, ranked }) => {
    const counts = new Map();
    for (const { heading } of stored) counts.set(headingKey(heading), (counts.get(headingKey(heading)) ?? 0) + 1);
    return {
      pageId: row.id,
      projectId: row.project_id,
      projectName: row.project_name,
      title: row.title,
      version: row.version,
      titleMatched: inTitle,
      sections: ranked.slice(0, ROWS_PER_PAGE - (inTitle && bug !== "three-rows" ? 1 : 0)).map(({ index, section, words: own }) => ({
        index: bug === "rank-as-index" ? ranked.findIndex((entry) => entry.index === index) : index,
        heading: section.heading,
        headingUnique: bug === "always-unique" || counts.get(headingKey(section.heading)) === 1,
        excerpt: bug === "excerpt-head" ? section.content.slice(0, EXCERPT_CHARS) : excerptAround(section.content, [...own].flatMap((word) => word.terms), EXCERPT_CHARS),
      })),
    };
  });
  return {
    outcome: "knowledge_page_search",
    items,
    completeness:
      cut && bug !== "silent-cut"
        ? { state: "partial", reason: "work_budget", unresumable: { window: SCAN_WINDOW, examined: used, limit: budget } }
        : { state: "complete" },
  };
}

/**
 * Where a chosen section opens in the page as listed now: `{ index }`, `{ top: true }` (with the notice) or `{ gone: true }`.
 * The same version is the same text; another version has the section only when its heading was and is unique.
 */
export function locate(page, target, bug) {
  if (!page) return { gone: true };
  if (bug === "index-only") return { index: target.index };
  const key = headingKey(target.heading);
  if ((page.version === target.version || bug === "version-ignored") && page.sections[target.index] && headingKey(page.sections[target.index].heading) === key)
    return { index: target.index };
  const same = page.sections.flatMap((section, index) => (headingKey(section.heading) === key ? [index] : []));
  if (bug === "first-heading" && same.length > 0) return { index: same[0] };
  return target.headingUnique && same.length === 1 ? { index: same[0] } : { top: true };
}
