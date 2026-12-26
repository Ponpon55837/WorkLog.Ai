import type { DatabaseSync } from "node:sqlite";
import type { ReportSummary, SessionVerificationFilter } from "../../../packages/core/src/index.js";
import { throughIndex } from "../../../packages/storage/src/database-schema.js";
import { byIdList, idListJson, PROJECT_NAME_SQL, TRACKED_PROJECT_SQL } from "../../../packages/storage/src/query/single-candidate.js";
import { LIVE_LINK_SQL, SESSION_VERIFICATION_SQL } from "../../../packages/storage/src/query/validity.js";

export const WORK_REPORT_PROMPT_VERSION = "report-synthesis-v5";
/** Links a read may follow beyond the ones that join the request's own Sessions. */
export const LATER_LINK_METER = 2_000;
/** Lines one answer lists; what is left out is counted, so nothing goes missing unsaid. */
export const OTHER_LINE_LIMIT = 50, LATER_LINE_LIMIT = 20, LEFT_LINE_LIMIT = 50;
const EMPTY_SECTIONS = ["themes", "verification", "comparison", "nextSteps"] as const;

export type WorkState = "in_progress" | "failed" | "open" | "failure_left" | "unknown" | "done";
export interface PartitionProblem { blockIndex: number; code: "no_source" | "shared_source" }

/** The blocks that break "each source belongs to at most one work". The first block that cites a source keeps it. */
export function partitionProblems(blocks: ReadonlyArray<{ sourceSessionIds: readonly string[] }>): PartitionProblem[] {
  const owner = new Map<string, number>();
  return blocks.flatMap((block, blockIndex): PartitionProblem[] => {
    if (block.sourceSessionIds.length === 0) return [{ blockIndex, code: "no_source" }];
    let shared = false;
    for (const id of block.sourceSessionIds) {
      if (!owner.has(id)) owner.set(id, blockIndex);
      else if (owner.get(id) !== blockIndex) shared = true;
    }
    return shared ? [{ blockIndex, code: "shared_source" }] : [];
  });
}

type WorkReportFields = Pick<ReportSummary, "highlights" | (typeof EMPTY_SECTIONS)[number]>;
export type WorkReportProblem = PartitionProblem | { code: "section_not_empty"; section: (typeof EMPTY_SECTIONS)[number] };
/** What keeps a v5 report from being read as works: a save refuses it for these, a stored one falls back to the old layout. */
export function workReportProblems(summary: WorkReportFields): WorkReportProblem[] {
  return [
    ...EMPTY_SECTIONS.flatMap((section): WorkReportProblem[] => (summary[section].length > 0 ? [{ code: "section_not_empty", section }] : [])),
    ...partitionProblems(summary.highlights),
  ];
}
/** Whether a stored report is read as works: a pure function of its row, so every computer answers the same. */
export function isWorkReport(summary: Pick<ReportSummary, "promptVersion"> & WorkReportFields): boolean {
  return summary.promptVersion === WORK_REPORT_PROMPT_VERSION && workReportProblems(summary).length === 0;
}

/** The hint of a report's context: Sessions linked as continuing each other share a number; one without such a link has none. */
export function continuationKeys(ids: readonly string[], links: ReadonlyArray<{ later: string; earlier: string }>): Map<string, number> {
  const parent = new Map(ids.map((id) => [id, id]));
  const root = (id: string): string => { let at = id; while (parent.get(at) !== at) { parent.set(at, parent.get(parent.get(at)!)!); at = parent.get(at)!; } return at; };
  for (const { later, earlier } of links) if (parent.has(later) && parent.has(earlier)) parent.set(root(later), root(earlier));
  const size = new Map<string, number>(), number = new Map<string, number>(), keys = new Map<string, number>();
  for (const id of ids) size.set(root(id), (size.get(root(id)) ?? 0) + 1);
  for (const id of ids) if (size.get(root(id))! > 1) keys.set(id, number.get(root(id)) ?? number.set(root(id), number.size + 1).get(root(id))!);
  return keys;
}

