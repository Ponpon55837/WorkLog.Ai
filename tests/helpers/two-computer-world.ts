import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { vi } from "vitest";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { databaseName } from "../../packages/shared/src/database-path.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/** T of every story: the minute a report starts to be read. */
const START = Date.UTC(2026, 8, 16, 12);
const OLD_SECRET = ["ghp", "Ab1".repeat(12)].join("_");

export interface Content {
  title: string;
  summary: string;
  outcomes: string[];
  verification: string;
  files: string[];
  voided: boolean;
}

interface Copy {
  content: Content;
  created: number;
  written: number;
  voidedAt?: number;
  /** When what it says last changed on this computer. */
  tick: number;
}

/** `[computer, true minute, operation, ...arguments]`. */
export type Step = readonly [string, number, string, ...unknown[]];

const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const rankOf = ({ created, written, voidedAt }: Copy) => Math.max(created, written, voidedAt ?? -Infinity);

/**
 * The truth, from the operations alone: it reads no database and knows no stamp. A report has seen a source when what it
 * says now was not written after the report started to be read, on the computer that read it.
 */
export class History {
  private readonly computers = new Map<string, { copies: Map<string, Copy>; deleted: Set<string> }>();
  private readonly files = new Map<string, Map<string, Copy>>();
  private readonly backups = new Map<string, { copies: Map<string, Copy>; deleted: Set<string> }>();
  private readonly starts = new Map<string, { computer: string; tick: number; sources: Set<string> }>();
  private tick = 0;

  private computer(name: string) {
    let held = this.computers.get(name);
    if (!held) this.computers.set(name, (held = { copies: new Map(), deleted: new Set() }));
    return held;
  }

  sources(name: string): Map<string, Copy> {
    return this.computer(name).copies;
  }

  create(name: string, source: string, content: Content, clock: number): void {
    this.sources(name).set(source, {
      content: structuredClone(content),
      created: clock,
      written: clock,
      tick: ++this.tick,
    });
  }

  write(name: string, source: string, change: Partial<Content>, clock?: number): void {
    const held = this.sources(name).get(source)!;
    const next = { ...held.content, ...structuredClone(change) };
    if (!same(held.content, next)) held.tick = ++this.tick;
    held.content = next;
    if (clock === undefined) return;
    held.written = clock;
    if (change.voided !== undefined) held.voidedAt = change.voided ? clock : undefined;
  }

  delete(name: string, source: string): void {
    const { copies, deleted } = this.computer(name);
    copies.delete(source);
    deleted.add(source);
  }

  export(name: string, file: string): void {
    this.files.set(file, structuredClone(this.sources(name)));
  }

  /** A later copy in the file (by the clocks of the record) replaces the one held. */
  import(name: string, file: string): void {
    const { copies, deleted } = this.computer(name);
    for (const [source, theirs] of structuredClone(this.files.get(file)!)) {
      const held = copies.get(source);
      if (!held) {
        if (!deleted.has(source)) copies.set(source, { ...theirs, tick: ++this.tick });
      } else if (rankOf(theirs) > rankOf(held)) {
        this.write(name, source, theirs.content);
        Object.assign(held, { created: theirs.created, written: theirs.written, voidedAt: theirs.voidedAt });
      }
    }
  }

  backup(name: string, file: string): void {
    this.backups.set(file, structuredClone(this.computer(name)));
  }

