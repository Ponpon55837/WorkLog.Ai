import type { ReportSummary, ReportSummaryBlock } from "./index.js";
import type { Unreadable } from "./stored-cell.js";
import type { CountedPage } from "./query-contract.js";
import type { ReportWorks } from "./report-works.js";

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
/**
 * Why a cited source is not confirmed as unchanged since the report started to be read: its content or void state was
 * written here since (`changed`), it is voided, it is not on this computer (`missing`), its project is not tracked
 * (`untracked`), or this database cannot tell (`unknown`: the report was not read here, or before 1.8).
 */
export type ReportSourceReason = "changed" | "voided" | "missing" | "untracked" | "unknown";
export interface ReportSourceNotice {
  sessionId: string;
  reason: ReportSourceReason;
}
export interface ReportPresentation extends Unreadable<"state" | "works" | "sources"> {
  outcome: "report_presentation";
  summaryId: string;
  revision: number;
  state: ReportPresentationState;
  updatedAt?: string;
  /** The newest revisions; `history.completeness.nextCursor` reads older ones through the history read. */
  history: ReportPresentationHistoryPage;
  /**
   * One entry per source not confirmed unchanged, in the report's order; empty means none changed, unless `unreadable`
   * names `sources`: then nobody can read which they are.
   */
  sources: ReportSourceNotice[];
  /** Only for a report written by work: each work and the other sources as the records stand now. */
  works?: ReportWorks;
}
export interface ReportPresentationHistoryEntry {
  revision: number;
  createdAt: string;
  actor: "web";
}
export type ReportPresentationHistoryPage = CountedPage<ReportPresentationHistoryEntry>;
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

/**
 * What a report's notices say of the sources one block cites: `known ∩ S_b`, in the block's order, each source once.
 * `unknown` is left out because it is said of the whole report, never of a block: without the order the report was read
 * at, every source still here, tracked and live has it, so a block without a notice is then not one without changes.
 */
export function blockSourceNoticesOf(
  sources: readonly ReportSourceNotice[],
): (block: Pick<ReportSummaryBlock, "sourceSessionIds">) => ReportSourceNotice[] {
  const known = new Map(
    sources.filter(({ reason }) => reason !== "unknown").map((notice) => [notice.sessionId, notice]),
  );
  return (block) => (known.size === 0 ? [] : [...new Set(block.sourceSessionIds)].flatMap((id) => known.get(id) ?? []));
}
