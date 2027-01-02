// Computers that ask for an update of one Knowledge page, answer it in every way there is, and carry files to one another.
// The clock is frozen, so a test says which writes share a millisecond. Synthetic data only.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, vi } from "vitest";
import type {
  KnowledgePageRecord,
  ProjectDataExport,
  ProjectDataImportInput,
  ProjectDataImportResult,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importThrough, type ImportPath } from "./import-paths.js";
import { undoMigrationsAfter } from "./schema-migration-fixture.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

export const SLUG = "architecture";
/** The schema whose pages held the time of one request in a cell: the one before the requests were rows. */
export const CELL_SCHEMA = 92;

const computers: Array<{ readonly store: WorkIntelligenceStore }> = [];
const directories: string[] = [];
let serial = 0;

afterEach(() => {
  vi.useRealTimers();
  for (const computer of computers.splice(0)) computer.store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Closes the database `computer` has open when the test ends, before its folder goes: Windows removes no open file. */
export const closeAfterTest = (computer: { readonly store: WorkIntelligenceStore }): void =>
  void computers.push(computer);

export function newDirectory(): string {
  const directory = makeTemporaryDirectory("wi-page-requests-");
  directories.push(directory);
  return directory;
}

/** Freezes the clock; `tick` moves it, back too, and what is written without one shares a millisecond. */
export function holdClock(): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
}

export const tick = (milliseconds = 1000): void => void vi.setSystemTime(Date.now() + milliseconds);

export interface RequestRow {
  id: string;
  page_id: string;
  project_id: string;
  requested_at: string;
  answered_by: string | null;
}

/** A second connection's file, closed and complete. */
function snapshot(db: DatabaseSync): string {
  const path = join(newDirectory(), "w.sqlite");
  db.exec(`VACUUM INTO '${path}'`);
  return path;
}

export class PageComputer {
  public readonly store: WorkIntelligenceStore;

  public constructor(
    public readonly path: string,
    public readonly root: string,
    public readonly projectId: string,
    public readonly source: string,
  ) {
    this.store = new WorkIntelligenceStore(path);
    closeAfterTest(this);
  }

  /** A computer with a tracked project, one finished Session and no page. */
  public static withProject(): PageComputer {
    const directory = newDirectory();
    const [path, root] = [join(directory, "w.sqlite"), join(directory, "orchard")];
    mkdirSync(root);
    const store = new WorkIntelligenceStore(path);
    const { id } = store.addProject("Orchard", root);
    store.updateProject(id, { status: "tracked" });
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `source-${(serial += 1)}`,
      title: "Prune the pear tree",
      summary: "Fictional summary.",
      changedFiles: [],
      verification: { status: "not_run" },
    });
    store.close();
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return new PageComputer(path, root, id, saved.session.id);
  }

  /** Another computer that holds what this one holds now. */
  public twin(): PageComputer {
    return new PageComputer(snapshot(this.store.databaseHandle), this.root, this.projectId, this.source);
  }

  /** What this computer's file was before update requests were rows, changed by `edit`: the path of a closed file. */
  public olderFile(schema = CELL_SCHEMA, edit: (db: DatabaseSync) => void = () => {}): string {
    const path = snapshot(this.store.databaseHandle);
    const db = new DatabaseSync(path);
    undoMigrationsAfter(db, schema);
    edit(db);
    db.close();
    return path;
  }

  /** Opens a copy of `path`, which upgrades it. */
  public upgraded(path: string): PageComputer {
    const copy = join(newDirectory(), "w.sqlite");
    copyFileSync(path, copy);
    return new PageComputer(copy, this.root, this.projectId, this.source);
  }

  /** Asks for an update and returns the id of the request it made. */
  public request(): string {
    const before = new Set(this.rows().map(({ id }) => id));
    const asked = this.store.requestKnowledgePageUpdate({ projectRoot: this.root, slug: SLUG });
    if (asked.outcome !== "knowledge_page_update_requested") throw new Error(asked.outcome);
    const made = this.rows().filter(({ id }) => !before.has(id));
    if (made.length !== 1) throw new Error(`One request made ${made.length} rows.`);
    return made[0]!.id;
  }

  public read(extra: { headings?: string[]; reviewOnly?: boolean; query?: string } = {}) {
    const read = this.store.getKnowledgePageContext({ projectRoot: this.root, slug: SLUG, ...extra });
    if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
    return read;
  }

  public sections(heading = "Rules") {
    return [{ heading, content: `Rule ${(serial += 1)}.`, sourceSessionIds: [this.source] }];
  }

  public save(reviewToken?: string, idempotencyKey = `save-${(serial += 1)}`, sections = this.sections()) {
    const page = { projectRoot: this.root, slug: SLUG, idempotencyKey, sections };
    return this.store.saveKnowledgePage({ ...page, ...(reviewToken ? { reviewToken } : {}) });
  }

  public updateSection(reviewToken: string) {
    return this.store.saveKnowledgePage({
      projectRoot: this.root,
      slug: SLUG,
      idempotencyKey: `section-${(serial += 1)}`,
      reviewToken,
      upsertSections: this.sections("More"),
    });
  }

  public check(reviewToken: string) {
    return this.store.markKnowledgePageChecked({ projectRoot: this.root, slug: SLUG, reviewToken });
  }

  /** The page as the Web shows it. */
  public page(): KnowledgePageRecord {
    const list = this.store.listKnowledgePages({ projectRoot: this.root });
    if (list.outcome !== "knowledge_pages") throw new Error(list.outcome);
    return list.items.find(({ slug }) => slug === SLUG)!;
  }

  public webSave({ id, version, updateRequests = [] }: KnowledgePageRecord, sections = this.sections()) {
    return this.store.updateKnowledgePage({
      pageId: id,
      baseVersion: version,
      sections,
      seenRequestIds: updateRequests.map((request) => request.id),
    });
  }

  public webAnswer({ id, updateRequests = [] }: KnowledgePageRecord, answer: "checked" | "cancelled") {
    const requestIds = updateRequests.map((request) => request.id);
    return this.store.answerKnowledgePageRequests({ pageId: id, answer, requestIds });
  }

  /** A saved page on which nothing waits. */
  public writePage(): this {
    this.request();
    this.save(this.read().reviewToken);
    tick();
    return this;
  }

  public rows(): RequestRow[] {
    return (
      this.store.databaseHandle
        .prepare(
          "SELECT id, page_id, project_id, requested_at, answered_by FROM knowledge_page_update_requests ORDER BY id",
        )
        .all() as unknown as RequestRow[]
    ).map((row) => ({ ...row }));
  }

  public pending(): string[] {
    return this.rows().flatMap(({ id, answered_by: answer }) => (answer === null ? [id] : []));
  }

  public file(): ProjectDataExport {
    return JSON.parse(
      JSON.stringify(this.store.exportProjectData({ projectIds: [this.projectId] })),
    ) as ProjectDataExport;
  }

  public take(
    file: ProjectDataExport,
    strategy: ProjectDataImportInput["strategy"] = "newer-wins",
    path: ImportPath = "bundle",
  ): ProjectDataImportResult {
    return importThrough(path, this.store, file, { strategy });
  }
}

/** Files back and forth until neither import writes anything; the rounds that took. */
export function exchange(
  a: PageComputer,
  b: PageComputer,
  strategy: ProjectDataImportInput["strategy"] = "newer-wins",
  path: ImportPath = "bundle",
): number {
  for (let round = 1; round <= 6; round += 1) {
    const [toB, toA] = [b.take(a.file(), strategy, path), a.take(b.file(), strategy, path)];
    if (!toB.changed && !toA.changed) return round;
  }
  throw new Error("The two computers do not settle.");
}
