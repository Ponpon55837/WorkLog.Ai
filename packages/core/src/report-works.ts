import type { ReportSummary, ReportSummaryBlock, SessionVerificationFilter } from "./index.js";
import type { ReportSourceNotice } from "./report-presentation.js";
import type { Unreadable } from "./stored-cell.js";

/** A summary saved under this prompt version, in the shape below, is read and written as one paragraph per work. */
export const WORK_REPORT_PROMPT_VERSION = "report-synthesis-v5";

const EMPTY_SECTIONS = ["themes", "verification", "comparison", "nextSteps"] as const;
type ReportBlockSection = "highlights" | (typeof EMPTY_SECTIONS)[number];
type WorkReportBlocks = Record<ReportBlockSection, ReportSummaryBlock[]>;

export type WorkReportProblem =
  | { code: "section_not_empty"; section: (typeof EMPTY_SECTIONS)[number] }
  | { code: "no_source" | "shared_source"; blockIndex: number };

/**
 * Where one work stands now, read from all of its records: `failure_left` is a last record that passed or was not checked
 * after an earlier failed or unfinished one nothing later picks up, and `unknown` is a work that would read as done but
 * whose records cannot all be seen.
 */
export type ReportWorkState = "in_progress" | "failed" | "failure_left" | "open" | "done" | "unknown";

/**
 * When a record came, against the start of the report: made after it, changed after it, already there, or `unknown`
 * where this database cannot tell.
 */
export type ReportRecordWhen = "new" | "changed" | "before" | "unknown";

export interface ReportLaterRecord extends Unreadable<"verification"> {
  sessionId: string;
  title: string;
  verification: SessionVerificationFilter;
  when: ReportRecordWhen;
}

export interface ReportWork extends Unreadable<"changedFiles" | "verification"> {
  /** The index of this work's block in `highlights`. */
  ordinal: number;
  state: ReportWorkState;
  /**
   * The state of the newest record, `partial` where it passed but the work still has something nothing checked; absent
   * where no record of the work can be read, or not what the newest says of it. With `verification` in `unreadable`
   * nobody can read what some record of the work says of it, so a pass here may have left something unchecked.
   */
  verification?: SessionVerificationFilter;
  /** Earlier failed or unfinished records nothing later picks up. */
  leftCount: number;
  /** More records continue this work than were read, so what came later is not all here. */
  laterUnread: boolean;
  /**
   * When the newest record is not one the block cites: its title and when it came, and the state of the block's newest
   * record as the report read it, left out where that record may have changed since or nobody can read it.
   */
  since?: { title: string; when: ReportRecordWhen; then?: SessionVerificationFilter };
  /** The index of the work whose block cites the record that follows this work's newest one. */
  continuedIn?: number;
  /** The newest records of the work that came or changed after the report, its block's own included, newest first. */
  later: ReportLaterRecord[];
  /**
   * The open items of every record of the work, newest record first. A record another work states first is left to it, so
   * each item is stated once in the report.
   */
  openItems: string[];
  openItemsOmitted: number;
  /** What the newest record says was not checked. */
  gaps: string[];
  gapCount: number;
  /** What only an earlier record says was not checked: nothing later mentions it. */
  earlierGaps: string[];
  earlierGapCount: number;
  /** The newest record's branch and first files, for a work that is not finished. */
  branch?: string;
  files: string[];
  fileCount: number;
  projectName?: string;
  completedAt?: string;
}

export interface ReportOtherSource extends Unreadable<"verification"> {
  sessionId: string;
  title: string;
  projectName: string;
  /** Its own state where a later record continues it (`next`); else the state of the work read, and marked, as a block's is. */
  verification: SessionVerificationFilter;
  /** The newest record that continues this one and no block cites, with the state of the work. */
  next?: { title: string; verification: SessionVerificationFilter } & Unreadable<"verification">;
  /** As a work's state, over this record and what continues it that no block cites. */
  state: ReportWorkState;
  leftCount: number;
  /** The index of the work whose block cites what follows. */
  continuedIn?: number;
  /** The open items of those records that no work and no other line counts. */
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
  /** Open items no work states and no listed other source counts; empty when the later records were not all read. */
  unhandled: ReportUnhandledItem[];
  unhandledOmitted: number;
  /** Every source the report was made from, each in exactly one block or counted above. */
  sourceCount: number;
  /** The distinct records of all the works that came or changed after the report, those no work lists included. */
  laterCount: number;
  /**
   * The records of the report's period and scope that are in progress now and that no work or listed source leads to;
   * answered for an export only. "unreadable": nobody can read which days the period has.
   */
  running?: { titles: string[]; total: number } | "unreadable";
  /** The sources of the request not confirmed unchanged since the report, answered for an export only. */
  requestedNotices?: ReportSourceNotice[];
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
