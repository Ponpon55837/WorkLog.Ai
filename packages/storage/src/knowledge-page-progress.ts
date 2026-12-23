/**
 * What a Knowledge page's review progress is judged against (#659). The basis N of the page now is derived from its
 * sections and the Sessions they cite; W is the basis stored when the progress last moved. A Session x can matter to a
 * page under a basis B when `x ∉ B.cited ∧ (B.lack ∨ F(x) = unknown ∨ x ∈ B.linked ∨ F(x) ∩ B.files ≠ ∅)`, where
 * F(x) is its changed files when that list is confirmed. A Session the progress already passed comes back when it can
 * matter under N and could not under W.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { KnowledgePageSection } from "@work-intelligence/core";
import { changedFilesConfirmedSql, isChangedFilesMetadataConfirmed } from "./changed-files-confirmation.js";
import { throughIndex } from "./database-schema.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { compareSqlText } from "./sql-text-order.js";
import { LIVE_LINK_SQL } from "./query/validity.js";
import { parseChangedFiles, parseJson } from "./stored-json.js";

/** A Session row without this is one a read can list. */
export const NOT_IN_PROGRESS = "COALESCE(json_extract(verification_json, '$.status'), '') <> 'in_progress'";

/** A position in completion order; without an id it covers its whole instant. */
export interface PagePoint {
  completedAt: string;
  id?: string;
}

/** `key <= point`. */
export function atOrBefore(key: { completedAt: string; id: string }, point: PagePoint): boolean {
  const byTime = compareSqlText(key.completedAt, point.completedAt);
  return byTime < 0 || (byTime === 0 && (point.id === undefined || compareSqlText(key.id, point.id) <= 0));
}

/** Arrays are sorted and without repeats, so one basis has one text. */
export interface ReviewBasis {
  /** No sections, or a section none of whose sources has a confirmed, non-empty file list. */
  lack: boolean;
  cited: string[];
  files: string[];
  /** Sessions with a live link to a cited one, the cited ones excluded. */
  linked: string[];
  /** In W only: the revision the page was reviewed through when it was first written. */
  h?: number;
  /**
   * In W only: the data revision the page's writer knew. A cited Session received after it changed without the writer.
   * Without it the reviewed revision stands in.
   */
  w?: number;
  /**
   * In W only: cited Sessions received again and not listed since, though the reviewed revision has passed them. One
   * revision cannot say "all but these", and holding it back for them would leave every later arrival pending.
   */
  unread?: string[];
}

/** How far the page's sources can show that a Session does not matter. */
export type PageEvidence = "none" | "partial" | "full";

export interface PageBasis {
  basis: ReviewBasis;
  evidence: PageEvidence;
}

export interface SessionFileColumns {
  id: string;
  changed_files_json: string;
  changed_files_confirmed: number;
}

/** F(s): undefined is unknown, which differs from a confirmed empty list. */
export function sessionFiles(row: Omit<SessionFileColumns, "id">): ReadonlySet<string> | undefined {
  return isChangedFilesMetadataConfirmed(row.changed_files_json, row.changed_files_confirmed)
    ? new Set(parseChangedFiles(row.changed_files_json))
    : undefined;
}

/** The files a Session vouches for as a cited source: a voided one vouches for none, so its files are unknown. */
export function citedSessionFiles(
  row: Omit<SessionFileColumns, "id"> & { voided_at: string | null },
): ReadonlySet<string> | undefined {
  return row.voided_at === null ? sessionFiles(row) : undefined;
}

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

/** `filesOf` answers for a cited Session of the page's project; any other has no known files. O(cited files + links). */
export function pageBasis(
  sections: readonly Pick<KnowledgePageSection, "sourceSessionIds">[],
  filesOf: (id: string) => ReadonlySet<string> | undefined,
  linkedOf: (id: string) => Iterable<string>,
): PageBasis {
  const cited = sorted(sections.flatMap((section) => section.sourceSessionIds ?? []));
  const citedSet = new Set(cited);
  const lack =
    sections.length === 0 ||
    sections.some((section) => !(section.sourceSessionIds ?? []).some((id) => (filesOf(id)?.size ?? 0) > 0));
  const files: string[] = [];
  const linked: string[] = [];
  let unknown = false;
  for (const id of cited) {
    const own = filesOf(id);
    if (own) for (const file of own) files.push(file);
    else unknown = true;
    for (const other of linkedOf(id)) if (!citedSet.has(other)) linked.push(other);
  }
  return {
    basis: { lack, cited, files: sorted(files), linked: sorted(linked) },
    evidence: lack ? "none" : unknown ? "partial" : "full",
  };
}

