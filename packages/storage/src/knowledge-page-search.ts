import type { DatabaseSync } from "node:sqlite";
import {
  COMPLETE,
  knowledgePageHeadingKey,
  type KnowledgePageSearchItem,
  type KnowledgePageSearchResult,
  type KnowledgePageSection,
} from "@work-intelligence/core";
import { perTrackedProjectRow } from "./query/single-candidate.js";
import { windowHit } from "./query/scan-window.js";
import { pagesToReview, readPagesById } from "./knowledge-context-pages.js";
import { excerptAround, hasTerm, parseQueryWords, tokenize, type QueryWord } from "./search-text.js";
import { hasUnreadableSections, parseStoredSections } from "./knowledge-page-row.js";
import { runReadTransaction } from "./sqlite-transaction.js";

interface PageRow {
  id: string;
  project_id: string;
  project_name: string;
  title: string;
  sections_json: string;
  version: number;
  updated_at: string;
}

interface Word {
  terms: string[];
  /** Terms a text with this word must hold as written, so it can be refused before it is split. */
  plain: string[];
}

interface Match {
  row: PageRow;
  sections: KnowledgePageSection[];
  isUnreadable: boolean;
  titleMatched: boolean;
  best: number;
  ranked: { index: number; words: Set<Word> }[];
}

const PAGE_RESULTS = 5;
const ROWS_PER_PAGE = 2;
const EXCERPT_CHARS = 160;
/** The command menu shows one cut line of the excerpt, so the matched word comes near its start. */
const EXCERPT_LEAD = 16;
/** Characters a row costs beside its text, so that empty rows are bounded too. */
const ROW_COST = 256;
/** Splitting a character into tokens takes about 12 times as long as reading and folding it (measured). */
const TOKENIZE_COST = 12;
const PAGE_SEARCH_WORK_BUDGET = 12_000_000;

/** The names `tokenize` maps (`c++` is stored as `cplusplus`), so the term is not in the text as written. */
const MAPPED_TERMS = ["cplusplus", "csharp", "fsharp"];

/** A word may be the start of a mapped name too. */
const startsMappedTerm = (term: string): boolean => MAPPED_TERMS.some((mapped) => mapped.startsWith(term));

// No ORDER BY: SQLite would sort each project's rows, sections included, before the first one, past any budget. The
// order only decides which pages a cut read leaves out; the index gives (project, slug).
const PAGES_SQL = `SELECT k.id, k.project_id, tracked_project.name AS project_name, k.title, k.sections_json,
    k.version, k.updated_at
  FROM ${perTrackedProjectRow("idx_knowledge_pages_project_slug", "k")}
  WHERE k.version > 0`;

function toWord({ terms }: QueryWord): Word {
  // A sigma's lower case depends on its place in the word, so folding a whole text can differ from folding a token.
  return { terms, plain: terms.filter((term) => !startsMappedTerm(term) && !/[σς]/u.test(term)) };
}

