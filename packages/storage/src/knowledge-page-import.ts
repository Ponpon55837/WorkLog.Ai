/**
 * What an import does to the progress of the Knowledge pages it carries (`knowledge-page-transfer.ts` has the formulas):
 * what each page needs is decided while the import is planned, and written after the planned rows are.
 */
import type { DatabaseSync } from "node:sqlite";
import type { ProjectDataRow } from "@work-intelligence/core";
import {
  CHANGED_REVISION_SQL,
  atOrBefore,
  knownRevision,
  mayReturn,
  NOT_IN_PROGRESS,
  parseBasis,
  progressSession,
  readLinkedSessions,
  returnedAmong,
  citedSessionFiles,
  serializeBasis,
  sessionFiles,
  type PagePoint,
  type PageSections,
  type ProgressSession,
  type ProgressSessionRow,
  type SessionFiles,
} from "./knowledge-page-progress.js";
import {
  adoptedProgress,
  advancedPosition,
  advancedRevision,
  orderedWorld,
  vouchedBy,
  worldBasis,
  type OrderedWorld,
  type PageWorld,
} from "./knowledge-page-transfer.js";
import { throughIndex } from "./database-schema.js";
import { hydrateRow } from "./project-data-spill.js";
import { isLiveLink } from "./query/validity.js";
import { baselineOf, parseMarks, unknownMark, type SectionMark } from "./knowledge-page-source-marks.js";
import { currentDataRevision } from "./session-receipt.js";
import { compareSqlText } from "./sql-text-order.js";
import { citingSections, type StoredKnowledgePageSection } from "./knowledge-page-row.js";
import { readVerification, withoutWord } from "./stored-json.js";

/** The first schema version whose files leave a page's position stopped before what is still pending. */
const STOPPED_POSITION_SCHEMA_VERSION = 72;

export interface PlannedEntry {
  row: ProjectDataRow;
  disposition: string;
}

/** A page whose progress the tail settles: the same content as here, or content taken from the file. */
export type PageTransfer =
  | { kind: "same"; pageId: string; moved: boolean; through: PagePoint }
  | {
      kind: "adopted";
      pageId: string;
      through: PagePoint | undefined;
      label: string | null;
      /** The marks of the sections held here before the write, by `sectionKey`; undefined where nobody can read those. */
      held: ReadonlyMap<string, SectionMark> | undefined;
    };

export interface TransferCounts {
  knowledgePagesConfirmedUnrelated: number;
  knowledgePagesPartialEvidence: number;
}

/** What a page's progress reads of the file beside the planned rows. */
export interface PageFile {
  schemaVersion: number;
  /** By the file's id: the project here. */
  projectIds: ReadonlyMap<string, string>;
  /**
   * The rows that stay out because they were deleted here. Nothing vouches for them, but the file's own basis still
   * cites and links them: without them it would seem to have listed every Session.
   */
  blocked: ReadonlyArray<{ table: string; row: ProjectDataRow }>;
}

const isWritten = ({ disposition }: PlannedEntry) => disposition === "add" || disposition === "update";

type SessionFacts = ProgressSession & { projectId: string };

/** A section is the one held here when its heading, text, sources and baseline are. */
const sectionKey = (section: StoredKnowledgePageSection, pageSourcedThrough: string | null) =>
  JSON.stringify([section.heading, section.content, section.sourceSessionIds, baselineOf(section, pageSourcedThrough)]);

/** A stored Session with the revision of its last change (`CHANGED_REVISION_SQL`), which only `settle` asks for. */
type StoredSession = ProgressSession & { changed: number };

interface StoredPage {
  project_id: string;
  version: number;
  sections_json: string;
  sourced_through: string | null;
  source_marks_json: string | null;
  reviewed_through_revision: number;
  review_basis_json: string | null;
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
}

const text = (value: unknown) => (typeof value === "string" ? value : null);

const pointOf = (completedAt: unknown, id: unknown): PagePoint | undefined => {
  const at = text(completedAt);
  const session = text(id);
  return at === null ? undefined : { completedAt: at, ...(session === null ? {} : { id: session }) };
};

function isInProgress(verification: unknown): boolean {
  return withoutWord(readVerification(text(verification)), "running")?.status === "in_progress";
}

