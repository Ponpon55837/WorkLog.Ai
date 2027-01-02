// Random histories of Sessions, links and Knowledge pages written by SQL, for the page state projection (#659). Few
// instants, files and ids, so that ties, returns and arrivals are common. The writes go through every trigger.
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { pageCounts } from "../../packages/storage/src/knowledge-page-counts.js";
import { KnowledgePageList } from "../../packages/storage/src/knowledge-page-list.js";
import { somePageWaits } from "../../packages/storage/src/knowledge-page-reminder.js";
import {
  applyDeletions,
  isProjectionCurrent,
  resetProjection,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import { somePageWaitsNow } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { projectionReadState } from "../../packages/storage/src/projector/read-gate.js";
import { runImmediateTransaction, runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import type { PageRow } from "../../packages/storage/src/knowledge-page-row.js";
import { pagesHeld, pagesTruth } from "./knowledge-page-truth.js";
import { all, run } from "./projector-toy.js";
import { settle, slice } from "./session-paths-world.js";
import { answerPage, askPage } from "./page-request-rows.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";

const FILES = ["a", "b", "c", "d"];
const STATUSES = [
  null,
  '{"status":"passed"}',
  '{"status":"passed"}',
  '{"status":"in_progress"}',
  '{"status":null}',
  "[",
];
const FILE_LISTS = ["[", "null", '{"a":1}', '["a",7]'];
const instant = (n: number): string => `2026-01-01T00:00:0${n}.000Z`;

function random(seed: number): (n: number) => number {
  let state = (Math.imul(seed + 1, 2_654_435_761) >>> 0) % 2_147_483_647 || 1;
  return (n) => (state = Number((BigInt(state) * 48_271n) % 2_147_483_647n)) % n;
}

export class PageHistory {
  readonly counts: Record<string, number> = {};
  private readonly next: (n: number) => number;
  private serial = 0;

  constructor(
    private readonly db: DatabaseSync,
    private readonly projection: ProjectionDefinition,
    seed: number,
  ) {
    this.next = random(seed);
    // Ids are given out again, so an earlier history's deletions are none of this one.
    run(this.db, "DELETE FROM session_deletion_audit");
    this.deleting("DELETE FROM projects");
    for (let i = 0; i < 2; i += 1) this.addProject();
    for (let i = this.next(6); i > 0; i -= 1) this.addSession();
    for (let i = 1 + this.next(3); i > 0; i -= 1) this.addPage();
  }

  step(): void {
    const steps = this.steps();
    let ticket = this.next(steps.reduce((sum, [weight]) => sum + weight, 0));
    const [, kind, act] = steps.find(([weight]) => (ticket -= weight) < 0)!;
    if (act() !== false) this.counts[kind] = (this.counts[kind] ?? 0) + 1;
    this.checkReaders();
    // Which slices ran must not matter, nor what was written between them.
    for (let slices = this.next(4); slices > 0; slices -= 1) {
      slice(this.db, this.projection, this.pick(["changes", "changes", "walk"]), 1 + this.next(5));
    }
    if (this.next(4) === 0 && isProjectionCurrent(this.db, this.projection)) this.check();
  }

  finish(): void {
    settle(this.db, this.projection, 1 + this.next(7));
    this.check();
    runImmediateTransaction(this.db, () => resetProjection(this.db, this.projection));
    settle(this.db, this.projection, 5);
    this.check();
  }

  /** Whether a tracked project is reminded, as the facts give it: with a state that is current, for any reason. */
  private checkReminder({ waiting }: ReturnType<typeof pagesTruth>): void {
    const list = new KnowledgePageList(this.db, true);
    for (const { id } of all<{ id: string }>(this.db, "SELECT id FROM projects WHERE status = 'tracked'")) {
      const waits = waiting.some((page) => page.project_id === id);
      assert.equal(somePageWaits(list, id), waits, "the reminder");
      this.tally(waits ? "reminded" : "not reminded");
    }
  }

  /** What a finalize asks right after its commit: the facts' own answer, or none where the pages' rows may be old. */
  private checkReminderNow(waiting: ReturnType<typeof pagesTruth>["waiting"]): void {
    const current = isProjectionCurrent(this.db, this.projection);
    for (const { id, status } of all<{ id: string; status: string }>(this.db, "SELECT id, status FROM projects")) {
      const told = runReadTransaction(this.db, () => somePageWaitsNow(this.db, id));
      if (current) assert.notEqual(told, undefined, "the reminder of a current state");
      if (told === undefined) {
        this.tally("reminder not told");
        continue;
      }
      const waits = status === "tracked" && waiting.some((page) => page.project_id === id);
      assert.equal(told, waits, `the reminder, state ${current ? "current" : "behind"}`);
      this.tally(`reminder told ${current ? "current" : "behind"}: ${waits}`);
    }
  }

  /**
   * The numbers a reader is given are those of the facts whatever the standing of the kept state: as this history left it,
   * with a page passed over, and with a build under way.
   */
  private checkReaders(): void {
    const { pages, waiting } = pagesTruth(this.db);
    const truth = new Map(pages.map(({ id, late, apart, after, stale }) => [id, { late, apart, after, stale }]));
    const compare = () => {
      const [counts, standing] = runReadTransaction(this.db, () => {
        const rows = all(this.db, "SELECT * FROM knowledge_pages") as unknown as PageRow[];
        const projects = [...new Set(rows.map((row) => row.project_id))];
        return [
          pageCounts(this.db, rows),
          projectionReadState(this.db, [{ projection: this.projection }], projects).completeness,
        ] as const;
      });
      assert.deepStrictEqual(new Map([...counts].sort()), new Map([...truth].sort()), JSON.stringify(standing));
      if (pages.length > 0) this.tally(`read ${standing.state === "pending" ? standing.reason : "usable"}`);
    };
    compare();
    this.checkReminderNow(waiting);
    const { name } = this.projection;
    const during = (write: string, undo: string) => {
      run(this.db, write, name);
      compare();
      run(this.db, undo, name);
    };
    const built = isProjectionCurrent(this.db, this.projection);
    if (!built) return;
    during(
      "INSERT INTO projection_skips VALUES (?, 'knowledge_page', 'none', 'derive_failed', NULL)",
      "DELETE FROM projection_skips WHERE name = ? AND entity_id = 'none'",
    );
    during(
      "INSERT INTO projection_walks (name, entity_type, entity_id, position) VALUES (?, '', '', NULL)",
      "DELETE FROM projection_walks WHERE name = ? AND entity_type = ''",
    );
  }

  private check(): void {
    this.tally("checks");
    const truth = pagesTruth(this.db);
    assert.deepStrictEqual(pagesHeld(this.db), truth);
    this.checkReminder(truth);
    for (const { reason } of truth.waiting) this.tally(`reason ${reason}`);
    for (const page of truth.pages) {
      if (page.late > 0) this.tally("late");
      if (page.placed && page.after + page.late === 3) this.tally("exactly three");
      if (page.placed && page.after + page.late === 2) this.tally("exactly two");
    }
  }

  private tally(kind: string): void {
    this.counts[kind] = (this.counts[kind] ?? 0) + 1;
  }

  private pick<T>(list: readonly T[]): T {
    return list[this.next(list.length)]!;
  }

  private some(table: string, column = "id", where = "1"): string | undefined {
    const rows = all<{ value: string }>(this.db, `SELECT ${column} AS value FROM ${table} WHERE ${where} ORDER BY 1`);
    return rows.length ? this.pick(rows).value : undefined;
  }

  private on(table: string, act: (id: string) => void, where?: string): false | void {
    const id = this.some(table, "id", where);
    return id === undefined ? false : act(id);
  }

  private set(table: string, id: string, values: Record<string, string | number | null>): void {
    const names = Object.keys(values);
    run(
      this.db,
      `UPDATE ${table} SET ${names.map((name) => `${name} = ?`).join(", ")} WHERE id = ?`,
      ...Object.values(values),
      id,
    );
  }

  private insert(table: string, values: Record<string, string | number | null>): void {
    const names = Object.keys(values);
    run(
      this.db,
      `INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`,
      ...Object.values(values),
    );
  }

  private revision(): number {
    return all<{ n: number }>(this.db, "SELECT data_revision AS n FROM change_revisions")[0]!.n;
  }

  private deleting(sql: string, ...values: string[]): void {
    runImmediateTransaction(this.db, () => {
      run(this.db, sql, ...values);
      applyDeletions(this.db, [this.projection]);
    });
    // The rows of a deleted owner leave in its transaction, whatever was queued before it.
    assert.deepStrictEqual(
      all(
        this.db,
        `SELECT page_id FROM knowledge_page_state WHERE page_id NOT IN (SELECT id FROM knowledge_pages)
         UNION ALL SELECT page_id FROM knowledge_page_sources WHERE page_id NOT IN (SELECT id FROM knowledge_pages)
         UNION ALL SELECT session_id FROM knowledge_page_sources
           WHERE session_id IN (SELECT session_id FROM session_deletion_audit)
         UNION ALL SELECT project_id FROM knowledge_page_projects WHERE project_id NOT IN (SELECT id FROM projects)
         UNION ALL SELECT project FROM knowledge_page_counts WHERE project NOT IN (SELECT walk_seq FROM projects)`,
      ),
      [],
      "rows of a deleted owner",
    );
  }

  private addProject(): void {
    const id = `p${(this.serial += 1)}`;
    const at = instant(0);
    this.insert("projects", {
      id,
      name: id,
      root_path: canonicalizeProjectRoot(`/${id}`),
      status: "tracked",
      created_at: at,
      updated_at: at,
    });
  }

  private files(): Record<string, string | number> {
    return {
      changed_files_json:
        this.next(12) === 0
          ? this.pick(FILE_LISTS)
          : JSON.stringify(Array.from({ length: this.next(3) }, () => this.pick(FILES))),
      changed_files_confirmed: this.next(2),
    };
  }

  private addSession(): false | void {
    const project_id = this.some("projects");
    if (!project_id) return false;
    // Ids in no order of time, so that a tie on an instant is decided by the id.
    const id = `s${this.next(90) + 10}${(this.serial += 1)}`;
    this.insert("sessions", {
      id,
      project_id,
      idempotency_key: id,
      title: "t",
      summary: "s",
      status: "finalized",
      completed_at: instant(this.next(6)),
      created_at: instant(0),
      verification_json: this.pick(STATUSES),
      receipt_revision: Math.max(0, this.revision() - this.next(4)),
      ...this.files(),
    });
  }

  /** For good, as the product does and which leaves a record of it, or only gone from this computer. */
  private deleteSession(id: string): void {
    if (this.next(2) === 0) return this.deleting("DELETE FROM sessions WHERE id = ?", id);
    runImmediateTransaction(this.db, () => {
      run(
        this.db,
        `INSERT INTO session_deletion_audit (id, deleted_at, session_id, project_id, deleted_counts_json)
         SELECT 'd' || id, completed_at, id, project_id, '{}' FROM sessions WHERE id = ?`,
        id,
      );
      this.deleting("DELETE FROM sessions WHERE id = ?", id);
    });
    this.tally("deleted for good");
  }

  private idsOf(project: string, spare = true): string[] {
    const ids = all<{ id: string }>(this.db, "SELECT id FROM sessions WHERE project_id = ? ORDER BY id", project).map(
      ({ id }) => id,
    );
    // Now and then a source that is not there.
    return spare && this.next(8) === 0 ? [...ids, "gone"] : ids;
  }

  private few(ids: readonly string[], most: number): string[] {
    return ids.length ? [...new Set(Array.from({ length: this.next(most + 1) }, () => this.pick(ids)))] : [];
  }

  /** What a save writes, or an import: any section, position, reviewed revision, basis and marks. */
  private content(project: string): Record<string, string | number | null> {
    const ids = this.idsOf(project);
    const now = this.revision();
    const near = () => Math.max(0, now - this.next(8));
    const sections = Array.from({ length: this.next(3) }, () => ({
      heading: "h",
      content: "b",
      sourceSessionIds: this.few(ids, 2),
      ...(this.next(3) ? { sourcedThrough: this.next(6) ? instant(5) : null } : {}),
    }));
    const covered = this.next(6);
    const position = covered === 0 ? null : covered === 1 ? "" : instant(this.next(6));
    return {
      sections_json: JSON.stringify(sections),
      sourced_through: this.next(5) ? instant(4) : null,
      covered_through_completed_at: position,
      covered_through_session_id: position === null || this.next(3) === 0 ? null : (this.few(ids, 2)[0] ?? "s5"),
      reviewed_through_revision: near(),
      review_basis_json:
        this.next(3) === 0
          ? null
          : JSON.stringify({
              lack: this.next(3) === 0,
              cited: this.few(ids, 2),
              files: this.few(FILES, 2),
              linked: this.few(ids, 2),
              ...(this.next(4) ? { h: near() } : {}),
            }),
      source_marks_json:
        this.next(10) === 0
          ? null
          : JSON.stringify(
              sections.map((section) => ({
                k: this.next(3) ? now : near(),
                stale: this.next(6) ? [] : section.sourceSessionIds.slice(0, 1),
              })),
            ),
    };
  }

  private addPage(): false | void {
    const project_id = this.some("projects");
    if (!project_id) return false;
    const id = `k${this.next(90) + 10}${(this.serial += 1)}`;
    const at = instant(this.next(6));
    this.insert("knowledge_pages", {
      id,
      project_id,
      slug: id,
      title: "t",
      question: "q",
      created_at: at,
      updated_at: at,
      ...this.content(project_id),
    });
    if (this.next(5)) this.savePage(id);
  }

  /** The page and its new version, in either order: a save writes the version first, an import the page. */
  private savePage(id: string): void {
    const page = all<{ project_id: string; version: number }>(
      this.db,
      `SELECT k.project_id, COALESCE(MAX(v.version), 0) AS version
       FROM knowledge_pages k LEFT JOIN knowledge_page_versions v ON v.page_id = k.id WHERE k.id = ?`,
      id,
    )[0]!;
    const version = page.version + 1;
    const at = instant(this.next(6));
    const steps = [
      () =>
        this.insert("knowledge_page_versions", {
          id: `v${(this.serial += 1)}`,
          page_id: id,
          project_id: page.project_id,
          version,
          title: "t",
          question: "q",
          sections_json: "[]",
          author: "agent",
          created_at: at,
        }),
      () => this.set("knowledge_pages", id, { ...this.content(page.project_id), version, updated_at: at }),
    ];
    for (const write of this.next(2) ? steps : steps.reverse()) write();
  }

  /** Several rows in one transaction, as a merge writes them: Sessions, a page's text and the numbers of its versions. */
  private importFile(): void {
    runImmediateTransaction(this.db, () => {
      for (let i = this.next(4); i > 0; i -= 1) this.addSession();
      this.link();
      this.on("knowledge_pages", (id) => this.savePage(id));
      this.on("knowledge_pages", (id) => {
        // The local versions move up to make room, and the page keeps its number: another version is the current one.
        run(this.db, "UPDATE knowledge_page_versions SET version = version + 100 WHERE page_id = ?", id);
        run(this.db, "UPDATE knowledge_page_versions SET version = version - 99 WHERE page_id = ?", id);
      });
      this.addPage();
    });
  }

  private link(): false | void {
    const project = this.some("projects");
    const [a, b] = project ? this.few(this.idsOf(project, false), 4) : [];
    if (!a || !b) return false;
    // The database keeps one link per pair of Sessions.
    const known = all<{ id: string }>(
      this.db,
      "SELECT id FROM session_links WHERE ? IN (session_id, related_session_id) AND ? IN (session_id, related_session_id)",
      a,
      b,
    )[0];
    if (known) return this.set("session_links", known.id, { removed_at: this.next(2) ? instant(1) : null });
    const id = `l${(this.serial += 1)}`;
    this.insert("session_links", {
      id,
      session_id: a,
      related_session_id: b,
      relation: "related",
      source: "web",
      created_at: instant(0),
    });
  }

  private steps(): Array<readonly [number, string, () => unknown]> {
    const session = (act: (id: string) => Record<string, string | number | null>, where?: string) =>
      this.on("sessions", (id) => this.set("sessions", id, act(id)), where);
    const page = (act: () => Record<string, string | number | null>, where?: string) =>
      this.on("knowledge_pages", (id) => this.set("knowledge_pages", id, act()), where);
    return [
      [16, "write session", () => this.addSession()],
      [6, "void", () => session(() => ({ voided_at: instant(5) }), "voided_at IS NULL")],
      [4, "restore", () => session(() => ({ voided_at: null }), "voided_at IS NOT NULL")],
      [4, "retime", () => session(() => ({ completed_at: instant(this.next(6)) }))],
      [4, "status", () => session(() => ({ verification_json: this.pick(STATUSES) }))],
      [4, "files", () => session(() => this.files())],
      [2, "title", () => session(() => ({ title: `t${(this.serial += 1)}` }))],
      [2, "receipt", () => session(() => ({ receipt_revision: this.revision() }))],
      [2, "delete session", () => this.on("sessions", (id) => this.deleteSession(id))],
      [5, "link", () => this.link()],
      [
        1,
        "delete link",
        () => this.on("session_links", (id) => run(this.db, "DELETE FROM session_links WHERE id = ?", id)),
      ],
      [4, "write page", () => this.addPage()],
      [7, "save page", () => this.on("knowledge_pages", (id) => this.savePage(id))],
      [
        3,
        "mark checked",
        () =>
          page(() => ({
            covered_through_completed_at: instant(this.next(6)),
            covered_through_session_id: this.some("sessions") ?? null,
            reviewed_through_revision: this.revision(),
            updated_at: instant(this.next(6)),
          })),
      ],
      [2, "retitle page", () => page(() => ({ title: `t${(this.serial += 1)}`, updated_at: instant(this.next(6)) }))],
      [3, "import", () => this.importFile()],
      [
        4,
        "request",
        () =>
          this.on("knowledge_pages", (id) => {
            askPage(this.db, id, instant(this.next(6)));
            this.set("knowledge_pages", id, { updated_at: instant(this.next(6)) });
          }),
      ],
      [
        4,
        "request done",
        () =>
          this.on(
            "knowledge_pages",
            (id) => answerPage(this.db, id),
            "id IN (SELECT page_id FROM knowledge_page_update_requests WHERE answered_by IS NULL)",
          ),
      ],
      [
        2,
        "delete page",
        () => this.on("knowledge_pages", (id) => this.deleting("DELETE FROM knowledge_pages WHERE id = ?", id)),
      ],
      [
        2,
        "pause",
        () => this.on("projects", (id) => this.set("projects", id, { status: this.pick(["paused", "tracked"]) })),
      ],
      [1, "add project", () => this.addProject()],
      [1, "delete project", () => this.on("projects", (id) => this.deleting("DELETE FROM projects WHERE id = ?", id))],
      [1, "reset", () => runImmediateTransaction(this.db, () => resetProjection(this.db, this.projection))],
    ];
  }
}
