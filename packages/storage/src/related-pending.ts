import type { DatabaseSync } from "node:sqlite";
import { identifiersIn, issueSpansIn } from "./outstanding-item-relevance.js";
import type { OutstandingItemFocus } from "./outstanding-item-service.js";
import { normalizePath, parseQueryWords, type PathContext } from "./search-text.js";

/** What a request compares pending items with, normalized and cut to the caller limits. */
export interface RelatedPendingQuestion {
  terms: string[];
  paths: string[];
  sources: string[];
  identifiers: Set<string>;
  nextStepSpans: Array<ReturnType<typeof issueSpansIn>>;
}

const TASK_CHARACTERS = 2_000;
const MAX_TERMS = 24;
const MAX_PATHS = 20;
const MAX_SOURCES = 20;

function firstDistinct<T>(values: Iterable<T>, count: number): T[] {
  return [...new Set(values)].slice(0, count);
}

function pathContexts(db: DatabaseSync, projectId: string | undefined): PathContext[] {
  return db
    .prepare(
      `SELECT name, root_path AS rootPath FROM projects WHERE status = 'tracked' ${projectId ? "AND id = ?" : ""}`,
    )
    .all(...(projectId ? [projectId] : [])) as unknown as PathContext[];
}

/** Undefined when the request names nothing to compare with. */
export function relatedPendingQuestion(
  db: DatabaseSync,
  input: OutstandingItemFocus,
): RelatedPendingQuestion | undefined {
  const words = parseQueryWords((input.task ?? "").slice(0, TASK_CHARACTERS));
  const projects = input.paths?.length ? pathContexts(db, input.projectId) : [];
  const question: RelatedPendingQuestion = {
    terms: firstDistinct(
      words.flatMap((word) => word.terms),
      MAX_TERMS,
    ),
    paths: firstDistinct((input.paths ?? []).map((path) => normalizePath(path, projects)).filter(Boolean), MAX_PATHS),
    sources: firstDistinct(input.sourceSessionIds ?? [], MAX_SOURCES),
    identifiers: identifiersIn(input.identifierText ?? ""),
    nextStepSpans: (input.nextSteps ?? []).map(issueSpansIn),
  };
  const { terms, paths, sources, identifiers, nextStepSpans } = question;
  return terms.length || paths.length || sources.length || identifiers.size || nextStepSpans.some((s) => s.length)
    ? question
    : undefined;
}
