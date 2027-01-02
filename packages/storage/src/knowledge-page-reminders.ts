/** The reminders of the attention list about Knowledge pages: which pages ask for a person, and what each is about. */
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import type { KnowledgePageRecord } from "@work-intelligence/core";
import type { ReminderFacts } from "./attention-facts.js";
import { throughIndex } from "./database-schema.js";
import { readPagesById } from "./knowledge-context-pages.js";
import {
  atOrBefore,
  idsOf,
  NOT_IN_PROGRESS,
  progressSession,
  type PageBasis,
  type PagePoint,
  type ProgressSession,
  type ProgressSessionRow,
  type ReviewBasis,
} from "./knowledge-page-progress.js";
import { knownSections, sessionCoverage, type PageRow } from "./knowledge-page-row.js";
import { parseMarks } from "./knowledge-page-source-marks.js";
import { pendingRequestIds } from "./knowledge-page-requests.js";
import { byPosition, placeUnder, SessionsAfter, type PageWaiting } from "./knowledge-page-waiting.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { currentDataRevision } from "./session-receipt.js";
import { compareSqlText } from "./sql-text-order.js";

/** What is asked of the pages that wait for a person, each page read once. One that is gone is in no answer. */
export interface PageReminders {
  itemsOf(pageIds: readonly string[]): PageReminderItem[];
  /** What the reminder of each listed page among `pageIds` is compared by; the Sessions are read only for those. */
  factsOf(pageIds: readonly string[]): ReadonlyMap<string, ReminderFacts>;
  /**
   * What the check that nothing changed before a choice arrived is made of, for each listed page among `pageIds`:
   * the page, what it asks to check, and counts and newest write stamps of the Sessions it can wait for. Aggregated
   * by the engine, so no Session is read back.
   */
  revisionsOf(pageIds: readonly string[]): ReadonlyMap<string, unknown>;
}

/** The rows and records of the asked pages, and what `records` filled in for them. */
interface TakenPages {
  take(pageIds: readonly string[]): { rows: PageRow[]; asked: KnowledgePageRecord[] };
  late: Map<string, string[]>;
  basis: Map<string, PageBasis>;
  /** Of the snapshot, when the caller has read it. */
  revision: number | undefined;
}

/** What the reminders take of the page service: the records of rows and the passed Sessions that came back to it. */
export interface ReminderPageReader {
  records(rows: readonly PageRow[], out: PageRecordDetails): KnowledgePageRecord[];
  returned(
    row: PageRow,
    now: ReviewBasis,
    sessionsByProject: Map<string, ProgressSession[]>,
  ): ReadonlyArray<{ id: string }>;
}

/** Filled while records are built, by page: the ids of its late Sessions and its basis now. */
export interface PageRecordDetails {
  late?: Map<string, string[]>;
  basis?: Map<string, PageBasis>;
  /** Not filled: of the snapshot, when the caller has read it. */
  revision?: number;
  /** Not filled: whether the kept state of the pages is that of their records, when the caller has read it. */
  kept?: boolean;
}

/** What a page's reminder shows. */
type PageReminderItem = Pick<
  KnowledgePageRecord,
  "id" | "projectId" | "slug" | "title" | "newSessionCount" | "needsReview" | "updateRequestedAt" | "updatedAt"
>;

/** Which completion and which void or restore of a cited source a review record is about. */
interface SourceOccurrence {
  completedAt: string;
  /** How many times it has been voided or restored. */
  voidChanges: number;
}

/** Sorts after every id. */
const LAST_ID = "\u{10ffff}";

const flaggedSources = (page: KnowledgePageRecord): string[] =>
  (page.reviewSections ?? []).flatMap(({ sources }) => sources.map((source) => source.sourceSessionId));

/** The `k` of each section of `row` under its heading; more than one section of a heading keeps them all. */
function sectionChecks(row: PageRow): Map<string, number[]> {
  const marks = parseMarks(row.source_marks_json);
  const checks = new Map<string, number[]>();
  knownSections(row.sections_json, "beside").forEach(({ heading }, index) => {
    const k = marks[index]?.k ?? 0;
    const held = checks.get(heading);
    if (held) held.push(k);
    else checks.set(heading, [k]);
  });
  return checks;
}

/** Which condition listed the page follows from the parts, so a part that goes away is never a change of its own. */
function pageReminderFacts(
  page: KnowledgePageRecord,
  waiting: PageWaiting | undefined,
  requests: readonly string[],
  occurrences: ReadonlyMap<string, SourceOccurrence>,
  checkedTo: ReadonlyMap<string, readonly number[]>,
): ReminderFacts {
  return {
    ...(waiting?.undetermined ? { undetermined: waiting.undetermined } : {}),
    own: [
      page.title,
      page.question,
      page.unreadable?.includes("sections")
        ? "unreadable"
        : page.sections.map(({ heading, content }) => [heading, content]),
    ],
    related: [
      ...requests.map((id) => `requested:${id}`),
      ...page.sections.flatMap(({ sourceSessionIds }) => sourceSessionIds.map((id) => `source:${id}`)),
      ...(page.reviewSections ?? []).flatMap(({ heading, sources }) =>
        sources.flatMap(({ sourceSessionId, reasons }) =>
          // Which check it is: the section's `k` moves when it is checked again, and a source that finishes further work,
          // or is voided or restored again, needs a new one.
          reasons.map((reason) => {
            const { completedAt, voidChanges } = occurrences.get(sourceSessionId) ?? {};
            return `review:${JSON.stringify([heading, sourceSessionId, completedAt, reason, checkedTo.get(heading), voidChanges])}`;
          }),
        ),
      ),
      ...[...(waiting?.related ?? [])].map((session) => `waiting:${session}`),
    ],
  };
}