/**
 * The Sessions of the same project linked to each of `ids`, both directions, through one seek per id and side. A
 * Session of another project is never a candidate of a page, so a stored basis never holds its id.
 */
export function readLinkedSessions(db: DatabaseSync, ids: readonly string[]): Map<string, string[]> {
  const linked = new Map<string, string[]>();
  if (ids.length === 0) return linked;
  const list = idListJson(ids);
  for (const row of db
    .prepare(
      `SELECT c.value AS cited_id, l.related_session_id AS other_id
       FROM json_each(?) c CROSS JOIN ${throughIndex("sqlite_autoindex_session_links_2", "l")}
         ON l.session_id = c.value
         CROSS JOIN ${throughIndex("idx_sessions_id_project", "mine")} ON mine.id = c.value
         CROSS JOIN ${throughIndex("idx_sessions_id_project", "other")} ON other.id = l.related_session_id AND other.project_id = mine.project_id
       WHERE ${LIVE_LINK_SQL("l")}
       UNION ALL
       SELECT c.value, l.session_id
       FROM json_each(?) c CROSS JOIN ${throughIndex("idx_session_links_to_walk", "l")}
         ON l.related_session_id = c.value
         CROSS JOIN ${throughIndex("idx_sessions_id_project", "mine")} ON mine.id = c.value
         CROSS JOIN ${throughIndex("idx_sessions_id_project", "other")} ON other.id = l.session_id AND other.project_id = mine.project_id
       WHERE ${LIVE_LINK_SQL("l")}`,
    )
    .all(list, list) as Array<{ cited_id: string; other_id: string }>) {
    const others = linked.get(row.cited_id);
    if (others) others.push(row.other_id);
    else linked.set(row.cited_id, [row.other_id]);
  }
  return linked;
}

function citedFileColumns(
  db: DatabaseSync,
  projectId: string,
  ids: readonly string[],
): Array<SessionFileColumns & { voided_at: string | null }> {
  if (ids.length === 0) return [];
  return db
    .prepare(
      `SELECT s.id, s.changed_files_json, s.changed_files_confirmed, s.voided_at
       FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ?`,
    )
    .all(idListJson(ids), projectId) as unknown as Array<SessionFileColumns & { voided_at: string | null }>;
}

export function readPageBasis(
  db: DatabaseSync,
  projectId: string,
  sections: readonly Pick<KnowledgePageSection, "sourceSessionIds">[],
): PageBasis {
  const cited = sorted(sections.flatMap((section) => section.sourceSessionIds ?? []));
  const files = new Map(citedFileColumns(db, projectId, cited).map((row) => [row.id, citedSessionFiles(row)]));
  const linked = readLinkedSessions(db, cited);
  return pageBasis(
    sections,
    (id) => files.get(id),
    (id) => linked.get(id) ?? [],
  );
}

export function serializeBasis({ lack, cited, files, linked, h, w, unread = [] }: ReviewBasis): string {
  const kept = new Set(cited);
  const left = sorted(unread.filter((id) => kept.has(id)));
  return JSON.stringify({
    lack,
    cited,
    files,
    linked,
    ...(h === undefined ? {} : { h }),
    ...(w === undefined ? {} : { w }),
    ...(left.length > 0 ? { unread: left } : {}),
  });
}

/**
 * The basis to store when a page's progress moves on from the `stored` one. An unread Session the page no longer cites
 * stays among the cited ones, so it returns.
 */
export function movedBasis(
  now: ReviewBasis,
  stored: ReviewBasis | undefined,
  unread: readonly string[],
  w = stored?.w,
): string {
  const cited = sorted([...new Set([...now.cited, ...unread])]);
  return serializeBasis({ ...now, cited, h: stored?.h, w, unread: [...unread] });
}

