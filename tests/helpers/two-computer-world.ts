import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLOutputValue } from "node:sqlite";
import { vi } from "vitest";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importChoosing } from "./import-choices.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

/** T of every story: the minute a report starts to be read. */
const START = Date.UTC(2026, 8, 16, 12);
const PAGE = "architecture";
const OLD_SECRET = ["ghp", "Ab1".repeat(12)].join("_");

/** `[computer, true minute, operation, ...arguments]`. */
export type Step = readonly [string, number, string, ...unknown[]];

interface Seen {
  content: {
    title: string;
    summary: string;
    outcomes: string[];
    verification: string | undefined;
    files: string[];
    voided: boolean;
  };
  /** When what it says was last seen to change on this computer. */
  tick: number;
}

/**
 * The truth, from what each computer shows after every step: it reads no stamp and no time. A report has seen a source
 * when what it says never changed on the computer that read it since the report started to be read.
 */
export class History {
  private readonly computers = new Map<string, Map<string, Seen>>();
  private readonly starts = new Map<string, { computer: string; tick: number; sources: Set<string> }>();
  private tick = 0;

  sources(name: string): Map<string, Seen> {
    let held = this.computers.get(name);
    if (!held) this.computers.set(name, (held = new Map()));
    return held;
  }

  observe(name: string, source: string, content: Seen["content"] | undefined): void {
    const held = this.sources(name).get(source);
    if (!content) this.sources(name).delete(source);
    else if (!held || JSON.stringify(held.content) !== JSON.stringify(content))
      this.sources(name).set(source, { content, tick: ++this.tick });
  }

  startReport(name: string, report: string): void {
    this.starts.set(report, { computer: name, tick: this.tick, sources: new Set() });
  }

  read(report: string, sources: readonly string[]): void {
    for (const source of sources) this.starts.get(report)!.sources.add(source);
  }

  reportSources(report: string): string[] {
    return [...this.starts.get(report)!.sources].sort();
  }

  /** Changed, voided or restored since the reading started, or gone; null where the report was not read here. */
  touched(name: string, report: string, source: string): boolean | null {
    const start = this.starts.get(report)!;
    const now = this.sources(name).get(source);
    if (!now) return true;
    return start.computer === name ? now.tick > start.tick : null;
  }
}

interface Computer {
  name: string;
  offset: number;
  file: string;
  backups: string;
  store: WorkIntelligenceStore;
}

interface SavedReport {
  request: Record<string, SQLOutputValue>;
  summary: Record<string, SQLOutputValue>;
}

function savedReports(db: DatabaseSync): SavedReport[] {
  return db
    .prepare("SELECT * FROM report_summaries")
    .all()
    .map((summary) => ({
      request: db.prepare("SELECT * FROM report_synthesis_requests WHERE id = ?").get(summary.request_id!)!,
      summary,
    }));
}

