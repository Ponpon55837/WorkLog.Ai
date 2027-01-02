// What the state of the Knowledge pages should hold, from the fact rows alone (#659): every rule written out again over
// rows held in memory, with no function of the product, no index and no stored count.
import type { DatabaseSync } from "node:sqlite";
import { all } from "./projector-toy.js";

interface SessionRow {
  id: string;
  project_id: string;
  completed_at: string;
  voided_at: string | null;
  verification_json: string | null;
  changed_files_json: string | null;
  changed_files_confirmed: number;
  receipt_revision: number;
  content_seq: number;
}
interface PageRow {
  id: string;
  project_id: string;
  version: number;
  sections_json: string;
  source_marks_json: string | null;
  review_basis_json: string | null;
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
  reviewed_through_revision: number;
  sourced_through: string | null;
  created_at: string;
  walk_seq: number;
}
interface VersionRow {
  page_id: string;
  version: number;
  created_at: string;
}
interface RequestRow {
  page_id: string;
  requested_at: string;
  answered_by: string | null;
}
interface HeldRow {
  page_id: string;
  project_id: string;
  seen: number | null;
  late: number;
  apart: number;
  stale: number;
  requested_at: number | null;
  saved_at: number;
  walk_seq: number;
  readable: number;
}
interface Session {
  id: string;
  project: string;
  at: string;
  voided: boolean;
  readable: boolean;
  received: number;
  content: number;
  /** Undefined when the list is not known. */
  files: string[] | undefined;
  /** Nobody can read the list, so it may hold any file. */
  lost: boolean;
}
interface Basis {
  lack: boolean;
  cited: string[];
  files: string[];
  linked: string[];
  /** Nobody can read the files of a source, so any Session may share one. */
  unknown?: boolean;
  h?: number;
}

const parsed = <T>(text: string | null, otherwise: T): T => {
  try {
    return (JSON.parse(text ?? "null") as T | null) ?? otherwise;
  } catch {
    return otherwise;
  }
};
const under = (left: string, right: string) => Buffer.compare(Buffer.from(left), Buffer.from(right)) < 0;

function sessionsOf(db: DatabaseSync): Session[] {
  return all<SessionRow>(db, "SELECT * FROM sessions").map((row) => {
    const list = parsed<unknown>(row.changed_files_json, undefined);
    const known = Array.isArray(list) && list.every((file) => typeof file === "string");
    const status = parsed<{ status?: string } | null>(row.verification_json, null)?.status;
    return {
      id: row.id,
      project: row.project_id,
      at: row.completed_at,
      voided: row.voided_at !== null,
      readable: row.voided_at === null && status !== "in_progress",
      received: row.receipt_revision,
      content: row.content_seq,
      files:
        known && ((list as string[]).length > 0 || row.changed_files_confirmed === 1) ? (list as string[]) : undefined,
      lost: !known && Boolean(row.changed_files_json),
    };
  });
}

export interface PageTruth {
  id: string;
  project: string;
  after: number;
  late: number;
  apart: number;
  stale: boolean;
  requestedAt: number | null;
  savedAt: number;
  walk: number;
  placed: boolean;
}

export interface Truth {
  pages: PageTruth[];
  readable: Array<{ project_id: string; readable: number }>;
  waiting: Array<{ page_id: string; project_id: string; reason: number; at: number; walk_seq: number }>;
  counts: Array<{ project_id: string; pages: number; waiting: number }>;
  sources: Array<{ page_id: string; session_id: string }>;
}

function pageTruth(
  page: PageRow,
  sessions: Session[],
  links: Array<[string, string]>,
  versions: VersionRow[],
  asked: readonly number[],
): PageTruth & { cited: string[] } {
  const sections = parsed<Array<{ sourceSessionIds?: string[]; sourcedThrough?: string | null }>>(
    page.sections_json,
    [],
  );
  const marks = parsed<Array<{ k: number; stale: string[] }>>(page.source_marks_json, []);
  const cited = [...new Set(sections.flatMap((section) => section.sourceSessionIds ?? []))];
  const own = sessions.filter((session) => session.project === page.project_id);
  const source = (id: string) => own.find((session) => session.id === id);
  const filesOf = (id: string) => (source(id) && !source(id)!.voided ? source(id)!.files : undefined);
  const others = (id: string) => links.flatMap(([from, to]) => (from === id ? [to] : to === id ? [from] : []));
  const now: Basis = {
    lack: sections.length === 0 || sections.some((s) => !(s.sourceSessionIds ?? []).some((id) => filesOf(id)?.length)),
    cited,
    files: cited.flatMap((id) => filesOf(id) ?? []),
    linked: cited.filter(source).flatMap((id) => others(id).filter((other) => source(other))),
    unknown: cited.some((id) => source(id)?.lost && !source(id)!.voided),
  };
  const position = page.covered_through_completed_at;
  const upTo = page.covered_through_session_id;
  const passed = (session: Session) =>
    position !== null &&
    (under(session.at, position) ||
      (session.at === position && (upTo === null || session.id === upTo || under(session.id, upTo))));
  /** Whether it matters for some list, `lost` being what one that nobody can read counts as. */
  const matters = (basis: Basis, session: Session, linked: boolean, lost = true) =>
    !basis.cited.includes(session.id) &&
    (basis.lack ||
      linked ||
      (basis.unknown && lost) ||
      (session.lost ? lost : !session.files || session.files.some((file) => basis.files.includes(file))));
  const reviewed = page.reviewed_through_revision;
  const before = parsed<Basis | null>(page.review_basis_json, null);
  let after = 0;
  let late = 0;
  let apart = 0;
  for (const session of own.filter((candidate) => candidate.readable && position !== null)) {
    if (!passed(session)) after += 1;
    else if (page.version === 0) continue;
    else if (session.received > reviewed) {
      if (
        (session.at === position && session.id !== upTo && !cited.includes(session.id)) ||
        matters(
          now,
          session,
          others(session.id).some((id) => cited.includes(id)),
        )
      )
        late += 1;
      else if (!cited.includes(session.id)) apart += 1;
    } else if (before && (before.h === undefined || session.received > before.h))
      late +=
        matters(now, session, now.linked.includes(session.id)) &&
        !matters(before, session, before.linked.includes(session.id), false)
          ? 1
          : 0;
  }
  const current = versions.find((each) => each.page_id === page.id && each.version === page.version);
  const stale = sections.some((section, index) =>
    (section.sourceSessionIds ?? []).some((id) => {
      const known = "sourcedThrough" in section ? section.sourcedThrough : page.sourced_through;
      const mark = marks[index];
      return !source(id) || !known || !mark || mark.stale.includes(id) || source(id)!.content > mark.k;
    }),
  );
  return {
    id: page.id,
    project: page.project_id,
    after,
    late,
    apart,
    stale,
    requestedAt: asked.length === 0 ? null : Math.max(...asked),
    savedAt: Date.parse(current?.created_at ?? page.created_at),
    walk: page.walk_seq,
    placed: position !== null,
    cited,
  };
}

