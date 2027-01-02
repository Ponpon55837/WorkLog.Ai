/** A stored Knowledge page and its position, in the forms its readers and its writes share. */
import {
  decode,
  type KnowledgePageAuthor,
  type KnowledgePageRecord,
  type KnowledgePageSection,
  type Read,
  type Unreadable,
} from "@work-intelligence/core";
import { hasUnreadableBasis } from "./knowledge-page-progress.js";
import { NEWEST_REQUEST_SQL, PENDING_REQUESTS_SQL, REQUEST_COUNT_SQL } from "./knowledge-page-requests.js";
import { compareSqlText } from "./sql-text-order.js";
import { CELLS } from "./stored-cells.js";
import { withoutWord } from "./stored-json.js";

export type PageRow = {
  id: string;
  project_id: string;
  slug: string;
  title: string;
  question: string;
  sections_json: string;
  version: number;
  sourced_through: string | null;
  /** The time of the newest pending update request. */
  update_requested_at: string | null;
  /** The pending update requests a record shows (`PENDING_REQUESTS_SQL`). */
  pending_requests_json: string;
  /** How many update requests are pending, shown or not. */
  pending_requests: number;
  last_author: KnowledgePageAuthor | null;
  created_at: string;
  updated_at: string;
  checked_through_session_id: string | null;
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
  reviewed_through_revision: number;
  review_basis_json: string | null;
  source_marks_json: string | null;
};

/** What a page record and its text are made of. */
export const PAGE_BODY_COLUMNS = [
  "id",
  "project_id",
  "slug",
  "title",
  "question",
  "sections_json",
  "version",
  "sourced_through",
  "review_basis_json",
  "update_requested_at",
  "pending_requests_json",
  "pending_requests",
  "last_author",
  "created_at",
  "updated_at",
  "checked_through_session_id",
  "source_marks_json",
] as const satisfies ReadonlyArray<keyof PageRow>;

/** With how far the page's Sessions have been read. */
export const PAGE_COLUMNS = [
  ...PAGE_BODY_COLUMNS,
  "covered_through_completed_at",
  "covered_through_session_id",
  "reviewed_through_revision",
] as const satisfies ReadonlyArray<keyof PageRow>;

const DERIVED_COLUMNS: Partial<Record<keyof PageRow, string>> = {
  update_requested_at: NEWEST_REQUEST_SQL("k.id"),
  pending_requests_json: PENDING_REQUESTS_SQL("k.id"),
  pending_requests: REQUEST_COUNT_SQL("k.id"),
};

/** `columns` of `knowledge_pages k`: a page and its requests are read in one statement, so they are of one moment. */
export function pageColumnsSql(columns: ReadonlyArray<keyof PageRow>): string {
  return columns
    .map((column) => (column in DERIVED_COLUMNS ? `${DERIVED_COLUMNS[column]} AS ${column}` : `k.${column}`))
    .join(", ");
}

export type PageBodyRow = Pick<PageRow, (typeof PAGE_BODY_COLUMNS)[number]>;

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
export function parseStoredSections(
  json: string | null,
): Exclude<Read<StoredKnowledgePageSection[]>, { kind: "absent" }> {
  const read = decode(CELLS.knowledge_pages.sections_json, json);
  if (read.kind === "unreadable") return read;
  const stored = (read.kind === "value" ? read.value : []) as StoredKnowledgePageSection[];
  return {
    kind: "value",
    value: stored.map(({ heading, content, sourceSessionIds, ...rest }) => ({
      heading,
      content,
      sourceSessionIds: sourceSessionIds ?? [],
      ...rest,
    })),
  };
}

/** The sections somebody can read: none of a text nobody can, for a reader that needs no word of it (`withoutWord`). */
export const knownSections = (
  json: string | null,
  why: Parameters<typeof withoutWord>[1],
): StoredKnowledgePageSection[] => withoutWord(parseStoredSections(json), why) ?? [];

export const hasUnreadableSections = (json: string): boolean => parseStoredSections(json).kind === "unreadable";

/** The sections a record shows, and the mark where nobody can read them. */
export function shownSections(json: string): { sections: StoredKnowledgePageSection[] } & Unreadable<"sections"> {
  const read = parseStoredSections(json);
  return read.kind === "value" ? { sections: read.value } : { sections: [], unreadable: ["sections"] };
}

/**
 * What a page says where nobody can read its sections, or what it was compared with: whether a source of theirs needs a
 * check is then not known.
 */
export function unreadablePageFields(
  row: Pick<PageRow, "sections_json" | "review_basis_json">,
): Pick<KnowledgePageRecord, "unreadable" | "needsReview"> {
  const unreadable: NonNullable<KnowledgePageRecord["unreadable"]> = [
    ...(hasUnreadableSections(row.sections_json) ? (["sections"] as const) : []),
    ...(hasUnreadableBasis(row.review_basis_json) ? (["reviewBasis"] as const) : []),
  ];
  return unreadable.length > 0 ? { unreadable, needsReview: true } : {};
}

/** Equal for two stored texts exactly when their readers see the same sections, or neither can be read and both say the same. */
export function sectionsText(json: string): string {
  const read = parseStoredSections(json);
  return read.kind === "value" ? JSON.stringify(read.value) : read.text;
}

/** The sections by what they cite. Each caller says what it does where nobody can read them: that is not citing nothing. */
export function citingSections(row: Pick<PageRow, "sections_json">): StoredKnowledgePageSection[] | "unreadable" {
  const read = parseStoredSections(row.sections_json);
  return read.kind === "value" ? read.value : "unreadable";
}

/** The sections of the pages whose sections can be read, by page: a page left out is one whose sections nobody can read. */
export function readableSections(
  rows: ReadonlyArray<Pick<PageRow, "id" | "sections_json">>,
): Map<string, StoredKnowledgePageSection[]> {
  return new Map(
    rows.flatMap((row) => {
      const sections = citingSections(row);
      return sections === "unreadable" ? [] : [[row.id, sections] as const];
    }),
  );
}

export function publicSection(section: StoredKnowledgePageSection): KnowledgePageSection {
  return { heading: section.heading, content: section.content, sourceSessionIds: section.sourceSessionIds };
}

export function citedSessionIds(sections: readonly KnowledgePageSection[]): string[] {
  return [...new Set(sections.flatMap((section) => section.sourceSessionIds))];
}
