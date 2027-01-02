/*
 * One seeded database, put back before every call, on which each way to write is called while another process or a
 * failing disk gets in between:
 *
 *   refused ⟹ the database holds what it held;   stored ⟹ the answer is the one of the commit
 *
 * Ids and the clock repeat, so the same call on the same database gives the same answer.
 */
import crypto from "node:crypto";
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { join } from "node:path";
import { vi } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { databaseNameOf, isLongWriteAnnounced } from "../../packages/storage/src/database-open.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "./build-projections.js";
import { contradictDirectly } from "./doubt-knowledge.js";
import { fingerprintConnection } from "./database-fingerprint.js";
import { asRead } from "./submit-as-read.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

/** In every text a refused answer must not show. */
export const PROJECT_TEXT = "zebra";
const NAME = "Orchard";
const NOW = Date.parse("2026-09-20T12:00:00.000Z");
const MINUTE = 60_000;

/** What the seed made, by the name an entry asks for. */
export interface Seeded {
  readonly root: string;
  readonly projectId: string;
  readonly ids: Record<string, string>;
}

export interface WriteWorld extends Seeded {
  /** The process whose calls are watched. */
  readonly store: WorkIntelligenceStore;
  /** Another process of the same person. */
  readonly user: WorkIntelligenceStore;
  /** What `given` read for the input. */
  readonly found: Readonly<Record<string, string>>;
}

/** One way to write: what the seed lacks for it, then what is sent. */
export interface WriteEntry {
  readonly given?: (w: WriteWorld) => Record<string, string> | void;
  /** What the input repeats from a read, as the proof that it was read. */
  readonly copied?: (w: WriteWorld) => Record<string, string>;
  readonly input: (w: WriteWorld) => object;
  /** The option by which the call asks for the next page too, with the cursor of the first. */
  readonly continues?: "cursor" | "linksCursor";
  /** The fields of the answer that only a read after the commit fills: another process may leave them out or behind. */
  readonly supplements?: readonly string[];
}

export interface Answer {
  readonly failed: boolean;
  /** Where the answer itself does not say so: a status that means "not done". */
  readonly refused?: boolean;
  readonly body: unknown;
}
export type Call = (w: WriteWorld, entry: WriteEntry) => Promise<Answer>;

/** Where the next page of a list begins, wherever the answer says it. */
export function nextPageOf(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  if ("nextCursor" in body && typeof body.nextCursor === "string") return body.nextCursor;
  return Object.values(body).reduce<string | undefined>((found, value) => found ?? nextPageOf(value), undefined);
}

/** Tables made from the others, which any read may catch up, and logs of the calls themselves. */
export const DERIVED =
  /^(search_|session_text|projection_|record_changes|change_revisions|path_stats|session_paths|graph_files|knowledge_waiting|knowledge_applies|knowledge_page_(state|sources|projects|waiting|counts)|agent_read_audit|database_maintenance_runs|project_deletion_audit|schema_migrations)/u;

const DIAGRAM = JSON.stringify({
  version: 1,
  nodes: [
    { id: "hive", label: `Hive ${PROJECT_TEXT}` },
    { id: "honey", label: "Honey" },
  ],
  edges: [{ id: "collect", from: "hive", to: "honey" }],
});

export const diagramInput = (title: string) => ({
  title,
  kind: "architecture" as const,
  formatVersion: 1 as const,
  source: DIAGRAM,
});

export const reportOf = (request: string, source: string) => ({
  requestId: request,
  title: `${PROJECT_TEXT} report`,
  executiveSummary: `One ${PROJECT_TEXT}.`,
  highlights: [{ title: "Outcome", detail: "Done.", sourceSessionIds: [source] }],
  risks: [],
  decisions: [],
  nextSteps: [],
  sourceSessionIds: [source],
  generatedByAgent: "test",
  promptVersion: "4",
});