interface NodeRow {
  id: string; title: string; completed_at: string; walk_seq: number; content_seq: number; voided: number;
  status: SessionVerificationFilter; git_branch: string | null; project_name: string;
}
export interface LaterRecord { id: string; title: string; status: SessionVerificationFilter; when: "new" | "changed" | "before" | "unknown" }
export interface ReportWork {
  ordinal: number;
  state: WorkState;
  /** v(last): said beside the state, so an unfinished work without verification says both. */
  verification?: SessionVerificationFilter;
  last?: { id: string; title: string; completedAt: string; branch?: string; projectName: string; files: string[]; fileCount: number; gaps: string[]; gapCount: number };
  /** Set when `last` is not a source of the block: the newest source of the block. `status` is left out when it may have changed. */
  reported?: { id: string; title: string; status?: SessionVerificationFilter };
  openItems: string[];
  /** The block a record of which follows this work's last one: the Agent called that another work. */
  continuedIn?: number;
  /** Failed or unfinished records that nothing later is recorded to follow, in any block, other than `last`. */
  left: Array<{ id: string; title: string; status: SessionVerificationFilter }>;
  /** Open items of its other records: said to be open in the record, never counted as unfinished work. */
  otherOpenItems: number;
  /** The newest first, at most LATER_LINE_LIMIT; `laterCount` counts them all. */
  later: LaterRecord[];
  laterCount: number;
  /** False: the links were not all read, so what came later is not known. */
  laterRead: boolean;
}
export interface OtherSource { id: string; title: string; projectName: string; status: SessionVerificationFilter; openItems: number; unfinished: boolean; next?: { id: string; title: string; status: SessionVerificationFilter } }
export interface ReportWorks {
  works: ReportWork[];
  others: { items: OtherSource[]; more: Array<{ projectName: string; count: number; unfinished: number }>; voided: number; unavailable: number };
  /** Every source of the request: the blocks and `others` together. */
  requested: number;
  leftItems: Array<{ sessionId: string; title: string; text: string }>;
  leftItemCount: number;
  afterKnown: boolean;
  /** False: `leftItems` is empty because the links were not all read. */
  laterRead: boolean;
}

/** Nodes after Sessions of tracked projects (one project when the report has one); a voided one is walked, not shown. */
const REACHED = `WITH RECURSIVE down(id) AS (
    SELECT value FROM json_each(?1)
    UNION
    SELECT l.session_id FROM down CROSS JOIN ${throughIndex("idx_session_links_to_walk", "l")}
      ON l.related_session_id = down.id AND l.relation = 'continues' AND ${LIVE_LINK_SQL("l")}
      CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = l.session_id
    WHERE ${TRACKED_PROJECT_SQL("s")} AND (?2 IS NULL OR s.project_id = ?2)
    LIMIT ?3
  )`;
const EDGES_SQL = `${REACHED}
  SELECT l.related_session_id AS parent, l.session_id AS child
  FROM down CROSS JOIN ${throughIndex("idx_session_links_to_walk", "l")}
    ON l.related_session_id = down.id AND l.relation = 'continues' AND ${LIVE_LINK_SQL("l")}
    CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = l.session_id
  WHERE ${TRACKED_PROJECT_SQL("s")} AND (?2 IS NULL OR s.project_id = ?2) LIMIT ?3`;

const newer = (a: NodeRow, b: NodeRow) => a.completed_at === b.completed_at ? a.walk_seq > b.walk_seq : a.completed_at > b.completed_at;
const UNFINISHED = new Set<string>(["failed", "in_progress"]);
export const isUnfinished = (state: WorkState) => state !== "done" && state !== "unknown";

