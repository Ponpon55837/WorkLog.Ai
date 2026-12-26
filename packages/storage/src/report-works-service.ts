import type { DatabaseSync } from "node:sqlite";
import type {
  ReportRecordWhen,
  ReportSummary,
  ReportWork,
  ReportWorks,
  ReportWorkState,
  SessionVerificationFilter,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { parseChangedFiles, parseJson } from "./stored-json.js";
import {
  readReportProjectNames,
  readReportWorkDetails,
  readReportWorkItems,
  readReportWorkRows,
  readReportWorkTitles,
  type ReportWorkRow,
} from "./report-works-repository.js";
import { readReportWorkEdges } from "./query/link-candidates.js";

/**
 * The links one report follows past its own sources before it stops and says so. Each source may carry one link to
 * another of them on top, so a report of linked sources is not cut by its own size.
 */
const LATER_LINK_METER = 2_000;
const OTHER_SOURCE_LINES = 50;
const LATER_RECORD_LINES = 20;
const UNHANDLED_ITEM_LINES = 50;
const WORK_ITEM_LINES = 50;
const WORK_CLUE_LINES = 3;

const UNFINISHED: ReadonlySet<SessionVerificationFilter> = new Set(["failed", "in_progress"]);

export interface ReportWorksRequest {
  sourceSessionIds: readonly string[];
  /** NULL where this database did not see the report being read. */
  readRevision: number | null;
}

/** Newest first: by completion, then by the order this database wrote them in. */
function newestFirst(a: ReportWorkRow, b: ReportWorkRow): number {
  if (a.completed_at !== b.completed_at) return a.completed_at > b.completed_at ? -1 : 1;
  return b.walk_seq - a.walk_seq;
}

/** For each row, the newest row that continues it, however far down, or the row itself. */
function newestFrom(rows: readonly ReportWorkRow[], parents: ReadonlyMap<string, string[]>) {
  const latest = new Map<string, ReportWorkRow>();
  for (const row of rows) {
    if (latest.has(row.id)) continue;
    latest.set(row.id, row);
    for (const queue = [row.id]; queue.length > 0;) {
      for (const parent of parents.get(queue.pop()!) ?? []) {
        if (latest.has(parent)) continue;
        latest.set(parent, row);
        queue.push(parent);
      }
    }
  }
  return latest;
}

function workState(
  last: ReportWorkRow | undefined,
  leftCount: number,
  openCount: number,
  complete: boolean,
): ReportWorkState {
  if (!last) return "unknown";
  if (last.verification === "in_progress") return "in_progress";
  if (last.verification === "failed") return "failed";
  if (leftCount > 0) return "failure_left";
  if (openCount > 0) return "open";
  return complete ? "done" : "unknown";
}

/**
 * The report's works as their records stand now. Every state is computed here from the records and their links, never
 * from the report's text; the caller holds the read transaction.
 */
export function readReportWorks(
  db: DatabaseSync,
  summary: Pick<ReportSummary, "projectId" | "highlights">,
  request: ReportWorksRequest,
  meter = LATER_LINK_METER,
): ReportWorks {
  const sources = [...new Set(request.sourceSessionIds)];
  const blockOf = new Map(
    summary.highlights.flatMap((block, ordinal) => block.sourceSessionIds.map((id) => [id, ordinal] as const)),
  );
  const seeds = new Set(sources);
  const limit = meter + seeds.size;
  const edges = readReportWorkEdges(db, sources, summary.projectId, limit + 1);
  const reached = new Set(edges.flatMap(({ child }) => (seeds.has(child) ? [] : [child])));
  const complete = edges.length <= limit && reached.size <= meter;

  const rows = new Map(
    readReportWorkRows(db, [...sources, ...reached])
      .filter((row) => row.tracked)
      .map((row) => [row.id, row]),
  );
  const children = new Map<string, string[]>();
  const parents = new Map<string, string[]>();
  for (const { parent, child } of edges) {
    if (!rows.has(child)) continue;
    (children.get(parent) ?? children.set(parent, []).get(parent)!).push(child);
    (parents.get(child) ?? parents.set(child, []).get(child)!).push(parent);
  }
  const live = [...rows.values()].filter((row) => !row.voided).sort(newestFirst);
  const latest = newestFrom(live, parents);
  const nextOf = (id: string) => {
    const next = latest.get(id);
    return next && next.id !== id ? next : undefined;
  };

  const items = new Map<string, string[]>();
  for (const item of readReportWorkItems(
    db,
    live.map((row) => row.id),
  ))
    (items.get(item.sessionId) ?? items.set(item.sessionId, []).get(item.sessionId)!).push(item.text);

  const read = request.readRevision;
  const whenOf = (row: ReportWorkRow): ReportRecordWhen => {
    if (read === null) return "unknown";
    if (row.walk_seq > read) return "new";
    return row.content_seq > read ? "changed" : "before";
  };
  const drafts = summary.highlights.map((block, ordinal) => {
    const own = new Set(block.sourceSessionIds);
    const walked = new Set(own);
    for (const queue = [...own]; queue.length > 0;) {
      for (const child of children.get(queue.pop()!) ?? []) {
        if (walked.has(child) || (blockOf.get(child) ?? ordinal) !== ordinal) continue;
        walked.add(child);
        queue.push(child);
      }
    }
    const all = live.filter((row) => walked.has(row.id));
    const last = all[0];
    const open = last ? (items.get(last.id) ?? []) : [];
    const leftCount = all.filter((row) => row !== last && UNFINISHED.has(row.verification) && !nextOf(row.id)).length;
    // A record of the block this computer cannot show may be the one that failed.
    const readable = [...own].every((id) => rows.has(id));
    const state = workState(last, leftCount, open.length, complete && readable);
    const following = last && nextOf(last.id);
    return {
      ordinal,
      state,
      last,
      reported: last && !own.has(last.id) ? all.find((row) => own.has(row.id)) : undefined,
      first: last ?? [...own].flatMap((id) => rows.get(id) ?? [])[0],
      open,
      outside: all.filter((row) => !own.has(row.id) && (whenOf(row) === "new" || whenOf(row) === "changed")),
      leftCount,
      continuedIn: following && blockOf.get(following.id),
      earlier: all.slice(1).reduce((count, row) => count + (items.get(row.id)?.length ?? 0), 0),
    };
  });

  const openCount = (row: ReportWorkRow) => items.get(row.id)?.length ?? 0;
  const others = live
    .filter((row) => seeds.has(row.id) && !blockOf.has(row.id))
    .map((row) => {
      const next = nextOf(row.id);
      const now = next ?? row;
      const openItems = openCount(now);
      return { row, next, openItems, unfinished: UNFINISHED.has(now.verification) || openItems > 0 };
    })
    .sort((a, b) => Number(b.unfinished) - Number(a.unfinished));
  const listed = others.slice(0, OTHER_SOURCE_LINES);
  const stated = new Set(drafts.flatMap((draft) => draft.last?.id ?? []));
  const unhandled = complete
    ? sources
        .filter((id) => !stated.has(id) && !rows.get(id)?.voided && rows.has(id) && !nextOf(id))
        .flatMap((id) => (items.get(id) ?? []).map((text) => ({ id, text })))
    : [];
  const shownUnhandled = unhandled.slice(0, UNHANDLED_ITEM_LINES);

  const titles = readReportWorkTitles(db, [
    ...drafts.flatMap((draft) => draft.outside.slice(0, LATER_RECORD_LINES).map((row) => row.id)),
    ...drafts.flatMap((draft) => (draft.reported ? [draft.last!.id] : [])),
    ...listed.flatMap(({ row, next }) => [row.id, ...(next ? [next.id] : [])]),
    ...shownUnhandled.map((item) => item.id),
  ]);
  const details = readReportWorkDetails(
    db,
    drafts.flatMap((draft) => draft.last?.id ?? []),
  );
  const projects = readReportProjectNames(db, [
    ...drafts.flatMap((draft) => draft.first?.project_id ?? []),
    ...others.map(({ row }) => row.project_id),
  ]);

  const omitted = new Map<string, { projectName: string; count: number; unfinished: number }>();
  for (const { row, unfinished } of others.slice(OTHER_SOURCE_LINES)) {
    const projectName = projects.get(row.project_id)!;
    const line = omitted.get(projectName) ?? { projectName, count: 0, unfinished: 0 };
    line.count += 1;
    line.unfinished += Number(unfinished);
    omitted.set(projectName, line);
  }

  return {
    works: drafts.map(({ ordinal, state, last, reported, first, open, outside, continuedIn, ...draft }): ReportWork => {
      const detail = last && details.get(last.id);
      const verification = parseJson<{ gaps?: unknown } | null>(detail?.verification_json ?? null, null);
      const gaps = Array.isArray(verification?.gaps) ? verification.gaps.filter((gap) => typeof gap === "string") : [];
      const stopped = detail && state !== "done" && state !== "unknown" ? detail : undefined;
      const files = parseChangedFiles(stopped?.changed_files_json);
      return {
        ordinal,
        state,
        ...(last ? { verification: last.verification, completedAt: last.completed_at } : {}),
        leftCount: draft.leftCount,
        laterUnread: !complete,
        ...(reported
          ? {
              since: {
                title: titles.get(last!.id)!,
                when: whenOf(last!),
                ...(whenOf(reported) === "before" ? { then: reported.verification } : {}),
              },
            }
          : {}),
        ...(continuedIn === undefined ? {} : { continuedIn }),
        later: outside.slice(0, LATER_RECORD_LINES).map((row) => ({
          sessionId: row.id,
          title: titles.get(row.id)!,
          verification: row.verification,
          when: whenOf(row),
        })),
        laterOmitted: Math.max(0, outside.length - LATER_RECORD_LINES),
        openItems: open.slice(0, WORK_ITEM_LINES),
        openItemsOmitted: Math.max(0, open.length - WORK_ITEM_LINES),
        earlierOpenItems: draft.earlier,
        gaps: gaps.slice(0, WORK_CLUE_LINES),
        gapCount: gaps.length,
        ...(stopped?.git_branch ? { branch: stopped.git_branch } : {}),
        files: files.slice(0, WORK_CLUE_LINES),
        fileCount: files.length,
        ...(first ? { projectName: projects.get(first.project_id) } : {}),
      };
    }),
    others: listed.map(({ row, next, openItems }) => ({
      sessionId: row.id,
      title: titles.get(row.id)!,
      projectName: projects.get(row.project_id)!,
      verification: row.verification,
      ...(next ? { next: { title: titles.get(next.id)!, verification: next.verification } } : {}),
      openItems,
    })),
    othersOmitted: [...omitted.values()],
    voided: sources.filter((id) => !blockOf.has(id) && rows.get(id)?.voided).length,
    unreadable: sources.filter((id) => !blockOf.has(id) && !rows.has(id)).length,
    unhandled: shownUnhandled.map((item) => ({ sessionTitle: titles.get(item.id)!, text: item.text })),
    unhandledOmitted: unhandled.length - shownUnhandled.length,
    sourceCount: sources.length,
    laterUnknown: read === null,
    readAt: nowIso(),
  };
}
