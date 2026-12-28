/** A stored Knowledge page and its position, in the forms its readers and its writes share. */
import type { KnowledgePageAuthor, KnowledgePageSection } from "@work-intelligence/core";
import { compareSqlText } from "./sql-text-order.js";
import { parseJson } from "./stored-json.js";

/** What a page record and its text are made of. */
export type PageBodyRow = {
  id: string;
  project_id: string;
  slug: string;
  title: string;
  question: string;
  sections_json: string;
  version: number;
  sourced_through: string | null;
  update_requested_at: string | null;
  last_author: KnowledgePageAuthor | null;
  created_at: string;
  updated_at: string;
  checked_through_session_id: string | null;
  source_marks_json: string | null;
};

export const PAGE_BODY_COLUMNS = `k.id, k.project_id, k.slug, k.title, k.question, k.sections_json, k.version,
  k.sourced_through, k.update_requested_at, k.last_author, k.created_at, k.updated_at, k.checked_through_session_id,
  k.source_marks_json`;

/** With how far the page's Sessions have been read. */
export type PageRow = PageBodyRow & {
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
  reviewed_through_revision: number;
  review_basis_json: string | null;
};

/** sourcedThrough: a string is that time, null is unknown, an absent key means the page's own sourced_through. */
export type StoredKnowledgePageSection = KnowledgePageSection & { sourcedThrough?: string | null };

export interface CompletedSessionCursor {
  id: string;
  completedAt: string;
}

/** Without an id, Sessions finished strictly after completedAt are new (pages saved before schema 34). */
export interface CoveragePoint {
  completedAt: string;
  id?: string;
}

/** The page's stored position; a page never written has none. */
export function sessionCoverage(row: PageRow): CoveragePoint | undefined {
  if (row.covered_through_completed_at === null) return undefined;
  return {
    completedAt: row.covered_through_completed_at,
    ...(row.covered_through_session_id !== null ? { id: row.covered_through_session_id } : {}),
  };
}

export function compareCursor(left: CompletedSessionCursor, right: CompletedSessionCursor): number {
  return compareSqlText(left.completedAt, right.completedAt) || compareSqlText(left.id, right.id);
}

/** The one reader of a `sections_json`. An imported section may lack its Sessions (or hold null): it cites none. */
export function parseStoredSections(json: string | null): StoredKnowledgePageSection[] {
  return parseJson<StoredKnowledgePageSection[]>(json, []).map(({ heading, content, sourceSessionIds, ...rest }) => ({
    heading,
    content,
    sourceSessionIds: sourceSessionIds ?? [],
    ...rest,
  }));
}

/** Equal for two stored texts exactly when their readers see the same sections. */
export function sectionsText(json: string): string {
  return JSON.stringify(parseStoredSections(json));
}

export function publicSections(row: PageRow): KnowledgePageSection[] {
  return parseStoredSections(row.sections_json).map(publicSection);
}

export function publicSection(section: StoredKnowledgePageSection): KnowledgePageSection {
  return { heading: section.heading, content: section.content, sourceSessionIds: section.sourceSessionIds };
}

export function citedSessionIds(sections: readonly KnowledgePageSection[]): string[] {
  return [...new Set(sections.flatMap((section) => section.sourceSessionIds))];
}
