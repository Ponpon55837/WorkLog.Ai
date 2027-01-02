/**
 * What a Knowledge page's review progress is judged against (#659). The basis N of the page now is derived from its
 * sections and the Sessions they cite; W is the basis stored when the progress last moved. A Session x can matter to a
 * page under a basis B when `x ∉ B.cited ∧ (B.lack ∨ F(x) = unknown ∨ x ∈ B.linked ∨ F(x) ∩ B.files ≠ ∅)`, where
 * F(x) is its changed files when that list is confirmed; of one that nobody can read each answer is two (`TwoAnswers`). A Session the progress already passed comes back when it can
 * matter under N and could not under W.
 *
 * `w` is the data revision the page's writer knew: a cited Session received after it (`e > w`) changed without the
 * writer, and a whole read names it. Writing a source into the page is knowing it, so one that leaves the page is left
 * to relevance.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { decode, type KnowledgePageSection } from "@work-intelligence/core";
import { changedFilesConfirmedSql } from "./changed-files-confirmation.js";
import { throughIndex } from "./database-schema.js";
import { rebound } from "./prepared-statements.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { compareSqlText } from "./sql-text-order.js";
import { LINKED_TO_LISTED_SQL, linkedSessionRows } from "./query/link-candidates.js";
import { sessionNotInProgressSql } from "./query/session-index-sql.js";
import { readChangedFiles } from "./stored-json.js";
import { CELLS } from "./stored-cells.js";
import { storedEntriesSql } from "./stored-cell-sql.js";
import { both, not, told, UNTOLD, type TwoAnswers } from "./two-answers.js";

/** A Session row without this is one a read can list. */
export const NOT_IN_PROGRESS = sessionNotInProgressSql("");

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
  /** No sections, or a section none of whose sources has a confirmed, non-empty file list: surely so. */
  lack: boolean;
  cited: string[];
  files: string[];
  /** Sessions with a live link to a cited one, the cited ones excluded. */
  linked: string[];
  /**
   * Nobody can read all that this comes from: the sections of the page or the files of a source, or in W what the page
   * was passed under. What is here holds, and any other Session may matter as well.
   */
  unknown?: true;
  /** In W only: the revision the page was reviewed through when it was first written. */
  h?: number;
  /** In W only: the revision a whole read last checked this content to. Without it the reviewed revision stands in. */
  w?: number;
}

/** How far the page's sources can show that a Session does not matter. */
type PageEvidence = "none" | "partial" | "full";

export interface PageBasis {
  basis: ReviewBasis;
  evidence: PageEvidence;
}

export interface SessionFileColumns {
  id: string;
  changed_files_json: string;
  changed_files_confirmed: number;
}

/** F(s). Undefined is a list nobody confirmed, which differs from a confirmed empty one. */
export type SessionFiles = ReadonlySet<string> | "unreadable" | undefined;

export function sessionFiles(row: Omit<SessionFileColumns, "id">): SessionFiles {
  const { files, unreadable } = readChangedFiles(row.changed_files_json);
  if (unreadable) return "unreadable";
  return files.length > 0 || row.changed_files_confirmed === 1 ? new Set(files) : undefined;
}

/** The files themselves, where they are known. */
export const knownFiles = (files: SessionFiles): ReadonlySet<string> | undefined =>
  files === "unreadable" ? undefined : files;

/** The files a Session vouches for as a cited source: a voided one vouches for none, so its files are unknown. */
export function citedSessionFiles(row: Omit<SessionFileColumns, "id"> & { voided_at: string | null }): SessionFiles {
  return row.voided_at === null ? sessionFiles(row) : undefined;
}

/** What a page cites, by section. "unreadable" is not that it cites nothing. */
export type PageSections = readonly Pick<KnowledgePageSection, "sourceSessionIds">[] | "unreadable";