const requestId = (answer: object): string => {
  const { request } = answer as { request?: { id: string } };
  if (!request) throw new Error(JSON.stringify(answer));
  return request.id;
};

function seed(store: WorkIntelligenceStore, root: string): Seeded {
  const projectId = store.addProject(NAME, root).id;
  store.updateProject(projectId, { status: "tracked" });
  const finalize = (key: string, more: Partial<FinalizeSessionInput> = {}): string => {
    vi.setSystemTime(Date.now() + MINUTE);
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `${PROJECT_TEXT} ${key}`,
      summary: `A synthetic ${PROJECT_TEXT}.`,
      changedFiles: [`src/${key}.ts`],
      verification: { status: "passed" },
      ...more,
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  };
  const record = (title: string, supersedesId?: string): string => {
    const saved = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: title,
        kind: "pattern",
        title: `${PROJECT_TEXT} ${title}`,
        body: `${title} ${PROJECT_TEXT}.`,
        ...(supersedesId ? { supersedesId } : {}),
      },
      "agent",
    );
    if (saved.outcome !== "knowledge_recorded") throw new Error(saved.outcome);
    return saved.knowledge.id;
  };
  const db = store.databaseHandle;
  const idOf = (sql: string): string => {
    const row = db.prepare(sql).get() as { id: string } | undefined;
    if (!row) throw new Error(sql);
    return row.id;
  };

  const first = finalize("first", {
    workSummary: {
      outcomes: [],
      scope: [],
      verification: [],
      decisions: ["One", "Two", "Three"].map((text) => ({
        text: `${text} ${PROJECT_TEXT}`,
        origin: "agent_autonomous" as const,
      })),
      nextSteps: [`Paint the ${PROJECT_TEXT}`, `Oil the ${PROJECT_TEXT}`],
    },
  });
  const second = finalize("second");
  store.attachEvidence({ sessionId: first, kind: "log", reference: "logs/a.txt", summary: `A ${PROJECT_TEXT}.` });
  store.attachDiagram({
    sessionId: first,
    idempotencyKey: "diagram",
    title: `${PROJECT_TEXT} map`,
    kind: "architecture",
    formatVersion: 1,
    source: DIAGRAM,
  });

  const rule = record("rule");
  const kept = record("kept");
  const old = record("old");
  const forks = [record("fork a", old), record("fork b", old)].sort();
  contradictDirectly(store, db, root, kept);
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: "gates", title: "Gates", question: "Which are shut?" });
  store.saveKnowledgePage({
    projectRoot: root,
    slug: "gates",
    idempotencyKey: "page",
    sections: [{ heading: "All", content: `Shut ${PROJECT_TEXT}.`, sourceSessionIds: [first] }],
  });

  // Two candidates an Agent proposed: one it then rejected, one that waits.
  const proposing = requestId(store.requestKnowledgeCandidates(root));
  store.submitKnowledgeCandidates({
    requestId: proposing,
    candidates: [first, second].map((sourceSessionId, index) => ({
      sourceSessionId,
      kind: "gotcha" as const,
      title: `${PROJECT_TEXT} candidate ${index}`,
      body: `Seen ${index}.`,
      rationale: "Seen.",
    })),
  });
  const [rejected, proposed] = db
    .prepare("SELECT id FROM knowledge_candidates ORDER BY title")
    .all()
    .map((row) => (row as { id: string }).id) as [string, string];
  const [decided, decision] = db
    .prepare("SELECT id FROM session_decisions ORDER BY position")
    .all()
    .map((row) => (row as { id: string }).id) as [string, string];
  const reviewed = requestId(store.requestAgentReview({ projectRoot: root, idempotencyKey: "reviewed" }));
  store.submitAgentReviewVerdicts(
    asRead(store, {
      requestId: reviewed,
      idempotencyKey: "verdicts",
      complete: true,
      verdicts: [
        { itemKind: "decision", itemId: decided, verdict: "confirm", reason: "Seen." },
        { itemKind: "candidate", itemId: rejected, verdict: "reject", reason: "Not so." },
        { itemKind: "knowledge", itemId: kept, verdict: "archive", reason: "Contradicted." },
      ],
    }),
  );

  const day = requestId(store.createReportSynthesisRequest({ period: "day", projectId }));
  const summary = store.saveReportSummary(reportOf(day, first));
  if (summary.outcome !== "report_summary_saved") throw new Error(summary.outcome);

  const gap = finalize("gap", { changedFiles: undefined, verification: undefined });
  return {
    root,
    projectId,
    ids: {
      first,
      second,
      gap,
      rule,
      kept,
      old,
      forkA: forks[0]!,
      forkB: forks[1]!,
      decided,
      decision,
      rejected,
      proposed,
      reviewed,
      evidence: idOf("SELECT id FROM evidence"),
      diagram: idOf("SELECT id FROM session_diagrams"),
      page: idOf("SELECT id FROM knowledge_pages WHERE slug = 'gates'"),
      item: idOf("SELECT id FROM outstanding_items ORDER BY text"),
      summary: summary.summary.id,
      candidateRequest: requestId(store.requestKnowledgeCandidates(root)),
      review: requestId(store.requestAgentReview({ projectRoot: root, idempotencyKey: "open" })),
      report: requestId(store.createReportSynthesisRequest({ period: "week", projectId })),
      backfill: requestId(store.createMetadataBackfillRequest({ projectId })),
      cleanup: requestId(store.requestOutstandingCleanup({ projectRoot: root, idempotencyKey: "cleanup" })),
    },
  };
}