export function parseBasis(json: string | null): ReviewBasis | undefined {
  const value = parseJson<Partial<ReviewBasis> | null>(json, null);
  if (!value || !Array.isArray(value.cited) || !Array.isArray(value.files) || !Array.isArray(value.linked)) {
    return undefined;
  }
  return {
    lack: value.lack === true,
    cited: value.cited,
    files: value.files,
    linked: value.linked,
    ...(typeof value.h === "number" ? { h: value.h } : {}),
    ...(typeof value.w === "number" ? { w: value.w } : {}),
    ...(Array.isArray(value.unread) ? { unread: value.unread } : {}),
  };
}

/** What a token holds to show that nothing a move depends on changed since its read. */
export function basisDigest(
  now: ReviewBasis,
  storedBasis: string | null,
  reviewedRevision: number,
  position: { completedAt: string; id?: string } | undefined,
): string {
  const { lack, cited, files, linked } = now;
  // `w` only says what later reads name; no move depends on it, and a write without a cursor raises it.
  const stored = parseBasis(storedBasis);
  return createHash("sha256")
    .update(
      JSON.stringify([
        { lack, cited, files, linked },
        stored ? serializeBasis({ ...stored, w: undefined }) : null,
        reviewedRevision,
        position?.completedAt ?? null,
        position?.id ?? null,
      ]),
    )
    .digest("hex")
    .slice(0, 16);
}

/** The candidate test of one basis, its sets built once for many Sessions. */
export function candidateUnder(basis: ReviewBasis): (id: string, files: ReadonlySet<string> | undefined) => boolean {
  const cited = new Set(basis.cited);
  const linked = new Set(basis.linked);
  const paths = new Set(basis.files);
  return (id, files) =>
    !cited.has(id) && (basis.lack || !files || linked.has(id) || [...files].some((file) => paths.has(file)));
}

/**
 * Whether some Session can be a candidate now that was none before:
 * `W.cited ⊄ N.cited ∨ (¬W.lack ∧ (N.lack ∨ N.files ⊄ W.files ∨ N.linked ⊄ W.linked))`. With `W.lack` every Session
 * that was not cited was a candidate already, so only a dropped citation can bring one back.
 */
export function mayReturn(now: ReviewBasis, before: ReviewBasis): boolean {
  const within = (part: readonly string[], whole: readonly string[]) => {
    const set = new Set(whole);
    return part.every((value) => set.has(value));
  };
  return (
    !within(before.cited, now.cited) ||
    (!before.lack && (now.lack || !within(now.files, before.files) || !within(now.linked, before.linked)))
  );
}

/** Whether a cited Session was received again, `e > w` or left in the stored basis, and no read listed it since. */
export function unlistedCitation(
  reviewedRevision: number,
  stored: ReviewBasis | undefined,
): (id: string, revision: number) => boolean {
  const left = new Set(stored?.unread);
  const known = stored?.w ?? reviewedRevision;
  return (id, revision) => revision > known || left.has(id);
}

export const idsOf = (sessions: readonly { id: string }[]): string[] => sessions.map((session) => session.id);

export interface UnreadCitation extends Required<PagePoint> {
  revision: number;
  /** A voided Session, or one in progress, stays unread and is shown nowhere until it is readable. */
  visible: boolean;
}

/**
 * The Sessions received again and not listed since: those of `cited` with `e > w`, and those the stored basis holds as
 * unread, cited or not. Only a read that lists a Session takes it off (`stillUnread`): neither dropping its citation nor
 * voiding it does. The late list leaves cited Sessions out, so whatever moves the progress without a read keeps these.
 */
export function readUnreadCitations(
  db: DatabaseSync,
  page: { projectId: string; reviewedRevision: number; stored: ReviewBasis | undefined },
  cited: readonly string[],
): UnreadCitation[] {
  const ids = [...new Set([...cited, ...(page.stored?.unread ?? [])])];
  if (ids.length === 0) return [];
  const unlisted = unlistedCitation(page.reviewedRevision, page.stored);
  const rows = db
    .prepare(
      `SELECT s.id, s.completed_at, s.receipt_revision, s.voided_at IS NULL AND ${NOT_IN_PROGRESS} AS visible
       FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ?`,
    )
    .all(idListJson(ids), page.projectId) as Array<{
    id: string;
    completed_at: string;
    receipt_revision: number;
    visible: number;
  }>;
  return rows
    .filter((row) => unlisted(row.id, row.receipt_revision))
    .map((row) => ({
      id: row.id,
      completedAt: row.completed_at,
      revision: row.receipt_revision,
      visible: row.visible === 1,
    }));
}

