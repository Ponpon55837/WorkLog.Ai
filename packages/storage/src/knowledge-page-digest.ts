/** What a context shows of a project's Knowledge pages, within its character budget. */
import type {
  KnowledgePageDigest,
  KnowledgePageRecord,
  KnowledgePageReviewSection,
  KnowledgePageSection,
  KnowledgePageUnreadable,
} from "@work-intelligence/core";
import { sliceWholeCharacters } from "@work-intelligence/shared";
import { citedSessionIds, knownSections, type PageBodyRow } from "./knowledge-page-row.js";

const DIGEST_PAGE_CHARS = 1_500;
const DIGEST_TOTAL_CHARS = 4_500;
const DIGEST_REVIEW_SOURCE_LIMIT = 8;
const DIGEST_SOURCE_SESSION_LIMIT = 8;

function truncateAtSentenceBoundary(text: string, limit: number): { text: string; truncated: boolean } {
  if (text.length <= limit) return { text, truncated: false };
  const prefix = sliceWholeCharacters(text, 0, Math.max(0, limit - 1));
  const sentenceEnds = /(?:[。！？!?]+|\.(?=\s|$)|\n{2,})/gu;
  let boundary = 0;
  for (const match of prefix.matchAll(sentenceEnds)) {
    boundary = (match.index ?? 0) + match[0].length;
  }
  if (boundary > 0) return { text: `${prefix.slice(0, boundary).trimEnd()}…`, truncated: true };
  const wordBoundary = prefix.search(/\s+[^\s]*$/u);
  const safeEnd = wordBoundary > 0 ? wordBoundary : prefix.length;
  return { text: `${prefix.slice(0, safeEnd).trimEnd()}…`, truncated: true };
}

export function limitKnowledgePageReviewSections(
  sections: readonly KnowledgePageReviewSection[],
  sourceLimit: number,
): KnowledgePageReviewSection[] {
  let remaining = Math.max(0, sourceLimit);
  const keptBySection = sections.map(() => 0);
  for (let index = 0; index < sections.length && remaining > 0; index += 1) {
    if (sections[index]!.sources.length > 0) {
      keptBySection[index] = 1;
      remaining -= 1;
    }
  }
  while (remaining > 0) {
    let added = false;
    for (let index = 0; index < sections.length && remaining > 0; index += 1) {
      if (keptBySection[index]! < sections[index]!.sources.length) {
        keptBySection[index] = keptBySection[index]! + 1;
        remaining -= 1;
        added = true;
      }
    }
    if (!added) break;
  }
  return sections.map((section, index) => {
    const sources = section.sources.slice(0, keptBySection[index]);
    const omittedSourceCount = (section.omittedSourceCount ?? 0) + section.sources.length - sources.length;
    const reasons = [...new Set([...(section.reasons ?? []), ...section.sources.flatMap((source) => source.reasons)])];
    return {
      heading: section.heading,
      sources,
      ...(omittedSourceCount > 0 ? { omittedSourceCount, reasons } : {}),
    };
  });
}

function renderKnowledgePage(sections: readonly KnowledgePageSection[]): string {
  return sections.map((section) => `## ${section.heading}\n\n${section.content}`).join("\n\n");
}

/** The source ids the pages shown have room for, those of a page with a source to check first. */
function sourceIdsOf(
  pages: readonly KnowledgePageRecord[],
): Map<string, Pick<KnowledgePageDigest, "sourceSessionIds" | "sourceSessionIdsOmittedCount">> {
  let remaining = DIGEST_SOURCE_SESSION_LIMIT;
  const inTurn = [...pages.filter((page) => page.needsReview), ...pages.filter((page) => !page.needsReview)];
  return new Map(
    inTurn.map((page) => {
      const cited = citedSessionIds(page.sections);
      const sourceSessionIds = cited.slice(0, remaining);
      const omitted = cited.length - sourceSessionIds.length;
      remaining -= sourceSessionIds.length;
      return [page.id, { sourceSessionIds, ...(omitted > 0 ? { sourceSessionIdsOmittedCount: omitted } : {}) }];
    }),
  );
}

/** A written page the text had no room for. */
export interface LeftOutKnowledgePage {
  slug: string;
  needsReview: boolean;
  unreadable?: KnowledgePageUnreadable[];
}

export interface KnowledgePageDigests {
  pages: KnowledgePageDigest[];
  leftOut: readonly LeftOutKnowledgePage[];
}

/**
 * `pages` in the order they are shown, written ones only. No page is taken once the text is full; `recordsOf` gives the
 * records of those shown, in their order, and `leftOutOf`, asked only then, the pages that are not among them.
 * Written pages = shown ⊎ left out.
 */
export function digestKnowledgePages(
  pages: Iterable<PageBodyRow>,
  recordsOf: (shown: readonly PageBodyRow[]) => readonly KnowledgePageRecord[],
  leftOutOf: (shown: readonly PageBodyRow[]) => readonly LeftOutKnowledgePage[],
): KnowledgePageDigests {
  const shown: Array<{ page: PageBodyRow; content: string; truncated: boolean }> = [];
  let remaining = DIGEST_TOTAL_CHARS;
  for (const page of pages) {
    const { text, truncated } = truncateAtSentenceBoundary(
      renderKnowledgePage(knownSections(page.sections_json, "beside")),
      Math.min(DIGEST_PAGE_CHARS, remaining),
    );
    shown.push({ page, content: text, truncated });
    remaining -= text.length;
    if (remaining <= 0) break;
  }
  const rows = shown.map(({ page }) => page);
  const records = recordsOf(rows);
  const leftOut = remaining <= 0 ? leftOutOf(rows) : [];
  const sourceIds = sourceIdsOf(records);
  let remainingReviewSources = DIGEST_REVIEW_SOURCE_LIMIT;
  const digests = records.map((page, index): KnowledgePageDigest => {
    const { content, truncated } = shown[index]!;
    const reviewSections = page.needsReview
      ? limitKnowledgePageReviewSections(page.reviewSections ?? [], remainingReviewSources)
      : undefined;
    remainingReviewSources -= reviewSections?.reduce((count, section) => count + section.sources.length, 0) ?? 0;
    return {
      slug: page.slug,
      title: page.title,
      status: page.status,
      newSessionCount: page.newSessionCount,
      updatedAt: page.updatedAt,
      content,
      ...sourceIds.get(page.id)!,
      truncated,
      ...(page.needsReview ? { needsReview: true, reviewSections } : {}),
      ...(page.unreadable ? { unreadable: page.unreadable } : {}),
    };
  });
  return { pages: digests, leftOut };
}
