// Two computers that mix the operations of every work line joined in the stack, and what must hold after each of them.
// The checks read the tables plainly and never call the code they check. Synthetic data only.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import type {
  KnowledgePageRecord,
  KnowledgePageSection,
  ProjectDataExport,
  ReportListName,
} from "../../packages/core/src/index.js";
import { REPORT_LISTS } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "./build-projections.js";
import { importThrough, type ImportPath } from "./import-paths.js";
import { withExportColumnsOf } from "./older-schema-export.js";
import { newDirectory } from "./page-request-world.js";
import { expectProjectionsMatchFacts } from "./projection-truth.js";
import { undoMigrationsAfter } from "./schema-migration-fixture.js";

export const SLUGS = ["architecture", "hive-notes"] as const;
export const KEYS = ["k1", "k2", "k3"] as const;
export const STATUSES = ["passed", "failed", "in_progress", "not_run"] as const;
type Strategy = "merge" | "newer-wins";
type Values = Array<string | number | null>;

export interface RequestRow {
  id: string;
  page_id: string;
  answered_by: string | null;
}
export interface SessionRow {
  id: string;
  made_under: string;
  voided_at: string | null;
  status: string;
  title: string;
}
/** A report as its writer read it. */
export interface SavedReport {
  summaryId: string;
  sources: string[];
  cited: string[];
}

/** A custom period: both dates are given, whatever the period is called. */
export const PERIOD = { period: "month", from: "2030-01-01", to: "2030-01-31", timeZone: "UTC" } as const;

const empty = new Map<string, string>();
process.once("exit", () => {
  for (const path of empty.values()) rmSync(dirname(path), { recursive: true, force: true });
});

/** A new database for one of the two computers, copied from an empty one of its own: migrations run once for each. */
function newDatabase(computer: "first" | "second", directory: string): string {
  let made = empty.get(computer);
  if (!made) {
    made = join(mkdtempSync(join(tmpdir(), "stack-empty-")), "w.sqlite");
    new WorkIntelligenceStore(made).close();
    empty.set(computer, made);
  }
  const path = join(directory, "w.sqlite");
  copyFileSync(made, path);
  return path;
}

export class StackComputer {
  public readonly root: string;
  public readonly reports: SavedReport[] = [];
  /** The Sessions and pages deleted here by themselves: they stay out when their project is put back. */
  public readonly gone = new Set<string>();

  private constructor(
    public store: WorkIntelligenceStore,
    private path: string,
    public projectId: string,
    directory: string,
  ) {
    this.root = `${directory}/orchard`;
  }

  public static first(): StackComputer {
    const directory = newDirectory();
    const path = newDatabase("first", directory);
    const made = new StackComputer(new WorkIntelligenceStore(path), path, "", directory);
    mkdirSync(made.root);
    made.projectId = made.store.addProject("Orchard", made.root).id;
    made.store.updateProject(made.projectId, { status: "tracked" });
    return made;
  }

  /** Another computer, which gets the project from a file of `from`. */
  public static after(from: StackComputer): StackComputer {
    const directory = newDirectory();
    const path = newDatabase("second", directory);
    const made = new StackComputer(new WorkIntelligenceStore(path), path, from.projectId, directory);
    mkdirSync(made.root);
    made.take(from.file(), from.root);
    return made;
  }

  public get db(): DatabaseSync {
    return this.store.databaseHandle;
  }

  public all<Row>(sql: string, ...values: Values): Row[] {
    return this.db
      .prepare(sql)
      .all(...values)
      .map((row) => ({ ...row }) as Row);
  }

  public requests(): RequestRow[] {
    return this.all("SELECT id, page_id, answered_by FROM knowledge_page_update_requests ORDER BY id");
  }

  public sessions(): SessionRow[] {
    return this.all(
      `SELECT id, COALESCE(first_idempotency_key, idempotency_key) AS made_under, voided_at, title,
         json_extract(verification_json, '$.status') AS status FROM sessions ORDER BY completed_at DESC, walk_seq DESC`,
    );
  }

