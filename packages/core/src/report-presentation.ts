import type { ReportSummary, ReportSummaryBlock } from "./index.js";
import type { Completeness } from "./query-contract.js";

export const REPORT_SOURCE_SESSION_LIMIT = 10_000;
export const REPORT_BLOCK_SOURCE_SESSION_LIMIT = 100;

export const REPORT_SECTION_KEYS = [
  "themes",
  "highlights",
  "verification",
  "comparison",
  "risks",
  "decisions",
  "nextSteps",
] as const;
export type ReportSectionKey = (typeof REPORT_SECTION_KEYS)[number];
export interface ReportPresentationState {
  pinned: ReportSectionKey[];
  hidden: ReportSectionKey[];
  overrides: Array<{ section: ReportSectionKey; ordinal: number; title: string; detail: string }>;
}
export interface ReportPresentation {
  outcome: "report_presentation";
  summaryId: string;
  revision: number;
  state: ReportPresentationState;
  updatedAt?: string;
  /** The newest revisions; `historyCompleteness.nextCursor` reads older ones through the history read. */
  history: ReportPresentationHistoryEntry[];
  historyCompleteness: Completeness;
}
export interface ReportPresentationHistoryEntry {
  revision: number;
  createdAt: string;
  actor: "web";
}
export interface ReportPresentationHistoryPage {
  items: ReportPresentationHistoryEntry[];
  completeness: Completeness;
}
export type ReportPresentationHistoryResult =
  | ({ outcome: "report_presentation_history"; summaryId: string } & ReportPresentationHistoryPage)
  | { outcome: "invalid_cursor"; reason: string };
export interface ReportPresentationExport {
  outcome: "report_presentation_export";
  summaryId: string;
  revision: number;
  filename: string;
  content: string;
}
export interface ProjectedReportSection {
  key: ReportSectionKey;
  blocks: Array<ReportSummaryBlock & { ordinal: number; edited: boolean }>;
  pinned: boolean;
}

export function cloneReportPresentationState(state: ReportPresentationState): ReportPresentationState {
  return {
    pinned: [...state.pinned],
    hidden: [...state.hidden],
    overrides: state.overrides.map((item) => ({ ...item })),
  };
}

export function emptyReportPresentation(): ReportPresentationState {
  return { pinned: [], hidden: [], overrides: [] };
}

export function projectReportSummary(summary: ReportSummary, state: ReportPresentationState): ProjectedReportSection[] {
  const hidden = new Set(state.hidden),
    pinned = new Set(state.pinned);
  const overrides = new Map(state.overrides.map((item) => [`${item.section}:${item.ordinal}`, item]));
  return [...state.pinned, ...REPORT_SECTION_KEYS.filter((key) => !pinned.has(key))]
    .filter((key) => !hidden.has(key) && summary[key].length > 0)
    .map((key) => ({
      key,
      pinned: pinned.has(key),
      blocks: summary[key].map((block, ordinal) => {
        const override = overrides.get(`${key}:${ordinal}`);
        return {
          ...block,
          title: override?.title ?? block.title,
          detail: override?.detail ?? block.detail,
          sourceSessionIds: [...block.sourceSessionIds],
          ordinal,
          edited: Boolean(override),
        };
      }),
    }));
}