/** What another process, or the person in the Web, may do between two steps of a call. */
export const DISTURBANCES = {
  pause: (w) => void w.user.updateProject(w.projectId, { status: "paused" }),
  ignore: (w) => void w.user.updateProject(w.projectId, { status: "ignored" }),
  delete: (w) => void w.user.deleteProject(w.projectId, NAME),
  recreate: (w) => {
    w.user.deleteProject(w.projectId, NAME);
    w.user.updateProject(w.user.addProject(NAME, w.root).id, { status: "tracked" });
  },
  cancel: (w) => cancelOpen(w.user, w.ids),
  /** Every open request turns out to be taken by an Agent 31 minutes ago, and nobody has read it since. */
  stale: (w) => {
    const startedAt = new Date(Date.now() - 31 * MINUTE).toISOString();
    for (const table of ["agent_review", "knowledge_candidate", "report_synthesis", "metadata_backfill"])
      w.user.databaseHandle
        .prepare(`UPDATE ${table}_requests SET status = 'processing', started_at = ? WHERE status = 'pending'`)
        .run(startedAt);
  },
  upgrade: (w) =>
    void w.user.databaseHandle
      .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'later', '2026-09-20')")
      .run(LATEST_SCHEMA_VERSION + 1),
} as const satisfies Record<string, (w: WriteWorld) => void>;
export type Disturbance = keyof typeof DISTURBANCES;

/** Those that are long writes themselves: while the call has announced one, they are refused and nothing happens. */
const LONG: ReadonlySet<Disturbance> = new Set(["delete", "recreate"]);

/**
 * What a call finds after the disturbance once another process has read what it changed. A stale request is recovered by
 * whoever comes first, so a call that meets one answers as if a reader had: Answer(stale) = Answer(recovered).
 */
const READ_SINCE: Partial<Record<Disturbance, (w: WriteWorld) => void>> = {
  stale: ({ user }) => {
    user.listAgentReviewRequests();
    user.listKnowledgeCandidates();
    user.listReportSynthesisRequests();
    user.listMetadataBackfillRequests();
  },
};