/** No file brings a report since 1.8, but a database may hold those an import of 1.7 left, with no read of their own. */
function landReports(db: DatabaseSync, reports: readonly SavedReport[]): void {
  const put = (table: string, whole: Record<string, SQLOutputValue>) => {
    // The numbers the database gives by itself.
    const { walk_seq: _walk, change_seq: _change, content_seq: _content, ...row } = whole;
    const columns = Object.keys(row);
    db.prepare(
      `INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    ).run(...Object.values(row));
  };
  for (const { request, summary } of reports) {
    if (db.prepare("SELECT 1 FROM report_summaries WHERE id = ?").get(summary.id!)) continue;
    put("report_synthesis_requests", { ...request, read_revision: null });
    put("report_summaries", summary);
  }
}

/** Computers A, B and C, a database file each, each with its own clock; only the product's export and import pass between them. */
export class World {
  readonly history = new History();
  private readonly directory = makeTemporaryDirectory("wi-two-computers-");
  private readonly root = join(this.directory, "project");
  private readonly computers = new Map<string, Computer>();
  private readonly ids = new Map<string, string>();
  private readonly requests = new Map<string, string>();
  private readonly summaries = new Map<string, string>();
  private readonly cursors = new Map<string, string | undefined>();
  private readonly bundles = new Map<string, string>();
  private readonly reports = new Map<string, SavedReport[]>();
  private readonly snapshots = new Map<string, string>();
  private readonly projectId: string;
  private keys = 0;

  constructor(clocks: Record<string, number> = {}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START - 900 * 60_000);
    mkdirSync(this.root);
    const template = join(this.directory, "template.db");
    new WorkIntelligenceStore(template).close();
    for (const name of ["A", "B", "C"]) {
      const file = join(this.directory, `${name}.db`);
      copyFileSync(template, file);
      const backups = join(this.directory, `${name}-backups`);
      const store = new WorkIntelligenceStore(file, { backup: { directory: backups } });
      this.computers.set(name, { name, offset: clocks[name] ?? 0, file, backups, store });
    }
    const a = this.computer("A").store;
    this.projectId = a.addProject("Fictional", this.root).id;
    a.updateProject(this.projectId, { status: "tracked" });
  }

  close(): void {
    for (const { store } of this.computers.values()) store.close();
    rmSync(this.directory, { recursive: true, force: true });
    vi.useRealTimers();
  }

  computer(name: string): Computer {
    return this.computers.get(name)!;
  }

  db(name: string): DatabaseSync {
    return this.computer(name).store.databaseHandle;
  }

  id(source: string): string {
    return this.ids.get(source)!;
  }

  summaryId(report: string): string {
    return this.summaries.get(report)!;
  }

  run(steps: readonly Step[]): this {
    for (const [on, at, operation, ...rest] of steps) {
      const computer = this.computer(on);
      vi.setSystemTime(START + Math.round((at + computer.offset) * 60_000));
      this.apply(computer, operation, rest);
      this.observe(computer);
    }
    return this;
  }

  holds(name: string, report: string): boolean {
    const id = this.summaries.get(report);
    return (
      id !== undefined && this.db(name).prepare("SELECT 1 FROM report_summaries WHERE id = ?").get(id) !== undefined
    );
  }

  /** Each source of the report the presentation does not confirm as unchanged, by name. */
  flagged(name: string, report: string): Record<string, string> {
    const names = new Map([...this.ids].map(([source, id]) => [id, source]));
    const { sources } = this.computer(name).store.getReportPresentation(this.summaryId(report));
    return Object.fromEntries(sources.map(({ sessionId, reason }) => [names.get(sessionId)!, reason]));
  }

  /** The sources a read of the page now says changed since it was saved, by name. */
  changedOnPage(name: string): string[] {
    const { store } = this.computer(name);
    const names = new Map([...this.ids].map(([source, id]) => [id, source]));
    const read = expectOutcome(
      store.getKnowledgePageContext({ projectRoot: this.root, slug: PAGE }),
      "knowledge_page_context",
    );
    const sections = "reviewSections" in read.page ? (read.page.reviewSections ?? []) : [];
    const sources = sections.flatMap((section) => section.sources);
    return sources
      .filter((source) => source.reasons.includes("source_updated_after_save"))
      .map((source) => names.get(source.sourceSessionId)!)
      .sort();
  }

  private observe({ name, store }: Computer): void {
    for (const [source, id] of this.ids) {
      const row = store.getSessionById(id);
      this.history.observe(
        name,
        source,
        row && {
          title: row.title,
          summary: row.summary,
          outcomes: row.workSummary!.outcomes,
          verification: row.verification?.status,
          files: row.changedFiles,
          voided: row.voided !== undefined,
        },
      );
    }
  }

  private key(): string {
    return `key-${++this.keys}`;
  }

  private apply(computer: Computer, operation: string, rest: unknown[]): void {
    const { name, store } = computer;
    const [first, second, third] = rest as [string, never, never];
    switch (operation) {
      case "create":
        return this.create(computer, first, rest[1] as string[] | undefined);
      case "edit":
        return this.edit(computer, first, second, third);
      case "link": {
        const input = {
          sessionId: this.id(first),
          relatedSessionId: this.id(second),
          relation: "related" as const,
          linked: true,
        };
        expectOutcome(store.linkSessions(input, "agent"), "session_link_updated");
        return;
      }
      case "evidence":
        store.attachEvidence({ sessionId: this.id(first), kind: "command", reference: this.key() });
        return;
      case "void":
      case "restore": {
        const voided = operation === "void";
        const input = { sessionId: this.id(first), voided, ...(voided ? { reason: "Synthetic." } : {}) };
        expectOutcome(store.setSessionVoid(input), "session_void_updated");
        return;
      }
      case "delete":
        expectOutcome(store.deleteSession(this.id(first)), "session_deleted");
        return;
      case "oldSecret":
        store.databaseHandle
          .prepare("UPDATE sessions SET summary = ? WHERE id = ?")
          .run(`Used ${OLD_SECRET} once.`, this.id(first));
        return;
      case "mask": {
        store.close();
        redactDatabase({ databasePath: computer.file, apply: true, backup: { directory: computer.backups } });
        computer.store = new WorkIntelligenceStore(computer.file, { backup: { directory: computer.backups } });
        if (computer.store.getSessionById(this.id(first))!.summary.includes(OLD_SECRET))
          throw new Error("The stored secret was not masked");
        return;
      }
      case "export":
        this.bundles.set(first, JSON.stringify(store.exportProjectData({ projectIds: [this.projectId] })));
        this.reports.set(first, savedReports(store.databaseHandle));
        return;
      case "import": {
        const bundle = JSON.parse(this.bundles.get(first)!);
        expectOutcome(importChoosing(store, { bundle, remap: [], strategy: "newer-wins" }), "project_data_imported");
        if (store.getProjectById(this.projectId)?.status !== "tracked")
          store.updateProject(this.projectId, { status: "tracked" });
        landReports(store.databaseHandle, this.reports.get(first)!);
        return;
      }
      case "backup": {
        const made = store.createBackup();
        if (made.outcome !== "database_backups") throw new Error("No backup");
        this.snapshots.set(first, join(computer.backups, made.created.fileName));
        return;
      }
      case "restoreBackup":
        store.close();
        restoreDatabase({
          source: this.snapshots.get(first)!,
          databasePath: computer.file,
          upgradeAllowedAt: databaseName(computer.file),
          initializeStaging: (database) => initializeWorkIntelligenceDatabase(database, ":memory:"),
          backup: { directory: computer.backups },
        });
        computer.store = new WorkIntelligenceStore(computer.file, { backup: { directory: computer.backups } });
        return;
      case "writePage":
        return this.writePage(computer, rest[0] as string[]);
      case "start":
        return this.start(computer, first, (second as number | undefined) ?? 100);
      case "ask":
        return this.ask(computer, first);
      case "resume":
        return this.resume(computer, first, 100);
      case "page": {
        const page = store.getReportSynthesisContext({
          requestId: this.requests.get(first)!,
          cursor: this.cursors.get(first),
          limit: 100,
        });
        return this.read(first, expectOutcome(page, "report_context"));
      }
      case "save":
        return this.save(computer, first);
      // A request from before the upgrade holds no read revision.
      case "forget":
        store.databaseHandle
          .prepare("UPDATE report_synthesis_requests SET read_revision = NULL WHERE id = ?")
          .run(this.requests.get(first)!);
        return;
      default:
        throw new Error(`No operation ${operation} on ${name}`);
    }
  }

  private create({ store }: Computer, source: string, files = [`src/${source}.ts`]): void {
    const result = store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: this.key(),
      title: `Work ${source}`,
      summary: `Summary ${source}.`,
      workSummary: { outcomes: [`Outcome ${source}.`], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: files,
      verification: { status: "passed" },
    });
    this.ids.set(source, expectOutcome(result, "finalized").session.id);
  }

  private edit({ store }: Computer, source: string, field: string, value: never): void {
    const sessionId = this.id(source);
    const key = { sessionId, idempotencyKey: this.key() };
    if (field === "title") expectOutcome(store.updateSessionTitle({ sessionId, title: value }), "title_updated");
    else if (field === "summary")
      expectOutcome(store.updateSessionSummary({ ...key, summary: value, mode: "replace" }), "summary_updated");
    else if (field === "outcomes")
      expectOutcome(
        store.updateSessionWorkSummary(
          {
            ...key,
            mode: "replace",
            workSummary: { outcomes: value, scope: [], decisions: [], verification: [], nextSteps: [] },
          },
          "web",
        ),
        "work_summary_updated",
      );
    else if (field === "verification")
      expectOutcome(store.updateSessionVerification(sessionId, { status: value }, "agent"), "updated");
    else if (field === "files")
      expectOutcome(
        store.updateSessionMetadata({ sessionId, changedFiles: value, changedFilesMode: "replace" }),
        "updated",
      );
    else throw new Error(`No field ${field}`);
  }

  /** An Agent reads the page and saves it citing these sources. */
  private writePage({ store }: Computer, sources: string[]): void {
    const target = { projectRoot: this.root, slug: PAGE };
    store.requestKnowledgePageUpdate(target);
    vi.advanceTimersByTime(1);
    const { reviewToken } = expectOutcome(store.getKnowledgePageContext(target), "knowledge_page_context");
    vi.advanceTimersByTime(1);
    const saved = store.saveKnowledgePage({
      ...target,
      idempotencyKey: this.key(),
      reviewToken,
      sections: [{ heading: "Hive", content: "Fictional rule.", sourceSessionIds: sources.map((s) => this.id(s)) }],
    });
    expectOutcome(saved, "knowledge_page_saved");
  }

  private start(computer: Computer, report: string, limit: number): void {
    this.ask(computer, report);
    this.resume(computer, report, limit);
  }

  private ask({ store }: Computer, report: string): void {
    const asked = store.createReportSynthesisRequest({
      period: "month",
      date: new Date(START).toISOString().slice(0, 10),
      projectId: this.projectId,
    });
    const requestId = expectOutcome(asked, "report_synthesis_request").request.id;
    this.requests.set(report, requestId);
  }

  private resume({ name, store }: Computer, report: string, limit: number): void {
    const requestId = this.requests.get(report)!;
    this.history.startReport(name, report);
    this.read(report, expectOutcome(store.getReportSynthesisContext({ requestId, limit }), "report_context"));
  }

  private read(report: string, context: { sessions: ReadonlyArray<{ id: string }>; completeness: object }): void {
    const names = new Map([...this.ids].map(([source, id]) => [id, source]));
    this.cursors.set(report, (context.completeness as { nextCursor?: string }).nextCursor);
    this.history.read(
      report,
      context.sessions.map(({ id }) => names.get(id)!),
    );
  }

  private save({ store }: Computer, report: string): void {
    const sourceSessionIds = this.history.reportSources(report).map((source) => this.id(source));
    const saved = store.saveReportSummary({
      requestId: this.requests.get(report)!,
      title: `Report ${report}`,
      executiveSummary: "Synthetic.",
      themes: [],
      highlights: [{ title: "Synthetic", detail: "Synthetic.", sourceSessionIds: sourceSessionIds.slice(0, 1) }],
      verification: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds,
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    });
    this.summaries.set(report, expectOutcome(saved, "report_summary_saved").summary.id);
  }
}

function expectOutcome<R extends { outcome: string }, O extends R["outcome"]>(
  result: R,
  outcome: O,
): Extract<R, { outcome: O }> {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result).slice(0, 300)}`);
  return result as Extract<R, { outcome: O }>;
}
