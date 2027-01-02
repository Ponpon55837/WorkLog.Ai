import type { DatabaseSync } from "node:sqlite";
import type {
  ClosedCalendarRange,
  ReportRecordWhen,
  ReportSummary,
  ReportWork,
  ReportWorks,
  ReportWorkState,
  Unreadable,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { readChangedFiles, readVerification, withoutWord } from "./stored-json.js";
import {
  readReportProjectNames,
  readReportRunning,
  readReportWorkDetails,
  readReportWorkItems,
  readReportWorkRows,
  readReportWorkTitles,
  type ReportWorkRow,
} from "./report-works-repository.js";
import { readReportWorkEdges } from "./query/link-candidates.js";
import { reportSessionFilter } from "./report-service.js";
import { toldList } from "./session-files.js";
import { STATE_MEANINGS } from "./session-verification.js";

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
const RUNNING_TITLES = 10;

const LOST: Unreadable<"verification"> = { unreadable: ["verification"] };

const isUnfinished = (state: ReportWorkState) => state !== "done" && state !== "unknown";

export interface ReportWorksRequest {
  sourceSessionIds: readonly string[];
  /** NULL where this database did not see the report being read. */
  readRevision: number | null;
  /** The report's period, to name what is in progress in it now; only an export asks. */
  running?: ClosedCalendarRange;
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
  // What nobody can read may say that it failed.
  if (!last || last.verification === "unreadable") return "unknown";
  if (last.verification === "in_progress") return "in_progress";
  if (last.verification === "failed") return "failed";
  if (leftCount > 0) return "failure_left";
  if (openCount > 0) return "open";
  return complete ? "done" : "unknown";
}

/** The Sessions joined to `seeds` by the links that continue them, never entering one `stop` answers. */
function walkDown(seeds: Iterable<string>, children: ReadonlyMap<string, string[]>, stop: (id: string) => boolean) {
  const walked = new Set(seeds);
  const stopped = new Set<string>();
  for (const queue = [...walked]; queue.length > 0;) {
    for (const child of children.get(queue.pop()!) ?? []) {
      if (walked.has(child)) continue;
      if (stop(child)) stopped.add(child);
      else {
        walked.add(child);
        queue.push(child);
      }
    }
  }
  return { walked, stopped };
}

/**
 * The report's works as their records stand now. Every state is computed here from the records and their links, never
 * from the report's text; the caller holds the read transaction. A work is every record its block's sources lead to, and
 * each of its signals is read over all of them: the newest record alone settles only whether it is running or failed.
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
  const reached = new Set(edges.flatMap(({ child }) => (child === null || seeds.has(child) ? [] : [child])));
  const complete = edges.length <= limit && reached.size <= meter;

  const rows = new Map(
    readReportWorkRows(db, [...sources, ...reached])
      .filter((row) => row.tracked)
      .map((row) => [row.id, row]),
  );
  const children = new Map<string, string[]>();
  const parents = new Map<string, string[]>();
  /** Records something continues that this report may not show, void or not. */
  const blocked = new Set<string>();
  for (const { parent, child } of edges) {
    if (child === null) blocked.add(parent);
    if (child === null || !rows.has(child)) continue;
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
  const itemsOf = (records: readonly ReportWorkRow[]) => records.flatMap((row) => items.get(row.id) ?? []);

  /** One work: the records `own` leads to, up to those another block cites, and where they say it stands. */
  const workOf = (own: ReadonlySet<string>, ordinal: number | undefined) => {
    // A void record of another block is walked through, as a void record of this one is.
    const { walked, stopped } = walkDown(own, children, (id) => {
      const block = blockOf.get(id);
      return block !== undefined && block !== ordinal && !rows.get(id)!.voided;
    });
    const all = live.filter((row) => walked.has(row.id));
    const last = all[0];
    const open = itemsOf(all);
    const leftCount = all.filter(
      (row) => row !== last && STATE_MEANINGS[row.verification].unfinished && !nextOf(row.id),
    ).length;
    // A record of the block this computer cannot show, a continuation this report may not, or one whose verification nobody
    // can read may be the one that failed.
    const seen =
      [...own].every((id) => rows.has(id)) &&
      ![...walked].some((id) => blocked.has(id)) &&
      !all.some((row) => row.verification === "unreadable");
    const state = workState(last, leftCount, open.length, complete && seen);
    // Where it carries on: the earliest of the other blocks' records the walk stopped at.
    const following = live.filter((row) => stopped.has(row.id)).at(-1);
    return { all, last, open, leftCount, state, continuedIn: following && blockOf.get(following.id) };
  };

  const read = request.readRevision;
  const whenOf = (row: ReportWorkRow): ReportRecordWhen => {
    if (read === null) return "unknown";
    if (row.walk_seq > read) return "new";
    return row.content_seq > read ? "changed" : "before";
  };
  const drafts = summary.highlights.map((block, ordinal) => {
    const own = new Set(block.sourceSessionIds);
    const work = workOf(own, ordinal);
    const { all, last } = work;
    return {
      ...work,
      ordinal,
      reported: last && !own.has(last.id) ? all.find((row) => own.has(row.id)) : undefined,
      first: last ?? [...own].flatMap((id) => rows.get(id) ?? [])[0],
      outside: all.filter((row) => whenOf(row) === "new" || whenOf(row) === "changed"),
    };
  });
  const others = live
    .filter((row) => seeds.has(row.id) && !blockOf.has(row.id))
    .map((row) => ({ row, ...workOf(new Set([row.id]), undefined) }))
    .sort((a, b) => Number(isUnfinished(b.state)) - Number(isUnfinished(a.state)));
  const listed = others.slice(0, OTHER_SOURCE_LINES);

  // Each record's open items are stated by one line only: a work first, then an other source's own line.
  const claimed = new Set<string>();
  const claim = (records: readonly ReportWorkRow[]) => {
    const unclaimed = records.filter((row) => !claimed.has(row.id));
    for (const row of unclaimed) claimed.add(row.id);
    return itemsOf(unclaimed);
  };
  const stated = drafts.map((draft) => claim(draft.all));
  const ownCounts = listed.map(({ row }) => claim([row]).length);
  const counts = listed.map(({ all }, index) => ownCounts[index]! + claim(all).length);
  const unhandled = complete
    ? [...sources.flatMap((id) => rows.get(id) ?? []), ...live.filter((row) => !seeds.has(row.id))]
        .filter((row) => !row.voided && !claimed.has(row.id))
        .flatMap((row) => (items.get(row.id) ?? []).map((text) => ({ id: row.id, text })))
    : [];
  const shownUnhandled = unhandled.slice(0, UNHANDLED_ITEM_LINES);

  // Details are read for a work's newest record and for those of its records that name something unchecked.
  const details = readReportWorkDetails(db, [
    ...drafts.flatMap((draft) => draft.last?.id ?? []),
    ...drafts.flatMap(({ all }) => all.flatMap((row) => (row.gaps ? row.id : []))),
  ]);
  const gapsOf = (row: ReportWorkRow): string[] =>
    withoutWord(readVerification(details.get(row.id)?.verification_json), "beside")?.gaps ?? [];
  /** Each thing a record of the work left unchecked, with whether only an earlier record than the newest says so. */
  const uncheckedOf = (records: readonly ReportWorkRow[]) => {
    const unchecked = new Map<string, boolean>();
    for (const row of records)
      if (row.gaps) for (const gap of gapsOf(row)) if (!unchecked.has(gap)) unchecked.set(gap, row !== records[0]);
    return unchecked;
  };
  const isLost = (row: ReportWorkRow) => row.verification === "unreadable";
  /** The state of a work whose newest record is `last`. A record nobody can read may name a gap, so a pass says that. */
  const shownWork = (last: ReportWorkRow, records: readonly ReportWorkRow[]) => {
    const hasGaps = last.verification === "passed" && records.some((row) => row.gaps);
    const verification = hasGaps ? "partial" : last.verification;
    return { verification, ...(verification === "passed" && records.some(isLost) ? LOST : {}) };
  };

  const titles = readReportWorkTitles(db, [
    ...drafts.flatMap((draft) => draft.outside.slice(0, LATER_RECORD_LINES).map((row) => row.id)),
    ...drafts.flatMap((draft) => (draft.reported ? [draft.last!.id] : [])),
    ...listed.flatMap(({ row, last }) => [row.id, last!.id]),
    ...shownUnhandled.map((item) => item.id),
  ]);
  const projects = readReportProjectNames(db, [
    ...drafts.flatMap((draft) => draft.first?.project_id ?? []),
    ...others.map(({ row }) => row.project_id),
  ]);

  const sinceOf = (last: ReportWorkRow, reported: ReportWorkRow) => ({
    title: titles.get(last.id)!,
    when: whenOf(last),
    ...(whenOf(reported) === "before" && reported.verification !== "unreadable" ? { then: reported.verification } : {}),
  });

  const omitted = new Map<string, { projectName: string; count: number; unfinished: number }>();
  for (const { row, state } of others.slice(OTHER_SOURCE_LINES)) {
    const projectName = projects.get(row.project_id)!;
    const line = omitted.get(projectName) ?? { projectName, count: 0, unfinished: 0 };
    line.count += 1;
    line.unfinished += Number(isUnfinished(state));
    omitted.set(projectName, line);
  }

  return {
    works: drafts.map((draft): ReportWork => {
      const { ordinal, state, last, reported, first, outside, continuedIn, all } = draft;
      const detail = last && details.get(last.id);
      const unchecked = [...uncheckedOf(all)];
      const gaps = unchecked.flatMap(([gap, earlier]) => (earlier ? [] : [gap]));
      const earlierGaps = unchecked.flatMap(([gap, earlier]) => (earlier ? [gap] : []));
      const open = stated[ordinal]!;
      const stopped = detail && state !== "done" && state !== "unknown" ? detail : undefined;
      const changed = readChangedFiles(stopped?.changed_files_json);
      const files = toldList(changed.files, changed.unreadable);
      const marks = [
        ...(all.some(isLost) && !isLost(last!) ? (["verification"] as const) : []),
        ...(changed.unreadable ? (["changedFiles"] as const) : []),
      ];
      return {
        ordinal,
        state,
        ...(last ? { verification: shownWork(last, all).verification } : {}),
        ...(last ? { completedAt: last.completed_at } : {}),
        leftCount: draft.leftCount,
        laterUnread: !complete,
        ...(reported ? { since: sinceOf(last!, reported) } : {}),
        ...(continuedIn === undefined ? {} : { continuedIn }),
        later: outside.slice(0, LATER_RECORD_LINES).map((row) => ({
          sessionId: row.id,
          title: titles.get(row.id)!,
          verification: row.verification,
          when: whenOf(row),
        })),
        openItems: open.slice(0, WORK_ITEM_LINES),
        openItemsOmitted: Math.max(0, open.length - WORK_ITEM_LINES),
        gaps: gaps.slice(0, WORK_CLUE_LINES),
        gapCount: gaps.length,
        earlierGaps: earlierGaps.slice(0, WORK_CLUE_LINES),
        earlierGapCount: earlierGaps.length,
        ...(stopped?.git_branch ? { branch: stopped.git_branch } : {}),
        files: files.list?.slice(0, WORK_CLUE_LINES),
        fileCount: files.total,
        ...(marks.length > 0 ? { unreadable: marks } : {}),
        ...(first ? { projectName: projects.get(first.project_id) } : {}),
      };
    }),
    others: listed.map(({ row, last, all, state, leftCount, continuedIn }, index) => {
      const current = shownWork(last!, all);
      const next = last!.id === row.id ? undefined : last!;
      return {
        sessionId: row.id,
        title: titles.get(row.id)!,
        projectName: projects.get(row.project_id)!,
        ...(next ? { verification: row.verification } : current),
        ...(next ? { next: { title: titles.get(next.id)!, ...current } } : {}),
        state,
        leftCount,
        ...(continuedIn === undefined ? {} : { continuedIn }),
        openItems: counts[index]!,
      };
    }),
    othersOmitted: [...omitted.values()],
    voided: sources.filter((id) => !blockOf.has(id) && rows.get(id)?.voided).length,
    unreadable: sources.filter((id) => !blockOf.has(id) && !rows.has(id)).length,
    unhandled: shownUnhandled.map((item) => ({ sessionTitle: titles.get(item.id)!, text: item.text })),
    unhandledOmitted: unhandled.length - shownUnhandled.length,
    sourceCount: sources.length,
    // A union before any work's list is cut: two works may share a record that neither lists.
    laterCount: new Set(drafts.flatMap(({ outside }) => outside.map((row) => row.id))).size,
    ...(request.running
      ? {
          running: readReportRunning(
            db,
            reportSessionFilter(request.running, summary.projectId, "in_progress"),
            [...seeds, ...reached],
            RUNNING_TITLES,
          ),
        }
      : {}),
    laterUnknown: read === null,
    readAt: nowIso(),
  };
}