export function cancelOpen(store: WorkIntelligenceStore, ids: Seeded["ids"]): void {
  store.cancelKnowledgeCandidateRequest(ids.candidateRequest!);
  store.cancelAgentReviewRequest(ids.review!);
  store.cancelReportSynthesisRequest(ids.report!);
  store.cancelMetadataBackfillRequest(ids.backfill!);
  store.cancelOutstandingCleanupRequest(ids.cleanup!);
}

/** The seeded database, and as many worlds on a copy of it as are asked for, one at a time. */
export class WriteWorlds {
  private readonly base = makeTemporaryDirectory("work-intelligence-writes-");
  private readonly path = join(this.base, "work.sqlite");
  private readonly seeded: Seeded;
  private readonly randomUUID = crypto.randomUUID;
  private opened: WorkIntelligenceStore[] = [];
  private nextId = 0;

  public constructor() {
    vi.useFakeTimers({ toFake: ["Date"], now: NOW });
    crypto.randomUUID = () => `10000000-0000-4000-8000-${(this.nextId += 1).toString(16).padStart(12, "0")}`;
    syncBuiltinESMExports();
    const root = join(this.base, "orchard");
    mkdirSync(join(root, ".openspec", "handoffs"), { recursive: true });
    writeFileSync(
      join(root, ".openspec", "handoffs", "one.md"),
      `# One\n\nStatus: complete\nRecorded date: 2026-09-14\n\n## Summary\nPruned the ${PROJECT_TEXT}.\n`,
    );
    const store = this.openStore();
    this.seeded = seed(store, root);
    buildProjections(store);
    this.closeStores();
    copyFileSync(this.path, `${this.path}.seed`);
  }

  /** The database as it was seeded, opened by both processes (or by one that is both), with what the entry still needs. */
  public open(entry: WriteEntry, { isAlone = false } = {}): WriteWorld {
    this.closeStores();
    for (const suffix of ["", "-wal", "-shm"]) rmSync(`${this.path}${suffix}`, { force: true });
    copyFileSync(`${this.path}.seed`, this.path);
    this.nextId = 0x1_0000;
    vi.setSystemTime(NOW + 60 * MINUTE);
    const store = this.openStore();
    const world = { ...this.seeded, store, user: isAlone ? store : this.openStore(), found: {} };
    const w = { ...world, found: { ...entry.given?.(world), ...entry.copied?.(world) } };
    vi.setSystemTime(NOW + 61 * MINUTE);
    this.nextId = 0x2_0000;
    return w;
  }

