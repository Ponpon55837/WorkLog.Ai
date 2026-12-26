import type { ReportSummary, ReportSummaryBlock, SessionVerificationFilter } from "./index.js";

/** A summary saved under this prompt version, in the shape below, is read and written as one paragraph per work. */
export const WORK_REPORT_PROMPT_VERSION = "report-synthesis-v5";

const EMPTY_SECTIONS = ["themes", "verification", "comparison", "nextSteps"] as const;
type ReportBlockSection = "highlights" | (typeof EMPTY_SECTIONS)[number];
type WorkReportBlocks = Record<ReportBlockSection, ReportSummaryBlock[]>;

export type WorkReportProblem =
  | { code: "section_not_empty"; section: (typeof EMPTY_SECTIONS)[number] }
  | { code: "no_source" | "shared_source"; blockIndex: number };

/**
 * Where one work stands now, read from its records: `failure_left` is a last record that passed or was not checked after
 * an earlier failed or unfinished one nothing later picks up, and `unknown` is a work whose records cannot all be read.
 */
export type ReportWorkState = "in_progress" | "failed" | "failure_left" | "open" | "done" | "unknown";

/**
 * When a record came, against the start of the report: made after it, changed after it, already there, or `unknown`
 * where this database cannot tell.
 */
export type ReportRecordWhen = "new" | "changed" | "before" | "unknown";

export interface ReportLaterRecord {
  sessionId: string;
  title: string;
  verification: SessionVerificationFilter;
  when: ReportRecordWhen;
}

export interface ReportWork {
  /** The index of this work's block in `highlights`. */
  ordinal: number;
  state: ReportWorkState;
  /** The state of the newest record; absent where no record of the work can be read. */
  verification?: SessionVerificationFilter;
  /** Earlier failed or unfinished records nothing later picks up. */
  leftCount: number;
  /** More records continue this work than were read, so what came later is not all here. */
  laterUnread: boolean;
  /**
   * When the newest record is not one the block cites: its title and when it came, and the state of the block's newest
   * record as the report read it, left out where that record may have changed since.
   */
  since?: { title: string; when: ReportRecordWhen; then?: SessionVerificationFilter };
  /** The index of the work whose block cites the record that follows this work's newest one. */
  continuedIn?: number;
  /** The newest records of the work outside its block that came or changed after the report, newest first. */
  later: ReportLaterRecord[];
  laterOmitted: number;
  /** Open items of the newest record. */
  openItems: string[];
  openItemsOmitted: number;
  /** Open items left on the work's earlier records. */
  earlierOpenItems: number;
  gaps: string[];
  gapCount: number;
  /** The newest record's branch and first files, for a work that is not finished. */
  branch?: string;
  files: string[];
  fileCount: number;
  projectName?: string;
  completedAt?: string;
}

export interface ReportOtherSource {
  sessionId: string;
  title: string;
  projectName: string;
  verification: SessionVerificationFilter;
  /** The newest record that continues this one. */
  next?: { title: string; verification: SessionVerificationFilter };
  /** Open items of that record, or of this one when nothing continues it. */
  openItems: number;
}

export interface ReportUnhandledItem {
  sessionTitle: string;
  text: string;
}

export interface ReportWorks {
  /** One entry per `highlights` block, in the report's order. */
  works: ReportWork[];
  /** The report's sources that no work cites, newest first; the rest are counted below. */
  others: ReportOtherSource[];
  othersOmitted: Array<{ projectName: string; count: number; unfinished: number }>;
  voided: number;
  /** Sources whose record is not on this computer or whose project is not tracked. */
  unreadable: number;
  /**
   * Open items no work states and no later record is recorded to take up; empty when the later records were not all
   * read.
   */
  unhandled: ReportUnhandledItem[];
  unhandledOmitted: number;
  /** Every source the report was made from, each in exactly one block or counted above. */
  sourceCount: number;
  /** The database cannot tell which records came after the report. */
  laterUnknown: boolean;
  readAt: string;
}

/** Why a summary cannot be read as works: a section it does not use, a block without a source, or a source in two. */
export function workReportProblems(summary: WorkReportBlocks): WorkReportProblem[] {
  const owner = new Map<string, number>();
  return [
    ...EMPTY_SECTIONS.flatMap((section): WorkReportProblem[] =>
      summary[section].length > 0 ? [{ code: "section_not_empty", section }] : [],
    ),
    ...summary.highlights.flatMap((block, blockIndex): WorkReportProblem[] => {
      if (block.sourceSessionIds.length === 0) return [{ code: "no_source", blockIndex }];
      let shared = false;
      for (const id of block.sourceSessionIds) {
        if (!owner.has(id)) owner.set(id, blockIndex);
        else if (owner.get(id) !== blockIndex) shared = true;
      }
      return shared ? [{ code: "shared_source", blockIndex }] : [];
    }),
  ];
}

export function isWorkReport(summary: Pick<ReportSummary, "promptVersion"> & WorkReportBlocks): boolean {
  return summary.promptVersion === WORK_REPORT_PROMPT_VERSION && workReportProblems(summary).length === 0;
}

/**
 * A number shared by the Sessions that the links join, for those joined to at least one other of the list. Numbers
 * follow the list's order, so every page cut from one list gets the same ones.
 */
export function continuationKeys(
  ids: readonly string[],
  links: ReadonlyArray<{ sessionId: string; relatedSessionId: string }>,
): Map<string, number> {
  const root = new Map(ids.map((id) => [id, id]));
  const find = (id: string): string => {
    let at = id;
    while (root.get(at) !== at) {
      root.set(at, root.get(root.get(at)!)!);
      at = root.get(at)!;
    }
    return at;
  };
  const joined = new Set<string>();
  for (const { sessionId, relatedSessionId } of links) {
    if (sessionId === relatedSessionId || !root.has(sessionId) || !root.has(relatedSessionId)) continue;
    root.set(find(sessionId), find(relatedSessionId));
    joined.add(sessionId).add(relatedSessionId);
  }
  const numbers = new Map<string, number>();
  return new Map(
    ids.flatMap((id): Array<[string, number]> => {
      if (!joined.has(id)) return [];
      const group = find(id);
      if (!numbers.has(group)) numbers.set(group, numbers.size + 1);
      return [[id, numbers.get(group)!]];
    }),
  );
}