/**
 * What is left of `unread` after a read that claims `revision`: `unread − D`, where the read listed
 * `D(x) ⟺ visible(x) ∧ e(x) ≤ revision ∧ (x cited ∨ (key(x) ≤ p ∧ (no h ∨ e(x) > h) ∧ candidate(x)))`:
 * it names every cited one, and lists the others as late or returned ones only while the page can want them.
 */
export function stillUnread(
  db: DatabaseSync,
  page: { projectId: string; position: PagePoint | undefined; h: number | undefined; basis: ReviewBasis },
  unread: readonly UnreadCitation[],
  revision: number,
): UnreadCitation[] {
  const { position, h, basis } = page;
  const cited = new Set(basis.cited);
  const passed = unread.filter(
    (session) =>
      session.visible &&
      session.revision <= revision &&
      (cited.has(session.id) ||
        (position && atOrBefore(session, position) && (h === undefined || session.revision > h))),
  );
  const uncited = passed.filter(({ id }) => !cited.has(id)).map(({ id }) => id);
  const files = new Map(citedFileColumns(db, page.projectId, uncited).map((row) => [row.id, sessionFiles(row)]));
  const candidate = candidateUnder(basis);
  const listed = new Set(passed.filter(({ id }) => cited.has(id) || candidate(id, files.get(id))).map(({ id }) => id));
  return unread.filter(({ id }) => !listed.has(id));
}

/**
 * Before a Session row goes, takes its id and the paths only it gave out of every stored basis of the project: `files`
 * becomes its part that the other sources in W still name. A smaller basis can only return more, never less.
 */
export function shrinkReviewBases(db: DatabaseSync, projectId: string, sessionId: string): void {
  const doomed = citedFileColumns(db, projectId, [sessionId])[0];
  if (!doomed) return;
  const doomedFiles = parseChangedFiles(doomed.changed_files_json);
  const update = db.prepare("UPDATE knowledge_pages SET review_basis_json = ? WHERE id = ?");
  for (const page of db
    .prepare("SELECT id, review_basis_json FROM knowledge_pages WHERE project_id = ? AND review_basis_json IS NOT NULL")
    .all(projectId) as Array<{ id: string; review_basis_json: string }>) {
    const basis = parseBasis(page.review_basis_json);
    if (!basis) continue;
    const paths = new Set(basis.files);
    const mentions = basis.cited.includes(sessionId) || basis.linked.includes(sessionId);
    if (!mentions && !doomedFiles.some((file) => paths.has(file))) continue;
    const others = basis.cited.filter((id) => id !== sessionId);
    const kept = new Set(
      citedFileColumns(db, projectId, others).flatMap((row) => parseChangedFiles(row.changed_files_json)),
    );
    update.run(
      serializeBasis({
        ...basis,
        cited: others,
        files: basis.files.filter((file) => kept.has(file)),
        linked: basis.linked.filter((id) => id !== sessionId),
      }),
      page.id,
    );
  }
}

/** What the progress of a page asks of one Session. */
export interface ProgressSession {
  id: string;
  completedAt: string;
  /** Its receipt revision on this machine. */
  revision: number;
  visible: boolean;
  /** F(s): undefined is unknown. */
  files: ReadonlySet<string> | undefined;
  /** The same as a cited source (`citedSessionFiles`). */
  citedFiles: ReadonlySet<string> | undefined;
}

/**
 * The Sessions already passed that can matter under the basis now and could not under the stored one:
 * `visible ∧ key ≤ p ∧ e ≤ r ∧ (no h ∨ e > h) ∧ candidate(x, N) ∧ ¬candidate(x, W)`, in no order.
 */