export function readReportWorks(
  db: DatabaseSync,
  summary: Pick<ReportSummary, "requestId" | "highlights">,
  options: { meter?: number } = {},
): ReportWorks {
  const request = db.prepare(`SELECT project_id, read_revision, source_session_ids_json FROM
    ${throughIndex("sqlite_autoindex_report_synthesis_requests_1", "r")} WHERE r.id = ?`).get(summary.requestId) as
    { project_id: string | null; read_revision: number | null; source_session_ids_json: string };
  const requested = [...new Set(JSON.parse(request.source_session_ids_json) as string[])];
  const blockOf = new Map(summary.highlights.flatMap((block, i) => block.sourceSessionIds.map((id) => [id, i] as const)));
  const seeds = [...new Set([...requested, ...blockOf.keys()])];
  const meter = (options.meter ?? LATER_LINK_METER) + seeds.length;
  const edges = seeds.length === 0 ? [] : (db.prepare(EDGES_SQL).all(idListJson(seeds), request.project_id, meter + 1) as Array<{ parent: string; child: string }>);
  // Cut when either bound is met: the links, or the records reached beyond the seeds (each is the child of some link).
  const seeded = new Set(seeds);
  const laterRead = edges.length <= meter && new Set(edges.flatMap(({ child }) => (seeded.has(child) ? [] : child))).size <= meter - seeds.length;
  const children = new Map<string, string[]>();
  for (const { parent, child } of edges) (children.get(parent) ?? children.set(parent, []).get(parent)!).push(child);

  const nodes = new Map(
    (db.prepare(`SELECT s.id, s.title, s.completed_at, s.walk_seq, s.content_seq, s.voided_at IS NOT NULL AS voided,
        ${SESSION_VERIFICATION_SQL("s")} AS status, s.git_branch, ${PROJECT_NAME_SQL("s")} AS project_name
      FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value
      WHERE ${TRACKED_PROJECT_SQL("s")} AND (?2 IS NULL OR s.project_id = ?2)`)
      .all(idListJson([...requested, ...seeds, ...edges.map((e) => e.child)]), request.project_id) as unknown as NodeRow[]).map((row) => [row.id, row]),
  );
  const live = (id: string) => { const row = nodes.get(id); return row && !row.voided ? row : undefined; };
  const items = new Map<string, string[]>();
  for (const row of (db.prepare(`SELECT i.source_session_id AS id, i.text, i.position FROM ${byIdList("idx_outstanding_items_session", "i")}
      ON i.source_session_id = ids.value WHERE i.status = 'pending'`).all(idListJson(nodes.keys())) as Array<{ id: string; text: string; position: number }>).sort((a, b) => a.position - b.position))
    (items.get(row.id) ?? items.set(row.id, []).get(row.id)!).push(row.text);

  const R = request.read_revision;
  const whenOf = (row: NodeRow): LaterRecord["when"] => R === null ? "unknown" : row.walk_seq > R ? "new" : row.content_seq > R ? "changed" : "before";
  /** Everything after `from`; with a block, not entering a source of another block: the Agent called that another work. */
  const reach = (from: readonly string[], block?: number) => {
    const seen = new Set(from);
    const queue = [...from];
    for (let i = 0; i < queue.length; i += 1)
      for (const child of children.get(queue[i]!) ?? []) {
        if (seen.has(child) || (block !== undefined && (blockOf.get(child) ?? block) !== block)) continue;
        seen.add(child); queue.push(child);
      }
    return seen;
  };

  const newest = (rows: readonly NodeRow[]) => rows.reduce<NodeRow | undefined>((best, row) => (!best || newer(row, best) ? row : best), undefined);
  // The newest live record recorded to follow each one, whichever block it is in: from the newest record back, each
  // record belongs to the first one that reaches it, so every link is followed once.
  const parents = new Map<string, string[]>();
  for (const { parent, child } of edges) (parents.get(child) ?? parents.set(child, []).get(child)!).push(parent);
  const latest = new Map<string, NodeRow>();
  for (const row of [...nodes.values()].filter((row) => !row.voided).sort((a, b) => (newer(a, b) ? -1 : 1))) {
    if (latest.has(row.id)) continue;
    latest.set(row.id, row);
    for (const queue = [row.id]; queue.length > 0;)
      for (const parent of parents.get(queue.pop()!) ?? []) if (!latest.has(parent)) { latest.set(parent, row); queue.push(parent); }
  }
  const nextOf = (row: NodeRow) => { const next = latest.get(row.id)!; return next === row ? undefined : next; };

  const works = summary.highlights.map((block, ordinal): ReportWork => {
    const own = new Set(block.sourceSessionIds);
    const all = [...reach([...own], ordinal)].flatMap((id) => live(id) ?? []);
    const last = newest(all);
    const laterRows = all.filter((row) => !own.has(row.id)).sort((a, b) => (newer(a, b) ? -1 : 1));
    const base = { ordinal, laterCount: laterRows.length, later: laterRows.slice(0, LATER_LINE_LIMIT).map((row) => ({ id: row.id, title: row.title, status: row.status, when: whenOf(row) })), laterRead };
    if (!last) return { ...base, state: "unknown", openItems: [], left: [], otherOpenItems: 0 };
    // A failure is over only when a newer record is recorded to follow it.
    const left = all.filter((row) => row !== last && UNFINISHED.has(row.status) && !nextOf(row));
    const after = nextOf(last), continuedIn = after && blockOf.get(after.id);
    const openItems = items.get(last.id) ?? [];
    const state: WorkState =
      last.status === "in_progress" ? "in_progress"
      : last.status === "failed" ? "failed"
      : left.length > 0 ? "failure_left"
      : openItems.length > 0 ? "open"
      : !laterRead ? "unknown" : "done";
    const reported = own.has(last.id) ? undefined : newest(all.filter((row) => own.has(row.id)));
    return {
      ...base, state, verification: last.status,
      last: { id: last.id, title: last.title, completedAt: last.completed_at, ...(last.git_branch ? { branch: last.git_branch } : {}), projectName: last.project_name, files: [], fileCount: 0, gaps: [], gapCount: 0 },
      ...(reported ? { reported: { id: reported.id, title: reported.title, ...(["before"].includes(whenOf(reported)) ? { status: reported.status } : {}) } } : {}),
      openItems,
      ...(continuedIn === undefined ? {} : { continuedIn }),
      left: left.map((row) => ({ id: row.id, title: row.title, status: row.status })),
      otherOpenItems: all.filter((row) => row !== last).reduce((n, row) => n + (items.get(row.id)?.length ?? 0), 0),
    };
  });
  const clues = new Map((db.prepare(`SELECT s.id, s.changed_files_json AS files, json_extract(s.verification_json, '$.gaps') AS gaps
    FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`)
    .all(idListJson(works.flatMap((work) => work.last?.id ?? []))) as Array<{ id: string; files: string; gaps: string | null }>).map((row) => [row.id, row]));
  for (const work of works) if (work.last) {
    const clue = clues.get(work.last.id), files = JSON.parse(clue?.files ?? "[]") as string[], gaps = JSON.parse(clue?.gaps ?? "[]") as string[];
    Object.assign(work.last, { files: files.slice(0, 3), fileCount: files.length, gaps: gaps.slice(0, 3), gapCount: gaps.length });
  }

  const rest = requested.filter((id) => !blockOf.has(id));
  const others = rest.flatMap((id) => live(id) ?? []).map((row): OtherSource => {
    const next = nextOf(row), now = next ?? row, openItems = items.get(now.id)?.length ?? 0;
    return { id: row.id, title: row.title, projectName: row.project_name, status: row.status, openItems, unfinished: UNFINISHED.has(now.status) || openItems > 0, ...(next ? { next: { id: next.id, title: next.title, status: next.status } } : {}) };
  });
  const order = new Map(others.map((item, place) => [item.id, place]));
  others.sort((a, b) => Number(b.unfinished) - Number(a.unfinished) || order.get(a.id)! - order.get(b.id)!);
  const more = new Map<string, { projectName: string; count: number; unfinished: number }>();
  for (const item of others.slice(OTHER_LINE_LIMIT)) {
    const line = more.get(item.projectName) ?? more.set(item.projectName, { projectName: item.projectName, count: 0, unfinished: 0 }).get(item.projectName)!;
    line.count += 1; line.unfinished += Number(item.unfinished);
  }
  // An item is "left" only when its work gives no other line for it and nothing is recorded to follow its Session.
  const named = new Set(works.flatMap((work) => work.last?.id ?? []));
  const leftItems = !laterRead ? [] : requested.flatMap((id) => { const row = live(id); return !row || named.has(id) || !items.has(id) || nextOf(row) ? [] : items.get(id)!.map((text) => ({ sessionId: id, title: row.title, text })); });
  return {
    works,
    others: { items: others.slice(0, OTHER_LINE_LIMIT), more: [...more.values()], voided: rest.filter((id) => nodes.get(id)?.voided).length, unavailable: rest.filter((id) => !nodes.has(id)).length },
    requested: requested.length, leftItems: leftItems.slice(0, LEFT_LINE_LIMIT), leftItemCount: leftItems.length, afterKnown: R !== null, laterRead,
  };
}