const byText =
  <T>(...keys: Array<keyof T>) =>
  (a: T, b: T) => {
    for (const key of keys) if (a[key] !== b[key]) return String(a[key]) < String(b[key]) ? -1 : 1;
    return 0;
  };

export function pagesTruth(db: DatabaseSync): Truth {
  const sessions = sessionsOf(db);
  const links = all<{ a: string; b: string }>(
    db,
    "SELECT session_id AS a, related_session_id AS b FROM session_links WHERE removed_at IS NULL",
  ).map(({ a, b }): [string, string] => [a, b]);
  const versions = all<VersionRow>(db, "SELECT page_id, version, created_at FROM knowledge_page_versions");
  const requests = all<RequestRow>(db, "SELECT * FROM knowledge_page_update_requests");
  const gone = all<{ id: string }>(db, "SELECT session_id AS id FROM session_deletion_audit").map(({ id }) => id);
  const pages = all<PageRow>(db, "SELECT * FROM knowledge_pages").map((row) =>
    pageTruth(
      row,
      sessions,
      links,
      versions,
      requests.flatMap((each) =>
        each.page_id === row.id && each.answered_by === null ? [Date.parse(each.requested_at)] : [],
      ),
    ),
  );
  const projects = all<{ id: string }>(db, "SELECT id FROM projects").map(({ id }) => id);
  const waiting = pages.flatMap((page) => {
    const reason = page.requestedAt !== null ? 0 : page.stale ? 3 : page.after + page.late >= 3 ? 4 : undefined;
    const at = page.requestedAt ?? page.savedAt;
    return reason === undefined
      ? []
      : [{ page_id: page.id, project_id: page.project, reason, at, walk_seq: page.walk }];
  });
  return {
    pages: pages.map(({ cited: _, ...page }) => page).sort(byText("id")),
    readable: projects
      .map((id) => ({ project_id: id, readable: sessions.filter((s) => s.project === id && s.readable).length }))
      .sort(byText("project_id")),
    waiting: waiting.sort(byText("page_id")),
    counts: projects
      .map((id) => ({
        project_id: id,
        pages: pages.filter((page) => page.project === id).length,
        waiting: waiting.filter((page) => page.project_id === id).length,
      }))
      .filter(({ pages: count }) => count > 0)
      .sort(byText("project_id")),
    sources: pages
      .flatMap((page) =>
        page.cited
          .filter((id) => sessions.some((session) => session.id === id) || !gone.includes(id))
          .map((session_id) => ({ page_id: page.id, session_id })),
      )
      .sort(byText("page_id", "session_id")),
  };
}

/** The stored rows in the form of the truth. */
export function pagesHeld(db: DatabaseSync): Truth {
  const plain = <T>(sql: string) => all<object>(db, sql).map((row) => ({ ...row })) as T[];
  return {
    pages: plain<HeldRow>(
      `SELECT p.*, r.project_id, r.readable FROM knowledge_page_state p
       LEFT JOIN knowledge_page_projects r ON r.project = p.project`,
    )
      .map((row) => ({
        id: row.page_id,
        project: row.project_id,
        after: row.seen === null ? 0 : row.readable - row.seen - row.late,
        late: row.late,
        apart: row.apart,
        stale: row.stale === 1,
        requestedAt: row.requested_at,
        savedAt: row.saved_at,
        walk: row.walk_seq,
        placed: row.seen !== null,
      }))
      .sort(byText<PageTruth>("id")),
    readable: plain<Truth["readable"][0]>("SELECT project_id, readable FROM knowledge_page_projects").sort(
      byText("project_id"),
    ),
    waiting: plain<Truth["waiting"][0]>(
      `SELECT p.page_id, r.project_id, p.reason, p.at, p.walk_seq FROM knowledge_page_state p
       LEFT JOIN knowledge_page_projects r ON r.project = p.project WHERE p.reason IS NOT NULL`,
    ).sort(byText("page_id")),
    counts: plain<Truth["counts"][0]>(`SELECT r.project_id, c.pages, c.waiting FROM knowledge_page_counts c
       LEFT JOIN knowledge_page_projects r ON r.project = c.project`).sort(byText("project_id")),
    sources: plain<Truth["sources"][0]>("SELECT * FROM knowledge_page_sources").sort(byText("page_id", "session_id")),
  };
}