  restore(name: string, file: string): void {
    this.computers.set(name, structuredClone(this.backups.get(file)!));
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

/** Two computers, two database files, each with its own clock; only the product's export and import pass between them. */
export class World {
  readonly history = new History();
  private readonly directory = mkdtempSync(join(tmpdir(), "wi-two-computers-"));
  private readonly root = join(this.directory, "project");
  private readonly computers = new Map<string, Computer>();
  private readonly ids = new Map<string, string>();
  private readonly requests = new Map<string, string>();
  private readonly summaries = new Map<string, string>();
  private readonly cursors = new Map<string, string | undefined>();
  private readonly bundles = new Map<string, string>();
  private readonly snapshots = new Map<string, string>();
  private readonly projectId: string;
  private keys = 0;

  constructor(clocks: Record<string, number> = {}) {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(START - 900 * 60_000);
    mkdirSync(this.root);
    const template = join(this.directory, "template.db");
    new WorkIntelligenceStore(template).close();
    for (const name of ["A", "B"]) {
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
      const clock = START + Math.round((at + computer.offset) * 60_000);
      vi.setSystemTime(clock);
      this.apply(computer, clock, operation, rest);
    }
    return this;
  }

  private key(): string {
    return `key-${++this.keys}`;
  }

  private apply(computer: Computer, clock: number, operation: string, rest: unknown[]): void {
    const { name, store } = computer;
    const [first, second, third] = rest as [string, never, never];
    switch (operation) {
      case "create":
        return this.create(computer, clock, first);
      case "edit":
        return this.edit(computer, clock, first, second, third);
      case "link": {
        const input = {
          sessionId: this.id(first),
          relatedSessionId: this.id(second),
          relation: "related" as const,
          linked: true,
        };
        const linked = expectOutcome(store.linkSessions(input), "session_link_updated");
        if (!linked.duplicate) for (const source of [first, second]) this.history.write(name, source, {}, clock);
        return;
      }
      case "evidence":
        store.attachEvidence({ sessionId: this.id(first), kind: "command", reference: this.key() });
        return this.history.write(name, first, {}, clock);
      case "void":
      case "restore": {
        const voided = operation === "void";
        const input = { sessionId: this.id(first), voided, ...(voided ? { reason: "Synthetic." } : {}) };
        expectOutcome(store.setSessionVoid(input), "session_void_updated");
        return this.history.write(name, first, { voided }, clock);
      }
      case "delete":
        expectOutcome(store.deleteSession(this.id(first)), "session_deleted");
        return this.history.delete(name, first);
      case "oldSecret": {
        const summary = `Used ${OLD_SECRET} once.`;
        store.databaseHandle.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(summary, this.id(first));
        return this.history.write(name, first, { summary });
      }
      case "mask": {
        store.close();
        redactDatabase({ databasePath: computer.file, apply: true, backup: { directory: computer.backups } });
        computer.store = new WorkIntelligenceStore(computer.file, { backup: { directory: computer.backups } });
        const summary = computer.store.getSessionById(this.id(first))!.summary;
        if (summary.includes(OLD_SECRET)) throw new Error("The stored secret was not masked");
        return this.history.write(name, first, { summary });
      }
      case "export":
        this.bundles.set(
          first,
          JSON.stringify(store.exportProjectData({ type: "project", projectId: this.projectId })),
        );
        return this.history.export(name, first);
      case "import": {
        const bundle = JSON.parse(this.bundles.get(first)!);
        expectOutcome(store.importProjectData({ bundle, remap: [], strategy: "newer-wins" }), "project_data_imported");
        if (store.getProjectById(this.projectId)?.status !== "tracked")
          store.updateProject(this.projectId, { status: "tracked" });
        return this.history.import(name, first);
      }
      case "backup": {
        const made = store.createBackup();
        if (made.outcome !== "database_backups") throw new Error("No backup");
        this.snapshots.set(first, join(computer.backups, made.created.fileName));
        return this.history.backup(name, first);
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
        return this.history.restore(name, first);
      case "start":
        return this.start(computer, first, (second as number | undefined) ?? 100);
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
        throw new Error(`No operation ${operation}`);
    }
  }

  private create({ name, store }: Computer, clock: number, source: string): void {
    const content: Content = {
      title: `Work ${source}`,
      summary: `Summary ${source}.`,
      outcomes: [`Outcome ${source}.`],
      verification: "passed",
      files: [`src/${source}.ts`],
      voided: false,
    };
    const result = store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: this.key(),
      title: content.title,
      summary: content.summary,
      workSummary: { outcomes: content.outcomes, scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: content.files,
      verification: { status: "passed" },
    });
    this.ids.set(source, expectOutcome(result, "finalized").session.id);
    this.history.create(name, source, content, clock);
  }

  private edit({ name, store }: Computer, clock: number, source: string, field: string, value: never): void {
    const sessionId = this.id(source);
    const key = { sessionId, idempotencyKey: this.key() };
    if (field === "title") expectOutcome(store.updateSessionTitle({ sessionId, title: value }), "title_updated");
    else if (field === "summary")
      expectOutcome(store.updateSessionSummary({ ...key, summary: value, mode: "replace" }), "summary_updated");
    else if (field === "outcomes")
      expectOutcome(
        store.updateSessionWorkSummary({
          ...key,
          mode: "replace",
          workSummary: { outcomes: value, scope: [], decisions: [], verification: [], nextSteps: [] },
        }),
        "work_summary_updated",
      );
    else if (field === "verification")
      expectOutcome(store.updateSessionVerification(sessionId, { status: value }), "updated");
    else if (field === "files")
      expectOutcome(
        store.updateSessionMetadata({ sessionId, changedFiles: value, changedFilesMode: "replace" }),
        "updated",
      );
    else throw new Error(`No field ${field}`);
    this.history.write(name, source, { [field]: value }, clock);
  }

  private start({ name, store }: Computer, report: string, limit: number): void {
    const asked = store.createReportSynthesisRequest({
      period: "month",
      date: new Date(START).toISOString().slice(0, 10),
      projectId: this.projectId,
    });
    const requestId = expectOutcome(asked, "report_synthesis_request").request.id;
    this.requests.set(report, requestId);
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
