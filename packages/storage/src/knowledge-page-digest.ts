/** What a context shows of a project's Knowledge pages, within its character budget. */
import type {
  KnowledgePageDigest,
  KnowledgePageRecord,
  KnowledgePageReviewSection,
  KnowledgePageSection,
} from "@work-intelligence/core";
import { sliceWholeCharacters } from "@work-intelligence/shared";
import { citedSessionIds } from "./knowledge-page-row.js";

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

function renderKnowledgePage(sections: readonly KnowledgePageSection[], includeSourceIds = true): string {
  return sections
    .map((section) => {
      const sources =
        includeSourceIds && section.sourceSessionIds.length > 0
          ? `\n\n來源：${section.sourceSessionIds.join("、")}`
          : "";
      return `## ${section.heading}\n\n${section.content}${sources}`;
    })
    .join("\n\n");
}

/** `pages` in the order they are shown, written ones only. */
export function digestKnowledgePages(pages: readonly KnowledgePageRecord[]): KnowledgePageDigest[] {
  let remaining = DIGEST_TOTAL_CHARS;
  let remainingReviewSources = DIGEST_REVIEW_SOURCE_LIMIT;
  const digests: KnowledgePageDigest[] = [];
  const sourceIdsByPage = new Map<string, { sourceSessionIds: string[]; omittedCount: number }>();
  let remainingSourceIds = DIGEST_SOURCE_SESSION_LIMIT;
  const sourceIdOrder = [...pages.filter((page) => page.needsReview), ...pages.filter((page) => !page.needsReview)];
  for (const page of sourceIdOrder) {
    const sourceSessionIds = citedSessionIds(page.sections);
    const included = sourceSessionIds.slice(0, remainingSourceIds);
    remainingSourceIds -= included.length;
    sourceIdsByPage.set(page.id, {
      sourceSessionIds: included,
      omittedCount: sourceSessionIds.length - included.length,
    });
  }
  for (const page of pages) {
    if (remaining <= 0) {
      break;
    }
    const rendered = renderKnowledgePage(page.sections, false);
    const limit = Math.min(DIGEST_PAGE_CHARS, remaining);
    const bounded = truncateAtSentenceBoundary(rendered, limit);
    const content = bounded.text;
    remaining -= content.length;
    const reviewSections = page.needsReview
      ? limitKnowledgePageReviewSections(page.reviewSections ?? [], remainingReviewSources)
      : undefined;
    remainingReviewSources -= reviewSections?.reduce((count, section) => count + section.sources.length, 0) ?? 0;
    const sourceIds = sourceIdsByPage.get(page.id)!;
    digests.push({
      slug: page.slug,
      title: page.title,
      status: page.status,
      newSessionCount: page.newSessionCount,
      updatedAt: page.updatedAt,
      content,
      sourceSessionIds: sourceIds.sourceSessionIds,
      ...(sourceIds.omittedCount > 0 ? { sourceSessionIdsOmittedCount: sourceIds.omittedCount } : {}),
      truncated: bounded.truncated,
      ...(page.needsReview ? { needsReview: true, reviewSections } : {}),
    });
  }
  return digests;
}