  public pages(): Array<{ id: string; slug: string; version: number }> {
    return this.all("SELECT id, slug, version FROM knowledge_pages ORDER BY id");
  }

  public file(): ProjectDataExport {
    return JSON.parse(
      JSON.stringify(this.store.exportProjectData({ projectIds: [this.projectId] })),
    ) as ProjectDataExport;
  }

  public take(
    bundle: ProjectDataExport,
    from: string,
    {
      strategy = "newer-wins",
      path = "bundle",
      takeBack,
    }: { strategy?: Strategy; path?: ImportPath; takeBack?: string[] } = {},
  ) {
    const here = this.store.getProjectById(this.projectId) !== undefined;
    const taken = importThrough(path, this.store, bundle, {
      strategy,
      ...(here ? {} : { remap: [{ from, to: this.root }] }),
      ...(takeBack ? { takeBack } : {}),
    });
    if (this.store.getProjectById(this.projectId)?.status !== "tracked")
      this.store.updateProject(this.projectId, { status: "tracked" });
    return taken;
  }

  public restart(): void {
    this.store.close();
    this.store = new WorkIntelligenceStore(this.path);
  }

  /** The file of the release before update requests were rows (`schema` 93) or before Sessions kept a first key. */
  public olderFile(schema: 93 | 92): ProjectDataExport {
    const store = this.takenBack(93);
    try {
      const file = withExportColumnsOf(store.databaseHandle, () =>
        JSON.parse(JSON.stringify(store.exportProjectData({ projectIds: [this.projectId] }))),
      ) as ProjectDataExport;
      return { ...file, schemaVersion: schema };
    } finally {
      store.close();
    }
  }

  /**
   * This computer ran the release of `schema` until now, and starts the new one. False where that release could not have
   * held these rows: it kept a Session under the file's own key, one to a key.
   */
  public upgradeFrom(schema: number): boolean {
    const keys = this.sessions().map((row) => row.made_under);
    if (new Set(keys).size < keys.length) return false;
    this.db.exec(
      `UPDATE sessions SET idempotency_key = first_idempotency_key, first_idempotency_key = NULL
         WHERE first_idempotency_key IS NOT NULL`,
    );
    this.store.close();
    const db = new DatabaseSync(this.path);
    undoMigrationsAfter(db, schema);
    db.close();
    this.store = new WorkIntelligenceStore(this.path);
    return true;
  }

  private takenBack(schema: number): WorkIntelligenceStore {
    const path = `${newDirectory()}/older.sqlite`;
    this.db.exec(`VACUUM INTO '${path}'`);
    const store = new WorkIntelligenceStore(path);
    undoMigrationsAfter(store.databaseHandle, schema);
    return store;
  }

  public page(slug: string): KnowledgePageRecord | undefined {
    const list = this.store.listKnowledgePages({ projectRoot: this.root });
    if (list.outcome !== "knowledge_pages") throw new Error(list.outcome);
    return list.items.find((page): page is KnowledgePageRecord => page.slug === slug && "sections" in page);
  }

  /** Asks for a report of the month, reads it to its end and saves one block for every other source. */
  public writeReport(name: string): void {
    const asked = this.store.createReportSynthesisRequest({ ...PERIOD, period: "custom", projectId: this.projectId });
    if (asked.outcome !== "report_synthesis_request") return;
    const { id, sourceSessionIds: sources } = asked.request;
    const read: string[] = [];
    let cursor: string | undefined;
    do {
      const context = this.store.getReportSynthesisContext({ requestId: id, limit: 3, ...(cursor ? { cursor } : {}) });
      if (context.outcome !== "report_context") throw new Error(context.outcome);
      read.push(...context.sessions.map((session) => session.id));
      cursor = "nextCursor" in context.completeness ? context.completeness.nextCursor : undefined;
    } while (cursor);
    expect([...read].sort(), "an Agent reads every source of the report once").toEqual([...sources].sort());
    const cited = sources.filter((_, index) => index % 2 === 0);
    if (cited.length === 0) return;
    const saved = this.store.saveReportSummary({
      requestId: id,
      title: name,
      executiveSummary: "Fictional.",
      highlights: cited.map((source) => ({ title: "Work", detail: "Fictional.", sourceSessionIds: [source] })),
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: sources,
      generatedByAgent: "fixture",
      promptVersion: "report-synthesis-v5",
    });
    if (saved.outcome !== "report_summary_saved") throw new Error(JSON.stringify(saved));
    this.reports.push({ summaryId: saved.summary.id, sources, cited });
  }