function possibleWords(words: readonly Word[], text: string): Word[] {
  const folded = text.normalize("NFKC").toLowerCase();
  return words.filter((word) => word.plain.every((term) => folded.includes(term)));
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** Title matches first, then the section holding the most words, then the newest; the ID makes the order total. */
function compareMatches(a: Match, b: Match): number {
  return (
    Number(b.titleMatched) - Number(a.titleMatched) ||
    b.best - a.best ||
    compareText(b.row.updated_at, a.row.updated_at) ||
    compareText(a.row.id, b.row.id)
  );
}

function toItem(
  { row, sections, isUnreadable, titleMatched, ranked }: Match,
  needsReview: boolean,
): KnowledgePageSearchItem {
  const counts = new Map<string, number>();
  for (const { heading } of sections) {
    const key = knowledgePageHeadingKey(heading);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  // A title match takes one of the page's rows (it opens at the top).
  const listed = ranked.slice(0, ROWS_PER_PAGE - (titleMatched ? 1 : 0));
  const moreSections = ranked.length - listed.length;
  return {
    pageId: row.id,
    projectId: row.project_id,
    projectName: row.project_name,
    title: row.title,
    version: row.version,
    titleMatched,
    ...(isUnreadable ? { unreadable: ["sections" as const] } : {}),
    sections: listed.map(({ index, words }) => {
      const { heading, content } = sections[index]!;
      return {
        index,
        heading,
        headingUnique: counts.get(knowledgePageHeadingKey(heading)) === 1,
        excerpt: excerptAround(
          content,
          [...words].flatMap((word) => word.terms),
          EXCERPT_CHARS,
          EXCERPT_LEAD,
        ),
      };
    }),
    ...(moreSections > 0 ? { moreSections } : {}),
    ...(needsReview ? { needsReview } : {}),
  };
}

/** The best matches as they are listed. Which of them have a source to check is read for these alone. */
function toItems(db: DatabaseSync, matches: Match[]): KnowledgePageSearchItem[] {
  const listed = matches.sort(compareMatches).slice(0, PAGE_RESULTS);
  if (listed.length === 0) return [];
  const needsReview = pagesToReview(
    db,
    listed.map(({ row }) => row),
    (behind) =>
      readPagesById(
        db,
        behind.map(({ id }) => id),
      ),
  );
  return listed.map((match) => toItem(match, needsReview(match.row)));
}

interface Scan {
  matches: Match[];
  /** Characters read, as the budget counts them. */
  used: number;
  /** The budget ran out before the last page. */
  cut: boolean;
  /** Pages that did not match, and whose sections nobody can read. */
  unreadable: number;
}

/** The pages of `rows` with all of `words`, as far as `budget` goes. */
function scanPages(rows: Iterable<PageRow>, words: readonly Word[], budget: number): Scan {
  let used = 0;
  const hits = (text: string): Set<Word> => {
    const candidates = possibleWords(words, text);
    if (candidates.length === 0) return new Set();
    used += TOKENIZE_COST * text.length;
    const tokens = new Set(tokenize(text));
    return new Set(candidates.filter((word) => word.terms.every((term) => hasTerm(tokens, term))));
  };
  const matches: Match[] = [];
  let unreadable = 0;
  for (const row of rows) {
    if (used >= budget) return { matches, used, cut: true, unreadable };
    used += ROW_COST + row.title.length + row.sections_json.length;
    // Sections nobody can read may hold the words, so each such page is counted until its title answers.
    const isUnreadable = hasUnreadableSections(row.sections_json);
    unreadable += Number(isUnreadable);
    // Stored JSON writes letters and digits as themselves unless it was written with \u escapes, so the page can be
    // refused before it is parsed.
    const escaped = row.sections_json.includes("\\u");
    if (!escaped && possibleWords(words, `${row.title}\n${row.sections_json}`).length < words.length) continue;
    const inTitle = hits(row.title);
    const sections = parseStoredSections(row.sections_json);
    const own = sections.map((section, index) => ({ index, words: hits(`${section.heading}\n${section.content}`) }));
    if (!words.every((word) => inTitle.has(word) || own.some((section) => section.words.has(word)))) continue;
    const ranked = own
      .filter((section) => section.words.size > 0)
      .sort((a, b) => b.words.size - a.words.size || a.index - b.index);
    unreadable -= Number(isUnreadable);
    matches.push({
      row,
      sections,
      isUnreadable,
      titleMatched: inTitle.size === words.length,
      best: ranked[0]?.words.size ?? 0,
      ranked,
    });
  }
  return { matches, used, cut: false, unreadable };
}

/**
 * The current version of the tracked projects' pages that hold every word of the query, each word within one text (the
 * title, or one section's heading and content), read at one moment. `budget` is in characters read (`ROW_COST` a row,
 * `TOKENIZE_COST` more for a text split into tokens); past it the answer says it is partial.
 */
export function searchKnowledgePages(
  db: DatabaseSync,
  query: string,
  budget = PAGE_SEARCH_WORK_BUDGET,
): KnowledgePageSearchResult {
  const words = parseQueryWords(query).map(toWord);
  if (words.length === 0) return { outcome: "knowledge_page_search", items: [], completeness: COMPLETE };
  return runReadTransaction(db, () => {
    const rows = db.prepare(PAGES_SQL).iterate() as Iterable<unknown> as Iterable<PageRow>;
    const { matches, used, cut, unreadable } = scanPages(rows, words, budget);
    const items = toItems(db, matches);
    const morePages = matches.length - items.length;
    return {
      outcome: "knowledge_page_search",
      items,
      ...(morePages > 0 && !cut ? { morePages } : {}),
      ...(unreadable > 0 ? { unreadablePages: unreadable } : {}),
      completeness: cut ? windowHit("knowledgePages.search", used, budget, "work_budget") : COMPLETE,
    };
  });
}