/** The basis of sections nobody can read: each Session may matter to the page, and none surely does or does not. */
const unknownBasis = (): ReviewBasis => ({ lack: false, cited: [], files: [], linked: [], unknown: true });

const sorted = (values: Iterable<string>) => [...new Set(values)].sort();

/** `filesOf` answers for a cited Session of the page's project; any other has no known files. O(cited files + links). */
export function pageBasis(
  sections: PageSections,
  filesOf: (id: string) => SessionFiles,
  linkedOf: (id: string) => Iterable<string>,
): PageBasis {
  if (sections === "unreadable") return { basis: unknownBasis(), evidence: "none" };
  const cited = sorted(sections.flatMap((section) => section.sourceSessionIds));
  const citedSet = new Set(cited);
  /** Whether the sources of some section give it no file to judge by; `mayGive`: a list nobody can read counts as a file. */
  const lacks = (mayGive: boolean) =>
    sections.length === 0 ||
    sections.some(
      ({ sourceSessionIds }) =>
        !sourceSessionIds.some((id) => {
          const own = filesOf(id);
          return own === "unreadable" ? mayGive : (own?.size ?? 0) > 0;
        }),
    );
  const files: string[] = [];
  const linked: string[] = [];
  const unread = cited.some((id) => filesOf(id) === "unreadable");
  let partial = false;
  for (const id of cited) {
    const own = knownFiles(filesOf(id));
    if (own) for (const file of own) files.push(file);
    else partial = true;
    for (const other of linkedOf(id)) if (!citedSet.has(other)) linked.push(other);
  }
  return {
    basis: {
      lack: lacks(true),
      cited,
      files: sorted(files),
      linked: sorted(linked),
      ...(unread ? { unknown: true } : {}),
    },
    evidence: lacks(false) ? "none" : partial ? "partial" : "full",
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
  for (const row of linkedSessionRows(db, list)) {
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
       FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ${rebound()}`,
    )
    .all(idListJson(ids), projectId) as unknown as Array<SessionFileColumns & { voided_at: string | null }>;
}

/** The bases of several contents of a project's page in one snapshot: a source that more than one cites is read once. */
export function pageBasisReader(db: DatabaseSync, projectId: string): (sections: PageSections) => PageBasis {
  const files = new Map<string, SessionFiles>();
  const linked = new Map<string, string[]>();
  return (sections) => {
    const cited = sections === "unreadable" ? [] : sections.flatMap((section) => section.sourceSessionIds);
    const unread = sorted(cited).filter((id) => !files.has(id));
    for (const id of unread) files.set(id, undefined);
    for (const row of citedFileColumns(db, projectId, unread)) files.set(row.id, citedSessionFiles(row));
    for (const [id, others] of readLinkedSessions(db, unread)) linked.set(id, others);
    return pageBasis(
      sections,
      (id) => files.get(id),
      (id) => linked.get(id) ?? [],
    );
  };
}

export function readPageBasis(db: DatabaseSync, projectId: string, sections: PageSections): PageBasis {
  return pageBasisReader(db, projectId)(sections);
}

export function serializeBasis({ lack, cited, files, linked, unknown, h, w }: ReviewBasis): string {
  return JSON.stringify({
    lack,
    cited,
    files,
    linked,
    ...(unknown ? { unknown } : {}),
    ...(h === undefined ? {} : { h }),
    ...(w === undefined ? {} : { w }),
  });
}

/**
 * What a read judged the passed Sessions under. Of a page nobody can read it listed all that were not surely judged,
 * but only where it compared them with a stored basis: without one no read lists any, so none was judged.
 */
export const judgedUnder = (now: ReviewBasis, isCompared: boolean): ReviewBasis =>
  now.unknown && isCompared ? { lack: true, cited: now.cited, files: now.files, linked: now.linked } : now;

/**
 * The basis to store after a token-backed write. `base` is the one Sessions were passed under: that of its read, `was`,
 * when the write moves the progress, else the stored one. A Session that only the new sources make related returns. A
 * source the write dropped and its writer knew joins the linked ones, judged; one that changed since (`changed`) stays
 * among the cited ones, so it returns too if it still matters.
 * `D = {x ∈ N₀.cited : x ∉ N′.cited ∧ x ∉ changed}`,
 * `W′ = {lack, files: base, cited: (base.cited ∪ N₀.cited) − D, linked: base.linked ∪ D}`. O(cited + linked).
 */
export function movedBasis(
  base: ReviewBasis,
  was: ReviewBasis,
  next: ReviewBasis,
  changed: ReadonlySet<string>,
  h: number | undefined,
  w: number | undefined,
): string {
  const cites = new Set(next.cited);
  const dropped = new Set(was.cited.filter((id) => !cites.has(id) && !changed.has(id)));
  const cited = sorted([...base.cited, ...was.cited].filter((id) => !dropped.has(id)));
  return serializeBasis({
    lack: base.lack,
    files: base.files,
    cited,
    linked: sorted([...base.linked, ...dropped]),
    ...(base.unknown ? { unknown: true } : {}),
    h,
    w,
  });
}

/** The text of a basis that nobody can read, where the one that was there named what has to go. */
const LOST_BASIS = "{}";

export const hasUnreadableBasis = (json: string | null): boolean =>
  decode(CELLS.knowledge_pages.review_basis_json, json).kind === "unreadable";

/**
 * The stored basis, undefined for a page that has none. What nobody can read is not none: it shows of no passed Session
 * that the page was compared with it, and of no source that its content knew it (`w` 0), so all that can matter return.
 */
export function parseBasis(json: string | null): ReviewBasis | undefined {
  const read = decode(CELLS.knowledge_pages.review_basis_json, json);
  if (read.kind === "absent") return undefined;
  if (read.kind === "unreadable") return { ...unknownBasis(), w: 0 };
  const value: Pick<ReviewBasis, "cited" | "files" | "linked"> & Record<string, unknown> = read.value;
  return {
    lack: value.lack === true,
    cited: value.cited,
    files: value.files,
    linked: value.linked,
    ...(value.unknown === true ? { unknown: true } : {}),
    ...(typeof value.h === "number" ? { h: value.h } : {}),
    ...(typeof value.w === "number" ? { w: value.w } : {}),
  };
}

/** What a token holds to show that nothing a move depends on changed since its read. */
export function basisDigest(
  now: ReviewBasis,
  storedBasis: string | null,
  reviewedRevision: number,
  position: { completedAt: string; id?: string } | undefined,
): string {
  const { lack, cited, files, linked, unknown } = now;
  // `w` says what later reads name; a move reads it only to keep a changed source it drops.
  const stored = parseBasis(storedBasis);
  return createHash("sha256")
    .update(
      JSON.stringify([
        { lack, cited, files, linked, unknown },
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
export function candidateUnder(basis: ReviewBasis): (id: string, files: SessionFiles) => TwoAnswers {
  const cited = new Set(basis.cited);
  const linked = new Set(basis.linked);
  const paths = new Set(basis.files);
  return (id, files) => {
    if (cited.has(id)) return told(false);
    if (basis.lack || linked.has(id)) return told(true);
    if (files !== "unreadable" && (!files || [...files].some((file) => paths.has(file)))) return told(true);
    return files === "unreadable" || basis.unknown ? UNTOLD : told(false);
  };
}

/**
 * Whether a Session the progress passed comes back: `candidate(x, N) ∧ ¬candidate(x, W)`, N the basis `now` and W the
 * stored one, undefined for none.
 */
export function returnsUnder(
  now: ReviewBasis,
  before: ReviewBasis | undefined,
): (id: string, files: SessionFiles) => TwoAnswers {
  const isCandidate = candidateUnder(now);
  const wasCandidate = before ? candidateUnder(before) : () => told(false);
  return (id, files) => both(isCandidate(id, files), not(wasCandidate(id, files)));
}

/**
 * Whether an arrival at or before the position that the page has not reviewed waits for it:
 * `candidate(x, N) ∨ (x ∉ N.cited ∧ t(x) = t(p) ∧ x ≠ p)`. Ids do not tell which of two Sessions of one instant came
 * first, so nothing shows that the page has passed the other one; p itself it has. It waits where that is only possible. `arrivalFilter` is the same as SQL.
 */
export function arrivalWaits(
  basis: ReviewBasis,
  position: PagePoint,
): (session: { id: string; completedAt: string }, files: SessionFiles) => boolean {
  const cited = new Set(basis.cited);
  const isCandidate = candidateUnder(basis);
  return ({ id, completedAt }, files) =>
    isCandidate(id, files).possible || (completedAt === position.completedAt && id !== position.id && !cited.has(id));
}

/**
 * Whether some Session can be a candidate now that was none before:
 * `W.cited ⊄ N.cited ∨ (¬W.lack ∧ (N.lack ∨ N.files ⊄ W.files ∨ N.linked ⊄ W.linked))`. With `W.lack` every Session
 * that was not cited was a candidate already, so only a dropped citation can bring one back. Where either is unknown, one may.
 */
export function mayReturn(now: ReviewBasis, before: ReviewBasis): boolean {
  const within = (part: readonly string[], whole: readonly string[]) => {
    const set = new Set(whole);
    return part.every((value) => set.has(value));
  };
  return (
    before.unknown === true ||
    now.unknown === true ||
    !within(before.cited, now.cited) ||
    (!before.lack && (now.lack || !within(now.files, before.files) || !within(now.linked, before.linked)))
  );
}

/** The `w` of a page: the revision its content's writer knew. */
export const knownRevision = (reviewedRevision: number, stored: ReviewBasis | undefined): number =>
  stored?.w ?? reviewedRevision;

export interface ChangedCitation {
  id: string;
  completedAt: string;
  /** A voided Session, or one in progress, is shown nowhere until it is readable. */
  visible: boolean;
}

/** Those of `ids` in the project received after `known`, `e > known`: the cited sources that changed without the writer. */
export function readChangedCitations(
  db: DatabaseSync,
  projectId: string,
  ids: readonly string[],
  known: number,
): ChangedCitation[] {
  if (ids.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT s.id, s.completed_at, s.voided_at IS NULL AND ${NOT_IN_PROGRESS} AS visible
       FROM ${byIdList("idx_sessions_id_project", "s")} ON s.id = ids.value AND s.project_id = ${rebound()}
       WHERE s.receipt_revision > ?`,
    )
    .all(idListJson(ids), projectId, known) as Array<{ id: string; completed_at: string; visible: number }>;
  return rows.map((row) => ({ id: row.id, completedAt: row.completed_at, visible: row.visible === 1 }));
}

export const idsOf = (sessions: readonly { id: string }[]): string[] => sessions.map((session) => session.id);

/**
 * Before a Session row goes, takes its id and the paths only it gave out of every stored basis of the project: `files`
 * becomes its part that the other sources in W still name. A smaller basis can only return more, never less. The text
 * of one that nobody can read goes as a whole where it holds any of them, and stays a basis nobody can read.
 */
export function shrinkReviewBases(db: DatabaseSync, projectId: string, sessionId: string): void {
  const doomed = citedFileColumns(db, projectId, [sessionId])[0];
  if (!doomed) return;
  const doomedFiles = readChangedFiles(doomed.changed_files_json).files;
  const named = [sessionId, ...doomedFiles].map((name) => JSON.stringify(name).slice(1, -1));
  const update = db.prepare("UPDATE knowledge_pages SET review_basis_json = ? WHERE id = ?");
  for (const page of db
    .prepare("SELECT id, review_basis_json FROM knowledge_pages WHERE project_id = ? AND review_basis_json IS NOT NULL")
    .all(projectId) as Array<{ id: string; review_basis_json: string }>) {
    if (hasUnreadableBasis(page.review_basis_json)) {
      if (named.some((name) => page.review_basis_json.includes(name))) update.run(LOST_BASIS, page.id);
      continue;
    }
    const basis = parseBasis(page.review_basis_json)!;
    const paths = new Set(basis.files);
    const mentions = basis.cited.includes(sessionId) || basis.linked.includes(sessionId);
    if (!mentions && !doomedFiles.some((file) => paths.has(file))) continue;
    const others = basis.cited.filter((id) => id !== sessionId);
    const kept = new Set(
      citedFileColumns(db, projectId, others).flatMap((row) => readChangedFiles(row.changed_files_json).files),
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

/**
 * The revision of a Session's last change here, whatever changed: `e <= c`. A row older than `content_seq` has 0 there.
 * It answers whether a cited source changed; which Sessions arrived late stays with `e`.
 */
export const CHANGED_REVISION_SQL = (alias: string) => `MAX(${alias}.receipt_revision, ${alias}.content_seq)`;

/** What the progress of a page asks of one Session. */
export interface ProgressSession {
  id: string;
  completedAt: string;
  /** Its receipt revision on this machine. */
  revision: number;
  visible: boolean;
  files: SessionFiles;
  /** The same as a cited source (`citedSessionFiles`). */
  citedFiles: SessionFiles;
}

/**
 * The Sessions already passed that can matter under the basis now and could not under the stored one:
 * `visible ∧ key ≤ p ∧ e ≤ r ∧ (no h ∨ e > h) ∧ candidate(x, N) ∧ ¬candidate(x, W)`, in no order; one of which that is
 * only possible is among them.
 */
export function returnedAmong(
  sessions: Iterable<ProgressSession>,
  now: ReviewBasis,
  before: ReviewBasis,
  position: PagePoint,
  reviewedRevision: number,
): ProgressSession[] {
  const returns = returnsUnder(now, before);
  const returned: ProgressSession[] = [];
  for (const session of sessions) {
    const { id, revision, files } = session;
    if (!session.visible || revision > reviewedRevision) continue;
    if (before.h !== undefined && revision <= before.h) continue;
    if (!atOrBefore(session, position)) continue;
    if (returns(id, files).possible) returned.push(session);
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
 * The arrivals a page has not reviewed that wait for it (`arrivalWaits` under its basis now, as SQL): revision above
 * the reviewed one, key at or before the position, not cited. `related` is undefined when every one of them does.
 */
export function arrivalFilter(
  page: { projectId: string; reviewedRevision: number },
  after: PagePoint,
  readRevision: number,
  basis: ReviewBasis,
) {
  const range = `s.project_id = ${rebound()} AND s.receipt_revision > ${rebound()} AND s.receipt_revision > 0 AND s.receipt_revision <= ?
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
  if (basis.lack || basis.unknown) return { range, rangeValues, related: undefined, relatedValues: [] };
  // Each link side is a seek on the (session_id, related_session_id) key per cited Session, and the cited Sessions are
  // an id list read first: an `OR` of two `IN` lists left the choice between the two link indexes, or a scan of the
  // links, to the planner statistics (docs/architecture.md, "資料庫沒有規劃器統計").
  const related = `(
           (s.completed_at = ? AND s.id IS NOT ?)
           OR ${LINKED_TO_LISTED_SQL}
           OR NOT (${changedFilesConfirmedSql("s.changed_files_json", "s.changed_files_confirmed")})
           OR EXISTS (
             SELECT 1 FROM json_each(${storedEntriesSql("s.changed_files_json", CELLS.sessions.changed_files_json)}) f
             WHERE f.value IN (SELECT value FROM json_each(?))
           )
         )`;
  return {
    range,
    rangeValues,
    related,
    relatedValues: [after.completedAt, after.id ?? null, citedJson, citedJson, JSON.stringify(basis.files)],
  };
}