export class KnowledgePageReminders {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly pages: ReminderPageReader,
  ) {}

  /**
   * The pages by id: each is read when it is first asked for. `revision` is that of the snapshot, once it is read, and
   * `kept` tells whether the kept state of the pages is that of their records, as far as the caller has read it by then.
   */
  public byId(revision?: number, kept?: () => boolean | undefined): PageReminders {
    const basis = new Map<string, PageBasis>();
    const late = new Map<string, string[]>();
    const rowsById = new Map<string, PageRow>();
    const recordsById = new Map<string, KnowledgePageRecord>();
    const take = (pageIds: readonly string[]) => {
      const wanted = [...new Set(pageIds)];
      const unread = wanted.filter((id) => !rowsById.has(id));
      if (unread.length > 0) {
        const read = readPagesById(this.db, unread);
        for (const row of read) rowsById.set(row.id, row);
        for (const page of this.pages.records(read, { late, basis, revision, kept: kept?.() }))
          recordsById.set(page.id, page);
      }
      return {
        rows: wanted.flatMap((id) => rowsById.get(id) ?? []),
        asked: wanted.flatMap((id) => recordsById.get(id) ?? []),
      };
    };
    return this.answers({ take, late, basis, revision });
  }

  private answers({ take, late, basis, revision }: TakenPages): PageReminders {
    return {
      itemsOf: (pageIds) => take(pageIds).asked,
      factsOf: (pageIds) => {
        const { rows: askedRows, asked } = take(pageIds);
        const waiting = this.waitingOf(askedRows, basis, revision ?? currentDataRevision(this.db));
        const requests = pendingRequestIds(this.db, pageIds);
        const occurrences = this.sourceOccurrences(asked.flatMap(flaggedSources));
        const marks = new Map(askedRows.map((row) => [row.id, sectionChecks(row)]));
        return new Map(
          asked.map((page) => [
            page.id,
            pageReminderFacts(
              page,
              waiting.get(page.id),
              requests.get(page.id) ?? [],
              occurrences,
              marks.get(page.id)!,
            ),
          ]),
        );
      },
      revisionsOf: (pageIds) => {
        const { rows: askedRows, asked } = take(pageIds);
        const after = this.sessionsAfterPositions(askedRows);
        const named = new Map(asked.map((page) => [page.id, [...(late.get(page.id) ?? []), ...flaggedSources(page)]]));
        const changes = this.changesOf(new Set([...named.values()].flat()));
        const requests = pendingRequestIds(this.db, pageIds);
        return new Map(
          asked.map((page) => {
            const written = named.get(page.id)!.flatMap((id) => changes.get(id) ?? []);
            const latest = written.length > 0 ? Math.max(...written) : null;
            return [
              page.id,
              [
                page.version,
                page.updatedAt,
                requests.get(page.id) ?? [],
                page.unreadable ?? page.reviewSections,
                basis.get(page.id)?.basis,
                after.get(page.id),
                late.get(page.id)?.length ?? 0,
                latest,
              ],
            ];
          }),
        );
      },
    };
  }

  /** The number of the last write of each Session. */
  private changesOf(sessionIds: ReadonlySet<string>): Map<string, number> {
    const rows = this.db
      .prepare(`SELECT s.id, s.change_seq FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`)
      .all(idListJson(sessionIds)) as Array<{ id: string; change_seq: number }>;
    return new Map(rows.map((row) => [row.id, row.change_seq]));
  }

  /**
   * How many readable Sessions follow each page's position, and the newest write among them: one aggregate per gap
   * between a project's sorted positions, added up from the newest gap; pages at one position have none between them.
   * Each Session after the earliest is read once.
   */
  private sessionsAfterPositions(rows: readonly PageRow[]): Map<string, [count: number, latest: number]> {
    const found = new Map<string, [number, number]>();
    const statement = this.db.prepare(
      `SELECT COUNT(*) AS count, MAX(s.change_seq) AS latest
       FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
       WHERE s.project_id = ?1 AND s.voided_at IS NULL AND ${NOT_IN_PROGRESS}
         AND s.completed_at >= ?2 AND (s.completed_at > ?2 OR s.id > ?3)
         AND (?4 IS NULL OR (s.completed_at <= ?4 AND (s.completed_at < ?4 OR ?5 IS NULL OR s.id <= ?5)))`,
    );
    const placed = rows.flatMap((row) => {
      const position = sessionCoverage(row);
      return position ? [{ row, position }] : [];
    });
    for (const projectId of new Set(placed.map(({ row }) => row.project_id))) {
      const newestFirst = placed
        .filter(({ row }) => row.project_id === projectId)
        // A position without an id takes every Session of its instant, so it follows every id of that instant.
        .sort(
          (left, right) =>
            compareSqlText(right.position.completedAt, left.position.completedAt) ||
            Number(right.position.id === undefined) - Number(left.position.id === undefined) ||
            compareSqlText(right.position.id ?? "", left.position.id ?? ""),
        );
      let count = 0;
      let latest = 0;
      let above: PagePoint | undefined;
      for (const { row, position } of newestFirst) {
        if (!isDeepStrictEqual(position, above)) {
          const gap = statement.get(
            projectId,
            position.completedAt,
            // Without an id, nothing of the instant itself is after the position: no id follows this one.
            position.id ?? LAST_ID,
            above?.completedAt ?? null,
            above?.id ?? null,
          ) as { count: number; latest: number | null };
          count += gap.count;
          latest = Math.max(latest, gap.latest ?? 0);
          above = position;
        }
        found.set(row.id, [count, latest]);
      }
    }
    return found;
  }

  private sourceOccurrences(sessionIds: readonly string[]): Map<string, SourceOccurrence> {
    if (sessionIds.length === 0) return new Map();
    const rows = this.db
      .prepare(
        `SELECT s.id, s.completed_at,
           (SELECT COUNT(*) FROM ${throughIndex("idx_void_audit_target", "a")} WHERE a.target_type = 'session' AND a.target_id = s.id) AS voidChanges
         FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`,
      )
      .all(idListJson([...new Set(sessionIds)])) as Array<{ id: string; completed_at: string; voidChanges: number }>;
    return new Map(rows.map((row) => [row.id, { completedAt: row.completed_at, voidChanges: row.voidChanges }]));
  }

  /**
   * The Sessions each written page waits for: those after its position, the arrivals before it and those that came back.
   * No list is cut, so a voided Session never lets one behind a limit in. Cost: the Sessions of each project after its
   * earliest position once, the arrivals of each page, and the Sessions that share a page's files.
   */
  private waitingOf(
    rows: readonly PageRow[],
    bases: ReadonlyMap<string, PageBasis>,
    revision: number,
  ): Map<string, PageWaiting> {
    const waiting = new Map<string, PageWaiting>();
    const readable = new Map<string, ProgressSession[]>();
    const columns = `s.id, s.completed_at, s.receipt_revision, s.changed_files_json, s.changed_files_confirmed,
      s.voided_at, 1 AS visible`;
    const written = rows.flatMap((row) => {
      const position = sessionCoverage(row);
      const basis = bases.get(row.id);
      return position && basis ? [{ row, position, basis }] : [];
    });
    for (const projectId of new Set(written.map(({ row }) => row.project_id))) {
      const pages = written.filter(({ row }) => row.project_id === projectId);
      const earliest = pages
        .map(({ position }) => position.completedAt)
        .reduce((least, at) => (compareSqlText(at, least) < 0 ? at : least));
      const after = new SessionsAfter(
        (
          this.db
            .prepare(
              `SELECT ${columns} FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
               WHERE s.project_id = ? AND s.voided_at IS NULL AND ${NOT_IN_PROGRESS} AND s.completed_at >= ?`,
            )
            .all(projectId, earliest) as unknown as ProgressSessionRow[]
        )
          .map(progressSession)
          .sort(byPosition),
      );
      const reviewed = Math.min(...pages.map(({ row }) => row.reviewed_through_revision));
      // What any page of the project has not reviewed, read once and shared out by each page's revision and position.
      const arrivals =
        revision > reviewed
          ? (
              this.db
                .prepare(
                  `SELECT ${columns} FROM ${throughIndex("idx_sessions_project_receipt", "s")}
                   WHERE s.project_id = ? AND s.receipt_revision > ? AND s.receipt_revision > 0
                     AND s.receipt_revision <= ? AND s.voided_at IS NULL AND ${NOT_IN_PROGRESS}`,
                )
                .all(projectId, reviewed, revision) as unknown as ProgressSessionRow[]
            ).map(progressSession)
          : [];
      for (const { row, position, basis } of pages) {
        const found = after.waiting(position, basis);
        const place = placeUnder(basis);
        const returned = new Set(idsOf(this.pages.returned(row, basis.basis, readable)));
        const earlier = returned.size > 0 ? readable.get(projectId)!.filter(({ id }) => returned.has(id)) : [];
        // Not narrowed to the page's files: `place` judges each as it does a Session after the position.
        earlier.push(
          ...arrivals.filter(
            (session) => session.revision > row.reviewed_through_revision && atOrBefore(session, position),
          ),
        );
        for (const session of earlier) {
          const at = place(session);
          if (at === "related") found.related.add(`${session.id}@${session.completedAt}`);
          else if (at === "undetermined") found.undetermined += 1;
        }
        waiting.set(row.id, found);
      }
    }
    return waiting;
  }
}
