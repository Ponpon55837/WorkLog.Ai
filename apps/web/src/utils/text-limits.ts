import {
  KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT,
  MAX_APPLIES_TO_ENTRIES,
  MAX_APPLIES_TO_ENTRY_LENGTH,
  PROJECT_NAME_MAX_LENGTH,
  VERIFICATION_GAP_MAX_LENGTH,
  VERIFICATION_GAPS_MAX_ITEMS,
} from "@work-intelligence/core";
import { formatCount } from "./format";
import { t } from "../i18n";

/** How long the server lets each text be; text-limits.test.ts holds every one against its schema. */
export const TEXT_LIMITS = {
  projectName: PROJECT_NAME_MAX_LENGTH,
  folder: 1_000,
  repositoryUrl: 500,
  workTitle: 300,
  workSummary: 20_000,
  verificationSummary: 2_000,
  knowledgeTitle: 300,
  knowledgeBody: 20_000,
  pageTitle: 80,
  pageSlug: 40,
  pageQuestion: 300,
  pageHeading: 120,
  pageContent: 4_000,
  voidReason: 1_000,
  reportTitle: 300,
  reportDetail: 4_000,
  usageFolder: 1_024,
  search: 500,
  /** One text for three searches: the least any of them takes. */
  searchMenu: 200,
} as const;

interface ListLimit {
  items: number;
  length: number;
}

/** The same for the fields that hold several entries. */
export const LIST_LIMITS = {
  workSection: { items: 20, length: 4_000 },
  verificationGaps: { items: VERIFICATION_GAPS_MAX_ITEMS, length: VERIFICATION_GAP_MAX_LENGTH },
  tags: { items: 30, length: 80 },
  references: { items: 30, length: 1_000 },
  appliesTo: { items: MAX_APPLIES_TO_ENTRIES, length: MAX_APPLIES_TO_ENTRY_LENGTH },
  pageSources: { items: KNOWLEDGE_PAGE_SECTION_SOURCE_LIMIT, length: 200 },
} as const satisfies Record<string, ListLimit>;

/** What to say of a text too long to be stored, counted as the server counts it: trimmed. Empty when it fits. */
export function overLimitText(text: string, limit: number): string {
  const count = text.trim().length;
  return count > limit ? t("common.textOverLimit", { count: formatCount(count), limit: formatCount(limit) }) : "";
}

/** The same for a list, which has no single number to compare: its field and both limits. */
export function overListLimitText(label: string, entries: readonly string[] = [], limit: ListLimit): string {
  if (entries.length <= limit.items && entries.every((entry) => entry.length <= limit.length)) return "";
  return t("common.listOverLimit", {
    field: label,
    items: formatCount(limit.items),
    length: formatCount(limit.length),
  });
}