function sessionFacts(row: ProjectDataRow): SessionFacts {
  const full = hydrateRow(row);
  const columns = {
    changed_files_json: String(full.changed_files_json ?? "[]"),
    changed_files_confirmed: Number(full.changed_files_confirmed ?? 0),
    voided_at: (full.voided_at ?? null) as string | null,
  };
  return {
    id: String(full.id),
    projectId: String(full.project_id),
    completedAt: String(full.completed_at),
    // The file holds no revision; `plannedWorld` gives one to each row that will be received here.
    revision: 0,
    visible: columns.voided_at === null && !isInProgress(full.verification_json),
    files: sessionFiles(columns),
    citedFiles: citedSessionFiles(columns),
  };
}

/** Whether two lists are surely one: nobody can say that of a list that cannot be read. */
const sameFiles = (first: SessionFiles, second: SessionFiles) =>
  typeof first !== "object" || typeof second !== "object"
    ? first === undefined && second === undefined
    : first.size === second.size && [...first].every((file) => second.has(file));

function readPage(db: DatabaseSync, pageId: string): StoredPage {
  return db
    .prepare(
      `SELECT project_id, version, sections_json, sourced_through, source_marks_json, reviewed_through_revision,
         review_basis_json, covered_through_completed_at, covered_through_session_id
       FROM knowledge_pages WHERE id = ?`,
    )
    .get(pageId) as unknown as StoredPage;
}

/** A project's Sessions and links as stored. One read of the project's completion index; links are read as asked for. */
function storedWorld(
  db: DatabaseSync,
  projectId: string,
): PageWorld<StoredSession> & { sessions: Map<string, StoredSession> } {
  const rows = db
    .prepare(
      `SELECT id, completed_at, receipt_revision, changed_files_json, changed_files_confirmed, voided_at,
         ${CHANGED_REVISION_SQL("sessions")} AS changed, voided_at IS NULL AND ${NOT_IN_PROGRESS} AS visible
       FROM ${throughIndex("idx_sessions_project_voided_completed", "sessions")} WHERE project_id = ?`,
    )
    .all(projectId) as unknown as Array<ProgressSessionRow & { changed: number }>;
  const linked = new Map<string, string[]>();
  return {
    sessions: new Map(rows.map((row) => [row.id, { ...progressSession(row), changed: row.changed }])),
    linkedOf: (id) => {
      let others = linked.get(id);
      if (!others) linked.set(id, (others = readLinkedSessions(db, [id]).get(id) ?? []));
      return others;
    },
  };
}

/**
 * One import's view of the file's Sessions and links. Each file Session row is hydrated once, when a page asks, and each
 * project's Sessions are read once while planning and once after the writes: O(Sessions + links + pages x citations)
 * and, per page, the run its formula walks. Nothing is built before the plan of the Sessions and links is final, which
 * `TABLE_ORDER` gives the first page.
 */