  public close(): void {
    this.closeStores();
    rmSync(this.base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    crypto.randomUUID = this.randomUUID;
    syncBuiltinESMExports();
    vi.useRealTimers();
  }

  private openStore(): WorkIntelligenceStore {
    const store = new WorkIntelligenceStore(this.path, { backup: { directory: join(this.base, "backups") } });
    this.opened.push(store);
    return store;
  }

  private closeStores(): void {
    for (const store of this.opened.splice(0)) store.close();
  }
}

/** What is stored, as another connection sees it: derived rows, which any read may catch up, are left out. */
export function stored(w: WriteWorld): string {
  const all = fingerprintConnection(w.user.databaseHandle);
  return JSON.stringify(Object.entries(all).filter(([table]) => !DERIVED.test(table)));
}

/** One step of the watched connection: a statement, or the start or end of a transaction. */
interface Step {
  readonly sql: string;
  /** The connection holds the write lock, so no other process can commit now. */
  readonly writing: boolean;
}

/** Calls `before` ahead of every statement of the connection, from now on. */
function watch(db: DatabaseSync, before: (step: Step) => void): void {
  const exec = db.exec.bind(db);
  const prepare = db.prepare.bind(db);
  let writing = false;
  db.exec = (sql) => {
    before({ sql, writing });
    exec(sql);
    if (sql === "BEGIN IMMEDIATE") writing = true;
    if (!db.isTransaction) writing = false;
  };
  db.prepare = (sql) => {
    const statement = prepare(sql);
    for (const method of ["get", "all", "run", "iterate"] as const) {
      const run = statement[method].bind(statement) as (...values: unknown[]) => unknown;
      statement[method] = ((...values: unknown[]) => {
        before({ sql, writing });
        return run(...values);
      }) as StatementSync[typeof method] as never;
    }
    return statement;
  };
}

/** The part of an answer that says what became of the write. */
export function verdictOf({ failed, body }: Answer): string {
  const { outcome, code, status, error } = (body ?? {}) as Record<string, unknown>;
  return [failed ? "failed" : "answered", outcome ?? code ?? (failed ? (error ?? status) : "")].join(" ");
}

const REFUSALS = /^answered (skipped|not_found|rejected|request_not_open|\w+_not_ready|\w+_cancel_rejected)$/u;

const isRefused = (answer: Answer): boolean => answer.refused === true || REFUSALS.test(verdictOf(answer));

/** An answer without the fields only a read after the commit fills. */
function committed({ failed, body }: Answer, { supplements = [] }: WriteEntry): string {
  const kept = Object.entries((body ?? {}) as object).filter(([key]) => !supplements.includes(key));
  return JSON.stringify([failed, kept]);
}

/** The fields in which two answers differ, with what the second holds. */
function difference(expected: Answer, answer: Answer): string {
  const [one, other] = [expected.body, answer.body].map((body) => (body ?? {}) as Record<string, unknown>);
  const keys = Object.keys({ ...one, ...other }).filter(
    (key) => JSON.stringify(one![key]) !== JSON.stringify(other![key]),
  );
  return `${verdictOf(answer)} ${keys.map((key) => `${key}: ${JSON.stringify(other![key])}`.slice(0, 200)).join("; ")}`;
}

/** Which steps of a call are tried: the edges of its write transactions, or every one. */
export type Steps = "edges" | "every";

function isEdge(step: Step, previous: Step | undefined): boolean {
  return step.sql === "BEGIN IMMEDIATE" || (previous?.sql === "COMMIT" && previous.writing);
}

/** The steps of an undisturbed call, its answer, and whether the write was stored when each step began. */
export async function undisturbed(worlds: WriteWorlds, call: Call, entry: WriteEntry) {
  const w = worlds.open(entry);
  const before = stored(w);
  const steps: Array<Step & { stored: boolean; edge: boolean }> = [];
  watch(w.store.databaseHandle, (step) => {
    const last = steps.at(-1);
    const edge = isEdge(step, last);
    const isStored = last?.stored === true || (last?.sql === "COMMIT" && last.writing && stored(w) !== before);
    steps.push({ ...step, stored: isStored, edge });
  });
  const answer = await call(w, entry);
  return { answer, steps, stored: stored(w) !== before };
}

export type Undisturbed = Awaited<ReturnType<typeof undisturbed>>;

/** What is wrong with the answer of a call that nothing disturbed before its commit: it is the answer of the commit. */
function wrongOnceStored(plain: Answer, answer: Answer, entry: WriteEntry): string[] {
  return committed(answer, entry) === committed(plain, entry) ? [] : [difference(plain, answer)];
}

/** Whether the call stored more than what any reader puts back: `left` before it, `settled` once a reader came. */
function holdsMore(w: WriteWorld, left: string, settled: string, name: Disturbance): boolean {
  if (stored(w) === left) return false;
  READ_SINCE[name]?.(w);
  return stored(w) !== settled;
}

/** What is wrong with the answer of a call disturbed before its commit: it answers as one sent after, whole or not at all. */
function wrongBeforeStored(sequential: Answer, answer: Answer, changed: boolean, name: Disturbance): string[] {
  const wrong: string[] = [];
  const refused = isRefused(answer);
  if (changed && refused) wrong.push("refused, and something was stored");
  if (refused && JSON.stringify(answer.body).includes(PROJECT_TEXT)) wrong.push("refused with content");
  // A project that is another one now, or a record that went with it, may be refused by another name.
  if (refused && (isRefused(sequential) || name === "delete" || name === "recreate")) return wrong;
  if (verdictOf(answer) !== verdictOf(sequential)) wrong.push(`${verdictOf(answer)}, not ${verdictOf(sequential)}`);
  return wrong;
}

/** What is wrong with the call when `name` happens ahead of each step at which another process can commit. */
export async function disturbed(
  worlds: WriteWorlds,
  call: Call,
  entry: WriteEntry,
  plain: Undisturbed,
  name: Disturbance,
  which: Steps,
): Promise<{ points: number; wrong: string[] }> {
  const act = DISTURBANCES[name];
  const first = worlds.open(entry);
  act(first);
  READ_SINCE[name]?.(first);
  const settled = stored(first);
  const sequential = await call(first, entry);
  const wrong: string[] = [];
  let points = 0;
  for (const [at, step] of plain.steps.entries()) {
    if (step.writing || (which === "edges" && !step.edge)) continue;
    points += 1;
    const w = worlds.open(entry);
    let count = 0;
    let left = "";
    let kept = step.stored;
    watch(w.store.databaseHandle, () => {
      if (count++ !== at) return;
      if (LONG.has(name) && isLongWriteAnnounced(databaseNameOf(w.store.databaseHandle)!)) {
        kept = true;
        return;
      }
      act(w);
      left = stored(w);
    });
    const answer = await call(w, entry);
    const place = `${name} before step ${at} (${step.sql.replace(/\s+/gu, " ").slice(0, 60)}), ${step.stored ? "stored" : "not stored"}`;
    const faults = kept
      ? wrongOnceStored(plain.answer, answer, entry)
      : wrongBeforeStored(sequential, answer, holdsMore(w, left, settled, name), name);
    wrong.push(...faults.map((fault) => `${place}: ${fault}`));
  }
  return { points, wrong };
}

/** The ways a statement fails that say nothing about the call. */
export const FAILURES = { busy: 5, full: 13, constraint: 19 } as const;
export type Failure = keyof typeof FAILURES;
const FAILURE_NAMES = Object.keys(FAILURES) as Failure[];

/**
 * What is wrong with the call when each of its steps fails once: an error is an answer only of a write not stored.
 * Every step fails in every way, or, at the edges, each in the next way.
 */
export async function failing(
  worlds: WriteWorlds,
  call: Call,
  entry: WriteEntry,
  plain: Undisturbed,
  which: Steps,
): Promise<{ points: number; wrong: string[] }> {
  const wrong: string[] = [];
  const cases = plain.steps
    .map((step, at) => ({ step, at }))
    .filter(({ step }) => !step.sql.startsWith("ROLLBACK") && (which === "every" || step.edge || step.stored))
    .flatMap((tried, index) =>
      (which === "every" ? FAILURE_NAMES : [FAILURE_NAMES[index % FAILURE_NAMES.length]!]).map((name) => ({
        ...tried,
        name,
      })),
    );
  for (const { step, at, name } of cases) {
    const w = worlds.open(entry);
    const before = stored(w);
    let count = 0;
    watch(w.store.databaseHandle, () => {
      if (count++ !== at) return;
      throw Object.assign(new Error(`synthetic ${name}`), { code: "ERR_SQLITE_ERROR", errcode: FAILURES[name] });
    });
    const answer = await call(w, entry);
    const changed = stored(w) !== before;
    const place = `${name} at step ${at} (${step.sql.replace(/\s+/gu, " ").slice(0, 60)})`;
    if (changed && answer.failed) wrong.push(`${place}: stored, and answered ${verdictOf(answer)}`);
    if (changed && JSON.stringify(answer.body).includes("沒有保存"))
      wrong.push(`${place}: stored, and says it was not`);
  }
  return { points: cases.length, wrong };
}