export function returnedAmong(
  sessions: Iterable<ProgressSession>,
  now: ReviewBasis,
  before: ReviewBasis,
  position: PagePoint,
  reviewedRevision: number,
): ProgressSession[] {
  const isCandidate = candidateUnder(now);
  const wasCandidate = candidateUnder(before);
  const returned: ProgressSession[] = [];
  for (const session of sessions) {
    const { id, revision, files } = session;
    if (!session.visible || revision > reviewedRevision) continue;
    if (before.h !== undefined && revision <= before.h) continue;
    if (!atOrBefore(session, position)) continue;
    if (isCandidate(id, files) && !wasCandidate(id, files)) returned.push(session);
  }
  return returned;
}

export interface ProgressSessionRow extends SessionFileColumns {
  completed_at: string;
  receipt_revision: number;
  visible: number;
  voided_at: string | null;
}

export const progressSession = (row: ProgressSessionRow): ProgressSession => ({
  id: row.id,
  completedAt: row.completed_at,
  revision: row.receipt_revision,
  visible: row.visible === 1,
  files: sessionFiles(row),
  citedFiles: citedSessionFiles(row),
});

/** The light columns of a project's Sessions, the readable ones only. One read of the project's completion index. */
export function readReadableSessions(db: DatabaseSync, projectId: string): ProgressSession[] {
  const rows = db
    .prepare(
      `SELECT id, completed_at, receipt_revision, changed_files_json, changed_files_confirmed, voided_at, 1 AS visible
       FROM ${throughIndex("idx_sessions_project_voided_completed", "sessions")}
       WHERE project_id = ? AND voided_at IS NULL AND ${NOT_IN_PROGRESS}`,
    )
    .all(projectId) as unknown as ProgressSessionRow[];
  return rows.map(progressSession);
}

/**
 * The arrivals a page has not reviewed that can matter to it (`candidateUnder` its basis now, as SQL): revision above
 * the reviewed one, key at or before the position, not cited. `related` is undefined when every one of them can.
 */
export function arrivalFilter(
  page: { projectId: string; reviewedRevision: number },
  after: PagePoint,
  readRevision: number,
  basis: ReviewBasis,
) {
  const range = `s.project_id = ? AND s.receipt_revision > 0 AND s.receipt_revision > ? AND s.receipt_revision <= ?
         AND s.voided_at IS NULL AND ${NOT_IN_PROGRESS}
         AND s.completed_at <= ? AND (s.completed_at < ? OR ? IS NULL OR s.id <= ?)
         AND s.id NOT IN (SELECT value FROM json_each(?))`;
  const citedJson = idListJson(basis.cited);
  const rangeValues = [
    page.projectId,
    page.reviewedRevision,
    readRevision,
    after.completedAt,
    after.completedAt,
    after.id ?? null,
    after.id ?? null,
    citedJson,
  ];
  if (basis.lack) return { range, rangeValues, related: undefined, relatedValues: [] };
  // Each link side is a seek on the (session_id, related_session_id) key per cited Session, and the cited Sessions are
  // an id list read first: an `OR` of two `IN` lists left the choice between the two link indexes, or a scan of the
  // links, to the planner statistics (docs/architecture.md, "資料庫沒有規劃器統計").
  const related = `(
           EXISTS (
             SELECT 1 FROM json_each(?) c CROSS JOIN ${throughIndex("sqlite_autoindex_session_links_2", "l")}
             WHERE l.session_id = s.id AND l.related_session_id = c.value AND ${LIVE_LINK_SQL("l")}
           )
           OR EXISTS (
             SELECT 1 FROM json_each(?) c CROSS JOIN ${throughIndex("sqlite_autoindex_session_links_2", "l")}
             WHERE l.session_id = c.value AND l.related_session_id = s.id AND ${LIVE_LINK_SQL("l")}
           )
           OR NOT (${changedFilesConfirmedSql("s.changed_files_json", "s.changed_files_confirmed")})
           OR EXISTS (
             SELECT 1 FROM json_each(CASE WHEN json_valid(s.changed_files_json) THEN s.changed_files_json ELSE '[]' END) f
             WHERE f.value IN (SELECT value FROM json_each(?))
           )
         )`;
  return { range, rangeValues, related, relatedValues: [citedJson, citedJson, JSON.stringify(basis.files)] };
}