export class PageImport {
  private facts: Map<string, SessionFacts> | undefined;
  private links: Map<string, Set<string>> | undefined;
  private linkChanges: { added: Map<string, Set<string>>; removed: Map<string, Set<string>> } | undefined;
  private carried: Set<string> | undefined;
  private readonly files = new Map<string, PageWorld>();
  private readonly planned = new Map<string, OrderedWorld>();
  private rows: Map<string, ProjectDataRow> | undefined;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly sessions: readonly PlannedEntry[],
    private readonly sessionLinks: readonly PlannedEntry[],
    private readonly file: PageFile,
    /** Whether the Session stored here says something else than the file's copy of it (content, not times). */
    private readonly differsHere: (row: ProjectDataRow) => boolean,
  ) {}

  /**
   * The same version and content as here: how far this machine moves (formulas 1 and 2). Undefined when nothing may move;
   * `position` is set when the position does, and `writes` when the tail will change the page.
   */
  public sameContent(
    pageId: string,
    imported: ProjectDataRow,
  ): { transfer: PageTransfer; position: PagePoint | undefined; writes: boolean } | undefined {
    const through = pointOf(imported.covered_through_completed_at, imported.covered_through_session_id);
    if (this.file.schemaVersion < STOPPED_POSITION_SCHEMA_VERSION || !through) return undefined;
    const page = readPage(this.db, pageId);
    // A written page without a stored position stands before every Session; a page never written has no progress.
    if (page.version === 0) return undefined;
    const position = pointOf(page.covered_through_completed_at, page.covered_through_session_id) ?? { completedAt: "" };
    let after = this.planned.get(page.project_id);
    if (!after) this.planned.set(page.project_id, (after = orderedWorld(this.plannedWorld(page.project_id))));
    const sections = citingSections(page);
    // Nothing says which Sessions a page cites whose sections nobody can read, so none of them is passed here.
    if (sections === "unreadable") return undefined;
    const { basis } = worldBasis(after, sections);
    const before = parseBasis(page.review_basis_json);
    if (
      before &&
      mayReturn(basis, before) &&
      returnedAmong(after.sessions.values(), basis, before, position, page.reviewed_through_revision).length > 0
    ) {
      return undefined;
    }
    const vouched = this.vouched(page.project_id, through, sections, basis);
    const next = advancedPosition(after, basis, position, page.reviewed_through_revision, vouched);
    const moved = next !== position;
    const revision = advancedRevision(after, basis, next, page.reviewed_through_revision, vouched);
    return {
      transfer: { kind: "same", pageId, moved, through },
      position: moved ? next : undefined,
      writes: moved || revision !== page.reviewed_through_revision,
    };
  }

  /**
   * Content taken from the file. A file written before positions were stopped gives its own position, the later of the
   * fixed one and its checked Session.
   */
  public adopted(imported: ProjectDataRow): PageTransfer {
    const label = text(imported.checked_through_session_id);
    let through = pointOf(imported.covered_through_completed_at, imported.covered_through_session_id);
    if (through && label !== null && this.file.schemaVersion < STOPPED_POSITION_SCHEMA_VERSION) {
      const checked = this.fileFacts().get(label);
      if (checked && !atOrBefore(checked, through)) through = { completedAt: checked.completedAt, id: label };
    }
    return { kind: "adopted", pageId: String(imported.id), through, label, held: this.heldMarks(String(imported.id)) };
  }

  /** After the planned rows are written, in the same transaction. */
  public settle(transfers: readonly PageTransfer[]): TransferCounts {
    const unrelated = new Set<string>();
    const partial = new Set<string>();
    const worlds = new Map<string, OrderedWorld<StoredSession>>();
    const update = this.db.prepare(
      `UPDATE knowledge_pages SET covered_through_completed_at = ?, covered_through_session_id = ?,
         checked_through_session_id = (SELECT id FROM sessions WHERE id = ?), reviewed_through_revision = ?, review_basis_json = ?
       WHERE id = ?`,
    );
    const raise = this.db.prepare(
      "UPDATE knowledge_pages SET reviewed_through_revision = ?, review_basis_json = ? WHERE id = ?",
    );
    for (const transfer of transfers) {
      const page = readPage(this.db, transfer.pageId);
      if (transfer.kind === "adopted") this.land(transfer, page);
      if (!transfer.through) continue;
      let after = worlds.get(page.project_id);
      if (!after) worlds.set(page.project_id, (after = orderedWorld(storedWorld(this.db, page.project_id))));
      const sections = citingSections(page);
      const { basis, evidence } = worldBasis(after, sections);
      const vouched = this.vouched(page.project_id, transfer.through, sections, basis);
      const stored = pointOf(page.covered_through_completed_at, page.covered_through_session_id);
      // The content is known as far as the last revision, less the cited Sessions the file does not vouch for:
      // `w′ = V = ∅ ? max c : min(e or, when that is known, c)(V) − 1`, over the visible ones (a hidden one is received
      // again when restored).
      const { sessions, byKey } = after;
      const last = byKey.reduce((latest, session) => Math.max(latest, session.changed), 0);
      const knownUpTo = (above: number) => {
        // Content that nobody can read shows of no source that its writer knew it.
        if (basis.unknown) return above;
        return basis.cited.reduce((known, id) => {
          const session = sessions.get(id);
          const since = session && (session.revision > above ? session.revision : session.changed);
          return session?.visible && since! > above && !vouched(session) ? Math.min(known, since! - 1) : known;
        }, last);
      };
      if (transfer.kind === "same") {
        const revision = advancedRevision(after, basis, stored!, page.reviewed_through_revision, vouched);
        if (!transfer.moved && revision === page.reviewed_through_revision) continue;
        const before = parseBasis(page.review_basis_json);
        // What this machine already knew stays known, so only a later change can lower the file's claim.
        const known = knownRevision(page.reviewed_through_revision, before);
        const w = Math.max(known, knownUpTo(known));
        // The file tells what its writer passed, not under what this page was: that stays unknown.
        const passedUnder = before?.unknown ? page.review_basis_json : serializeBasis({ ...basis, h: before?.h, w });
        raise.run(revision, passedUnder, transfer.pageId);
        continue;
      }
      const progress = adoptedProgress(after, basis, transfer.through, page.reviewed_through_revision, vouched);
      for (const id of progress.unlisted) (evidence === "full" ? unrelated : partial).add(id);
      const { completedAt, id } = progress.position;
      update.run(
        completedAt,
        id ?? null,
        id !== undefined && transfer.label === id ? id : null,
        progress.revision,
        serializeBasis({ ...basis, w: knownUpTo(0) }),
        transfer.pageId,
      );
    }
    return { knowledgePagesConfirmedUnrelated: unrelated.size, knowledgePagesPartialEvidence: partial.size };
  }

  /** The marks of the sections held here; undefined where nobody can read which sections those are. */
  private heldMarks(pageId: string): Map<string, SectionMark> | undefined {
    const page = this.db
      .prepare("SELECT sections_json, sourced_through, source_marks_json FROM knowledge_pages WHERE id = ?")
      .get(pageId) as Pick<StoredPage, "sections_json" | "sourced_through" | "source_marks_json"> | undefined;
    if (!page) return new Map();
    const sections = citingSections(page);
    if (sections === "unreadable") return undefined;
    const marks = parseMarks(page.source_marks_json);
    return new Map(
      sections.map((section, index) => [
        sectionKey(section, page.sourced_through),
        marks[index] ?? unknownMark(section.sourceSessionIds),
      ]),
    );
  }

  /**
   * Marks for a page taken from the file, after the planned rows are written. A section held here unchanged keeps its
   * mark. Any other starts from `k` = the revision now and
   * `P = { s here : the copy here differs from the file's ∨ the file has no copy ∨ T(file's copy) ≥ C }`, with `T` and
   * the section's baseline `C` as the file wrote them: the one time a clock of another computer is read. A Session this
   * computer does not have is named as missing without a mark, and none that was deleted here comes back into `P`. Where
   * nobody can read which sections were held here, any may have been one with sources to check, so each is to be checked.
   * Sections of the file that nobody can read get no mark, and a section without one knows nothing of its sources.
   */
  private land(transfer: Extract<PageTransfer, { kind: "adopted" }>, page: StoredPage): void {
    this.rows ??= new Map(this.sessions.map(({ row }) => [String(row.id), row]));
    const k = currentDataRevision(this.db);
    const sections = citingSections(page);
    if (sections === "unreadable") return this.writeMarks(transfer.pageId, null);
    const { held } = transfer;
    if (!held)
      return this.writeMarks(
        transfer.pageId,
        sections.map((section) => unknownMark(section.sourceSessionIds)),
      );
    const here = new Set(
      (
        this.db
          .prepare("SELECT id FROM sessions WHERE id IN (SELECT value FROM json_each(?))")
          .all(JSON.stringify(sections.flatMap((section) => section.sourceSessionIds))) as Array<{ id: string }>
      ).map((session) => session.id),
    );
    const marks = sections.map(
      (section): SectionMark =>
        held.get(sectionKey(section, page.sourced_through)) ?? {
          k,
          stale: [...new Set(section.sourceSessionIds)].filter((id) => {
            if (!here.has(id)) return false;
            const row = this.rows!.get(id);
            const baseline = baselineOf(section, page.sourced_through);
            if (!row) return true;
            const full = hydrateRow(row);
            const at = String(full.content_updated_at ?? full.updated_at);
            return (baseline !== null && at >= baseline) || this.differsHere(full);
          }),
        },
    );
    this.writeMarks(transfer.pageId, marks);
  }

  private writeMarks(pageId: string, marks: readonly SectionMark[] | null): void {
    this.db
      .prepare("UPDATE knowledge_pages SET source_marks_json = ? WHERE id = ?")
      .run(marks && JSON.stringify(marks), pageId);
  }

  private vouched(
    projectId: string,
    through: PagePoint,
    sections: PageSections,
    basis: ReturnType<typeof worldBasis>["basis"],
  ) {
    this.carried ??= new Set(
      this.sessions.flatMap(({ row, disposition }) =>
        disposition === "add" || disposition === "update" || disposition === "skip" ? [String(row.id)] : [],
      ),
    );
    let file = this.files.get(projectId);
    if (!file) {
      const sessions = new Map([...this.fileFacts()].filter(([, session]) => session.projectId === projectId));
      const links = this.fileLinks();
      this.files.set(projectId, (file = { sessions, linkedOf: (id) => links.get(id) ?? [] }));
    }
    return vouchedBy(file, this.carried, through, sections, basis);
  }

  private fileFacts(): Map<string, SessionFacts> {
    if (this.facts) return this.facts;
    this.facts = new Map(this.sessions.map(({ row }) => [String(row.id), sessionFacts(row)]));
    for (const row of this.blockedRows("sessions")) {
      const facts = sessionFacts(row);
      this.facts.set(facts.id, { ...facts, projectId: this.file.projectIds.get(facts.projectId) ?? facts.projectId });
    }
    return this.facts;
  }

  private blockedRows(table: "sessions" | "session_links"): ProjectDataRow[] {
    return this.file.blocked.flatMap((entry) => (entry.table === table ? [entry.row] : []));
  }

  /** The links the file has not removed, both directions. */
  private fileLinks(): Map<string, Set<string>> {
    if (this.links) return this.links;
    this.links = new Map();
    for (const row of [...this.sessionLinks.map((link) => link.row), ...this.blockedRows("session_links")]) {
      if (!isLiveLink(row)) continue;
      connect(this.links, String(row.session_id), String(row.related_session_id));
    }
    return this.links;
  }

  /** The links the plan's rows add and take away: a written row is the whole of its pair. */
  private plannedLinks() {
    if (this.linkChanges) return this.linkChanges;
    const added = new Map<string, Set<string>>();
    const removed = new Map<string, Set<string>>();
    for (const { row } of this.sessionLinks.filter(isWritten)) {
      connect(isLiveLink(row) ? added : removed, String(row.session_id), String(row.related_session_id));
    }
    return (this.linkChanges = { added, removed });
  }

  /** The stored world with the Sessions and links the plan writes laid over it. */
  private plannedWorld(projectId: string): PageWorld {
    const stored = storedWorld(this.db, projectId);
    const sessions: Map<string, ProgressSession> = stored.sessions;
    // Rows are written in this order, each raising the revision; only the order counts, not the value.
    let revision = currentDataRevision(this.db);
    for (const entry of this.sessions.filter(isWritten)) {
      const next = this.fileFacts().get(String(entry.row.id))!;
      if (next.projectId !== projectId) continue;
      const current = sessions.get(next.id);
      // The one rule of the receipt revision (`receiptRevisionAssignment`), before the row is written.
      const moves =
        !current ||
        (next.visible &&
          (!current.visible ||
            compareSqlText(next.completedAt, current.completedAt) < 0 ||
            !sameFiles(next.files, current.files)));
      sessions.set(next.id, { ...next, revision: moves ? (revision += 1) : current.revision });
    }
    const { added, removed } = this.plannedLinks();
    return {
      sessions,
      linkedOf: (id) => [
        ...[...stored.linkedOf(id)].filter((other) => !removed.get(id)?.has(other)),
        ...(added.get(id) ?? []),
      ],
    };
  }
}

function connect(links: Map<string, Set<string>>, first: string, second: string): void {
  for (const [from, to] of [
    [first, second],
    [second, first],
  ] as const) {
    const others = links.get(from);
    if (others) others.add(to);
    else links.set(from, new Set([to]));
  }
}