  public dispose(): void {
    this.store.close();
  }
}

/** The finished, not voided Sessions of the period: what every reader of the report counts. */
const finishedOf = (on: StackComputer) =>
  on.sessions().filter((row) => row.voided_at === null && row.status !== "in_progress");

/** Every page of a list of the report holds each row once, and as many as the total its first page says. */
function wholeReportList(on: StackComputer, list: ReportListName): string[] {
  const ids: string[] = [];
  let total: number | undefined;
  let cursor: string | undefined;
  do {
    const page = on.store.getReportList(list, { ...PERIOD, projectId: on.projectId, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "report_list") throw new Error(JSON.stringify(page));
    total ??= page.total;
    ids.push(...page.items.map((item) => ("id" in item ? String(item.id) : JSON.stringify(item))));
    cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
  } while (cursor);
  expect(new Set(ids).size, `${list} repeats a row`).toBe(ids.length);
  if (list !== "evidence") expect(ids.length, `${list} total`).toBe(total);
  return ids;
}

/** The report on the Web, for an Agent, as a file and list by list counts the same Sessions. */
export function checkReport(on: StackComputer): void {
  const finished = finishedOf(on);
  const ids = finished.map(({ id }) => id);
  const query = { ...PERIOD, projectId: on.projectId, language: "en-US" } as const;
  const page = on.store.getReportPage(query);
  if (page.outcome !== "report") throw new Error(page.outcome);
  expect(page.totals.sessions).toBe(ids.length);
  expect(page.lists.sessions.total).toBe(ids.length);
  const agent = on.store.getReport(query);
  if (agent.outcome !== "report") throw new Error(agent.outcome);
  expect(agent.totals).toEqual(page.totals);
  const lists = Object.fromEntries(REPORT_LISTS.map((list) => [list, wholeReportList(on, list)]));
  expect(lists.sessions).toEqual(ids);
  expect(lists.inProgress!.length).toBe(
    on.sessions().filter((row) => row.voided_at === null && row.status === "in_progress").length,
  );
  const exported = on.store.exportReport({ ...query, format: "json" });
  if (exported.outcome !== "report_export") throw new Error(exported.outcome);
  const written = JSON.parse(exported.content) as { totals: object; sessions: Array<{ id: string }> };
  expect(written.totals).toEqual(page.totals);
  expect(written.sessions.map(({ id }) => id)).toEqual(ids);
}

/** Each source of a report written by work is in one block, one line or one count, on the page and in the export. */
export function checkSavedReports(on: StackComputer): void {
  const here = new Map(on.sessions().map((row) => [row.id, row]));
  for (const { summaryId, sources, cited } of on.reports) {
    if (on.all("SELECT 1 FROM report_summaries WHERE id = ?", summaryId).length === 0) continue;
    const { works } = on.store.getReportPresentation(summaryId);
    const rest = sources.filter((id) => !cited.includes(id));
    expect(works!.sourceCount).toBe(sources.length);
    expect(works!.works.length).toBe(cited.length);
    expect(works!.unreadable).toBe(rest.filter((id) => !here.has(id)).length);
    expect(works!.voided).toBe(rest.filter((id) => here.get(id)?.voided_at).length);
    const omitted = works!.othersOmitted.reduce((sum, { count }) => sum + count, 0);
    expect(works!.others.length + omitted + works!.voided + works!.unreadable).toBe(rest.length);
    works!.works.forEach((work, index) => {
      const own = here.get(cited[index]!);
      if (!own) expect(work.state, "a work whose record is gone").not.toBe("done");
    });
    const { content } = on.store.exportReportPresentation({ summaryId, revision: 0, locale: "en-US", sources: "list" });
    for (const { title } of works!.others) expect(content).toContain(title);
  }
}

/** The Sessions by page, by cursor and by neighbour are one list with one total. */
export function checkSessionLists(on: StackComputer): void {
  const live = on
    .sessions()
    .filter((row) => row.voided_at === null)
    .map(({ id }) => id);
  const first = on.store.listSessionsPage({ projectId: on.projectId, pageSize: 5 });
  expect(first.pageInfo.total).toBe(live.length);
  const walked: string[] = [];
  let cursor: string | undefined;
  do {
    const page = on.store.listSessionsByCursor(
      { projectId: on.projectId },
      { limit: 3, ...(cursor ? { cursor } : {}) },
    );
    if (page.outcome !== "sessions") throw new Error(page.outcome);
    walked.push(...page.items.map(({ id }) => id));
    cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
  } while (cursor);
  expect(walked).toEqual(live);
  if (live.length === 0) return;
  const place = on.store.getAdjacentSessions({ projectId: on.projectId, sessionId: live.at(-1)! });
  expect(place).toMatchObject({ position: live.length, total: live.length, nextId: null });
}

/** A list a reader goes on with while others write. */
export class OpenWalk {
  private readonly shown: string[] = [];
  /** The Sessions that were in the list at every moment since its first page. */
  private always: Set<string> | undefined;
  private cursor: string | undefined;
  private reportCursor: string | undefined;
  private revision = -1;

  public constructor(private readonly on: StackComputer) {}

  /** Call after every step on this computer. */
  public observe(): void {
    const live = new Set(this.on.sessions().flatMap((row) => (row.voided_at === null ? [row.id] : [])));
    this.always = this.always && new Set([...this.always].filter((id) => live.has(id)));
  }

  /** Loads one more page; true when the list ended, and then nothing that stayed in it was left out or repeated. */
  public more(): boolean {
    const { store, projectId } = this.on;
    const page = store.listSessionsByCursor(
      { projectId },
      { limit: 2, ...(this.cursor ? { cursor: this.cursor } : {}) },
    );
    if (page.outcome !== "sessions") throw new Error(JSON.stringify(page));
    if (!this.always) {
      this.always = new Set();
      for (const row of this.on.sessions()) if (row.voided_at === null) this.always.add(row.id);
    }
    this.shown.push(...page.items.map(({ id }) => id));
    this.cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    expect(new Set(this.shown).size, "a list repeats a Session").toBe(this.shown.length);
    if (this.cursor) return false;
    expect(
      [...this.always].filter((id) => !this.shown.includes(id)),
      "a list leaves out a Session",
    ).toEqual([]);
    return true;
  }

  /** The list of work in progress of the report: a cursor from before a write is refused, one from after it goes on. */
  public moreReport(): void {
    const { store, projectId } = this.on;
    const now = store.getChangeToken().dataRevision;
    if (this.reportCursor) {
      const page = store.getReportList("inProgress", { ...PERIOD, projectId, cursor: this.reportCursor });
      expect(page.outcome).toBe(now === this.revision ? "report_list" : "invalid_cursor");
    }
    const page = store.getReportPage({ ...PERIOD, projectId, language: "en-US" });
    if (page.outcome !== "report") throw new Error(page.outcome);
    this.reportCursor = page.lists.inProgress.nextCursor;
    this.revision = now;
  }
}

/** The links, evidence and first keys of this computer, as every other one that holds the same records must have them. */
export function sharedFacts(on: StackComputer) {
  return {
    keys: on.all("SELECT id, COALESCE(first_idempotency_key, idempotency_key) AS made_under FROM sessions ORDER BY id"),
    links: on.all(
      "SELECT session_id, related_session_id, relation, removed_at IS NULL AS live, changed_at FROM session_links ORDER BY 1, 2",
    ),
    evidence: on.all("SELECT id, session_id, voided_at FROM evidence ORDER BY id"),
    items: on.all("SELECT id, source_session_id, text FROM outstanding_items ORDER BY id"),
  };
}

/** The requests a page, whole or as an Agent reads it, shows to its reader. */
export function shownIds(page: Pick<KnowledgePageRecord, "updateRequests"> | object): string[] {
  return "updateRequests" in page ? (page.updateRequests ?? []).map(({ id }) => id) : [];
}

/**
 * The text and sources of the given pages. The time a section was checked at is left out: a file says an earlier one
 * when a source still needs a check, so that the computer that takes it asks for that check too.
 */
export function writtenPages(on: StackComputer, ids: ReadonlySet<string>) {
  return on
    .all<{ id: string; sections: string }>(
      "SELECT id, version, title, sections_json AS sections, last_author FROM knowledge_pages ORDER BY id",
    )
    .filter((row) => ids.has(row.id))
    .map((row) => ({
      ...row,
      sections: (JSON.parse(row.sections) as KnowledgePageSection[]).map(({ heading, content, sourceSessionIds }) => ({
        heading,
        content,
        sourceSessionIds,
      })),
    }));
}

/** What the pages say to a reader: their text, their state, and what they ask to be read again. */
export function shownPages(on: StackComputer) {
  return SLUGS.map((slug) => {
    const page = on.page(slug);
    if (!page) return undefined;
    const { sections, version, status, newSessionCount, lateSessionCount, reviewSections } = page;
    return { slug, sections, version, status, newSessionCount, lateSessionCount, reviewSections };
  });
}

/** A page waits in the list, on the Web and for an Agent exactly while one of its requests has no answer. */
export function checkRequests(on: StackComputer): void {
  const waiting = (slug: string) => {
    const page = on.pages().find((row) => row.slug === slug);
    return on.requests().filter((row) => row.page_id === page?.id && row.answered_by === null);
  };
  const reminders = on.store.getAttention({ projectId: on.projectId, kind: "knowledge_page", limit: 100 });
  if (!("items" in reminders)) throw new Error(JSON.stringify(reminders));
  const text = JSON.stringify(reminders.items.filter(({ reason }) => reason === "requested"));
  for (const slug of SLUGS) {
    const page = on.page(slug);
    if (!page) continue;
    const pending = waiting(slug).map(({ id }) => id);
    const shown = shownIds(page).sort();
    if (pending.length <= 10) expect(shown).toEqual([...pending].sort());
    expect(text.includes(page.id), `${slug} in the waiting list`).toBe(pending.length > 0);
    const read = on.store.getKnowledgePageContext({ projectRoot: on.root, slug });
    if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
    expect(shownIds(read.page).length).toBe(Math.min(pending.length, 10));
  }
}

const EXPORTED = [
  "sessions",
  "knowledge_pages",
  "knowledge_page_versions",
  "knowledge_page_update_requests",
  "session_links",
  "evidence",
  "void_audit",
  "outstanding_items",
  "session_decisions",
] as const;

/** A file holds every row of the tables it carries, and taking one's own file changes nothing. */
export function checkFile(on: StackComputer): void {
  const file = on.file();
  for (const table of EXPORTED) {
    const [{ n }] = on.all<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`) as [{ n: number }];
    expect(file.tables[table].length, `${table} in the file`).toBe(n);
  }
  const shown = shownPages(on);
  const { additions, updates } = on.take(file, on.root);
  // The review progress of a page, a number of this computer alone, may move past Sessions that need no review.
  const changed = Object.entries(updates).filter(([table, count]) => count > 0 && table !== "knowledge_pages");
  expect(Object.values(additions).some(Boolean) || changed.length > 0, "its own file changes rows").toBe(false);
  expect(shownPages(on), "its own file changes what a page shows").toEqual(shown);
}

export function checkDatabase(on: StackComputer): void {
  expect(on.all("PRAGMA foreign_key_check")).toEqual([]);
  expect(on.all("PRAGMA integrity_check")).toEqual([{ integrity_check: "ok" }]);
  buildProjections(on.store);
  expectProjectionsMatchFacts(on.db);
}
