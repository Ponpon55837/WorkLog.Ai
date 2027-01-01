// What waits for a person (#659): random histories of every record a reminder can be about, written by SQL through every
// trigger, and the truth of the list read plainly from the facts. Few instants, so ties are common.
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { ATTENTION_KINDS, type AttentionKind, type AttentionReason } from "../../packages/core/src/index.js";
import { isSeen, seenRevisionOf, type ReminderFacts } from "../../packages/storage/src/attention-facts.js";
import { KnowledgeDoubtReader } from "../../packages/storage/src/knowledge-doubt.js";
import type { PageReminders } from "../../packages/storage/src/knowledge-page-reminders.js";
import { PROJECTIONS } from "../../packages/storage/src/index.js";
import { applyDeletions } from "../../packages/storage/src/projector/projector.js";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { pagesTruth } from "./knowledge-page-truth.js";
import { waitingTruth } from "./knowledge-waiting-world.js";
import { settle } from "./session-paths-world.js";
import { answerPage, askPage } from "./page-request-rows.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";

export type Row = Record<string, string | number | null>;
export const instant = (minute: number): string => new Date(Date.UTC(2026, 0, 1) + minute * 60_000).toISOString();

export interface TrueRow {
  /** As the list names an item. */
  id: string;
  kind: AttentionKind;
  reason: AttentionReason;
  priority: number;
  at: string;
  seq: number;
  position: number;
  projectId: string | null;
  sourceId: string;
  facts: ReminderFacts;
}

/** One priority per reason, except that a page asked for by a person is asked for first. */
const PRIORITY = {
  failed: 0,
  forked: 0,
  review: 0,
  pending: 1,
  stale: 2,
  missing: 4,
  open: 5,
  processing: 6,
} as const;

/** A page's reasons are stored as their priorities. */
const PAGE_REASONS = { 0: "requested", 3: "review", 4: "new_data" } as const;

const key = (kind: unknown, projectId: unknown, sourceId: unknown) => JSON.stringify([kind, projectId, sourceId]);

function mulberry(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Every rule of the list written out again over rows held in memory: none of its SQL, indexes or triggers is used. */
export class AttentionTruth {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly pages: () => PageReminders,
  ) {}

  public all(sql: string, ...values: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...values) as Row[];
  }

  /** Everything that waits, put away or not, in the order of the list. */
  public rows(): TrueRow[] {
    const tracked = new Set(this.all("SELECT id FROM projects WHERE status = 'tracked'").map(({ id }) => id));
    const sessions = new Map(this.all("SELECT * FROM sessions").map((row) => [row.id, row]));
    const live = (id: unknown) => {
      const session = sessions.get(id as string);
      return session && session.voided_at === null && tracked.has(session.project_id!) ? session : undefined;
    };
    const rows = [
      ...this.requests("synthesis", tracked, live),
      ...this.requests("backfill", tracked, live),
      ...this.decisions(live),
      ...this.counted([...sessions.keys()], live),
      ...[...this.knowledge(), ...this.waitingPages()].filter(({ projectId }) => tracked.has(projectId)),
    ];
    const overturned = this.overturns();
    for (const row of rows) {
      const times = overturned.get(row.id);
      if (times) row.facts = { ...row.facts, related: [...row.facts.related, `overturned:${times}`] };
    }
    return rows.sort(
      (a, b) =>
        a.priority - b.priority ||
        (a.at === b.at ? 0 : a.at > b.at ? -1 : 1) ||
        ATTENTION_KINDS.indexOf(a.kind) - ATTENTION_KINDS.indexOf(b.kind) ||
        b.seq - a.seq ||
        a.position - b.position,
    );
  }

  /** How many Agent verdicts on each item a person has overturned, by the item's name in the list. */
  private overturns(): Map<string, number> {
    const times = new Map<string, number>();
    for (const i of this.all("SELECT * FROM agent_review_request_items WHERE overturned_at IS NOT NULL")) {
      const id = key(i.item_kind, i.project_id, i.item_id);
      times.set(id, (times.get(id) ?? 0) + 1);
    }
    return times;
  }

  public choices(): Map<string, Row> {
    return new Map(
      this.all("SELECT * FROM attention_preferences").map((row) => [key(row.kind, row.project_id, row.source_id), row]),
    );
  }

  private requests(
    kind: "synthesis" | "backfill",
    tracked: ReadonlySet<unknown>,
    live: (id: unknown) => Row | undefined,
  ): TrueRow[] {
    const synthesis = kind === "synthesis";
    const requests = this.all(
      `SELECT * FROM ${synthesis ? "report_synthesis_requests" : "metadata_backfill_requests"}`,
    );
    const same = synthesis ? ["project_id", "period", "range_from", "range_to"] : ["project_id", "scope_type"];
    return requests.flatMap((r) => {
      if (!["pending", "processing", "failed"].includes(String(r.status))) return [];
      if (r.project_id !== null && !tracked.has(r.project_id)) return [];
      const answered = requests.some(
        (b) =>
          same.every((column) => b[column] === r[column]) &&
          (!synthesis || r.calendar_key === null || r.calendar_key === b.calendar_key) &&
          (b.requested_at! > r.requested_at! || (b.requested_at === r.requested_at && b.id! > r.id!)),
      );
      const whole = (JSON.parse(String(r.source_session_ids_json)) as string[]).every((id) => {
        const session = live(id);
        return session && (r.project_id === null || session.project_id === r.project_id);
      });
      if (answered || !whole) return [];
      const reason = r.status as "failed" | "pending" | "processing";
      return [
        this.row(kind, reason, PRIORITY[reason], r.project_id!, r.id, r.requested_at, r.walk_seq, {
          own: [reason],
          related: [],
        }),
      ];
    });
  }

  private decisions(live: (id: unknown) => Row | undefined): TrueRow[] {
    return this.all("SELECT * FROM session_decisions").flatMap((d) => {
      const session = live(d.session_id);
      if (!session || d.origin !== "agent_autonomous" || d.review_status !== "pending" || d.retired_at !== null)
        return [];
      const facts = { own: [], related: [] };
      const row = this.row(
        "decision",
        "pending",
        1,
        d.project_id!,
        d.id,
        session.completed_at,
        session.walk_seq,
        facts,
      );
      return [{ ...row, position: Number(d.position) }];
    });
  }

  private counted(ids: readonly unknown[], live: (id: unknown) => Row | undefined): TrueRow[] {
    const reopened = new Map<unknown, number>();
    for (const e of this.all("SELECT * FROM outstanding_item_events"))
      if (e.to_status === "pending" && e.from_status !== null)
        reopened.set(e.item_id, (reopened.get(e.item_id) ?? 0) + 1);
    const open = this.all("SELECT * FROM outstanding_items WHERE status = 'pending'").flatMap((item) => {
      const session = live(item.source_session_id);
      return session ? [{ session, record: `${item.id}@${reopened.get(item.id) ?? ""}` }] : [];
    });
    const missing = ids.flatMap((id) => {
      const session = live(id);
      return session && (session.changed_files_confirmed === 0 || session.verification_json === null)
        ? [{ session, record: String(id) }]
        : [];
    });
    return [...this.perProject("outstanding", "open", open), ...this.perProject("metadata", "missing", missing)];
  }

  private perProject(
    kind: AttentionKind,
    reason: "open" | "missing",
    records: ReadonlyArray<{ session: Row; record: string }>,
  ): TrueRow[] {
    return [...new Set(records.map(({ session }) => session.project_id))].map((project) => {
      const own = records.filter(({ session }) => session.project_id === project);
      const [newest] = own
        .map(({ session }) => session)
        .sort((a, b) =>
          a.completed_at === b.completed_at
            ? Number(b.walk_seq) - Number(a.walk_seq)
            : a.completed_at! > b.completed_at!
              ? -1
              : 1,
        );
      const facts = { own: [], related: own.map(({ record }) => record) };
      return this.row(kind, reason, PRIORITY[reason], project!, project, newest!.completed_at, newest!.walk_seq, facts);
    });
  }

  private knowledge(): TrueRow[] {
    const items = this.all("SELECT * FROM knowledge");
    const rulesUnder = (id: unknown): Row[] =>
      items.flatMap((item) =>
        item.supersedes_id === id ? [...(item.status === "active" ? [item] : []), ...rulesUnder(item.id)] : [],
      );
    const forks = items.flatMap((item) => {
      const branches = items
        .filter(({ supersedes_id }) => supersedes_id === item.id)
        .map((branch) => [...(branch.status === "active" ? [branch] : []), ...rulesUnder(branch.id)])
        .filter((rules) => rules.length > 0);
      if (branches.length < 2) return [];
      const rules = branches.flat();
      const newest = rules
        .map((rule) => String(rule.created_at))
        .sort()
        .at(-1);
      const facts = { own: ["forked"], related: rules.map(({ id }) => String(id)) };
      return [
        this.row("knowledge", "forked", PRIORITY.forked, item.project_id!, item.id, newest!, item.walk_seq, facts),
      ];
    });
    const forked = new Set(forks.map(({ sourceId }) => sourceId));
    const waiting = waitingTruth(this.db).filter((row) => row.reason !== null && !forked.has(row.knowledge_id));
    // What a reminder is about is the subject of other tests; here it only has to be what the choice was stored with.
    const doubt = new KnowledgeDoubtReader(this.db);
    const facts = doubt.reminderFacts(doubt.itemsOf(waiting.map((row) => row.knowledge_id)));
    return [
      ...forks,
      ...waiting.map((row) => {
        const { knowledge_id: id, project_id: project, at, walk_seq: seq } = row;
        const reason = row.reason === 1 ? "review" : "stale";
        return this.row(
          "knowledge",
          reason,
          PRIORITY[reason],
          project,
          id,
          new Date(at!).toISOString(),
          seq,
          facts.get(id)!,
        );
      }),
    ];
  }

  private waitingPages(): TrueRow[] {
    const { waiting } = pagesTruth(this.db);
    const facts = this.pages().factsOf(waiting.map((row) => row.page_id));
    return waiting.map((row) =>
      this.row(
        "knowledge_page",
        PAGE_REASONS[row.reason as keyof typeof PAGE_REASONS],
        row.reason,
        row.project_id,
        row.page_id,
        new Date(row.at).toISOString(),
        row.walk_seq,
        facts.get(row.page_id)!,
      ),
    );
  }

  private row(
    kind: AttentionKind,
    reason: AttentionReason,
    priority: number,
    project: string | number | null,
    source: unknown,
    at: unknown,
    seq: unknown,
    facts: ReminderFacts,
  ): TrueRow {
    const [projectId, sourceId] = [project as string | null, String(source)];
    return {
      id: key(kind, projectId, sourceId),
      kind,
      reason,
      priority,
      at: String(at),
      seq: Number(seq),
      position: 0,
      projectId,
      sourceId,
      facts,
    };
  }
}

/** A row of the list as the rules say it: a reminder, or a group of two or more. */
export interface TrueEntry {
  id: string;
  count: number;
  at: string;
  /** The reminders it shows. */
  members: string[];
}

/** `rows` read one by one, each of a kind that is grouped put under the first of its kind, reason and project. */
export function groupedTruth(rows: readonly TrueRow[]): TrueEntry[] {
  const groups = new Map<string, TrueRow[]>();
  for (const row of rows) {
    const single = !["decision", "knowledge", "knowledge_page"].includes(row.kind);
    const id = single ? row.id : `${row.kind}:${row.reason}:${row.projectId}`;
    groups.set(id, [...(groups.get(id) ?? []), row]);
  }
  return [...groups].map(([id, members]) => ({
    id: members.length > 1 ? id : members[0]!.id,
    count: members.length,
    at: members[0]!.at,
    members: members.slice(0, 3).map((row) => row.id),
  }));
}

export function isPutAway(row: TrueRow, stored: Row | undefined, now: string): boolean {
  if (!stored || !isSeen(String(stored.source_revision), row.facts)) return false;
  return stored.state === "hidden" || (stored.state === "snoozed" && String(stored.snoozed_until) > now);
}

/** Removes everything, or what one statement deletes, with what is derived from it, as the product does. */
export function deleting(db: DatabaseSync, sql: string, ...values: SQLInputValue[]): void {
  runImmediateTransaction(db, () => {
    db.prepare(sql).run(...values);
    applyDeletions(db, PROJECTIONS);
  });
}

export function settleAttention(db: DatabaseSync): void {
  settle(db, SESSION_PATHS);
  settle(db, KNOWLEDGE_PAGE_STATE);
}

const REQUEST_TABLES = { synthesis: "report_synthesis_requests", backfill: "metadata_backfill_requests" } as const;

/** One history: `step` writes once, at one of few instants. */
export class AttentionWorld {
  /** In minutes. */
  public now = 1_000;
  private serial = 0;
  private readonly random: () => number;
  /** What a Session says of its verification; nobody can read `{}`, and what is prepared of paths then says it lacks some. */
  private readonly verification: string;

  public constructor(
    private readonly db: DatabaseSync,
    private readonly truth: AttentionTruth,
    seed: number,
  ) {
    this.random = mulberry(seed);
    this.verification = this.chance(0.3) ? "{}" : '{"status":"passed"}';
    for (const table of Object.values(REQUEST_TABLES)) deleting(db, `DELETE FROM ${table}`);
    deleting(db, "DELETE FROM projects");
  }

  public chance(share: number): boolean {
    return this.random() < share;
  }

  public pick<T>(values: readonly T[]): T {
    return values[Math.floor(this.random() * values.length)]!;
  }

  public time(): string {
    return instant(Math.floor(this.random() * 6));
  }

  private id(prefix: string): string {
    // In no order of time, so that a tie broken by the id is not broken by the order of writing.
    return `${prefix}${Math.floor(this.random() * 90 + 10)}-${(this.serial += 1)}`;
  }

  private insert(table: string, values: Row): void {
    const names = Object.keys(values);
    this.db
      .prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
      .run(...Object.values(values));
  }

  private set(table: string, id: unknown, values: Row): void {
    this.db
      .prepare(
        `UPDATE ${table} SET ${Object.keys(values)
          .map((name) => `${name} = ?`)
          .join(", ")} WHERE id = ?`,
      )
      .run(...Object.values(values), String(id));
  }

  private one(sql: string): Row | undefined {
    const rows = this.truth.all(sql);
    return rows.length > 0 ? this.pick(rows) : undefined;
  }

  public project(status = "tracked"): string {
    const id = this.id("p");
    const at = instant(0);
    this.insert("projects", {
      id,
      name: id,
      root_path: canonicalizeProjectRoot(`/p/${id}`),
      status,
      created_at: at,
      updated_at: at,
    });
    return id;
  }

  public session(
    projectId: string,
    options: { at?: string; decisions?: number; items?: number; missing?: boolean; files?: string[] } = {},
  ): string {
    const id = this.id("s");
    const missing = options.missing ?? this.chance(0.3);
    const files = options.files ?? this.pick([[], ["src/a.ts"], ["docs/x.md"]]);
    this.insert("sessions", {
      id,
      project_id: projectId,
      idempotency_key: id,
      title: "t",
      summary: "s",
      status: "finalized",
      completed_at: options.at ?? this.time(),
      created_at: instant(0),
      changed_files_json: JSON.stringify(files),
      changed_files_confirmed: missing ? 0 : 1,
      verification_json: missing && this.chance(0.5) ? null : this.verification,
    });
    const drawn = options.decisions === undefined;
    for (let i = 0; i < (options.decisions ?? Math.floor(this.random() * 4)); i += 1)
      this.insert("session_decisions", {
        id: this.id("d"),
        session_id: id,
        project_id: projectId,
        position: i,
        text: "d",
        origin: drawn ? this.pick(["agent_autonomous", "agent_autonomous", "user_requested"]) : "agent_autonomous",
        review_status: drawn ? this.pick(["pending", "pending", "confirmed"]) : "pending",
      });
    for (let i = 0; i < (options.items ?? Math.floor(this.random() * 3)); i += 1)
      this.insert("outstanding_items", {
        id: this.id("i"),
        source_session_id: id,
        project_id: projectId,
        position: i,
        text: "i",
        status: "pending",
        created_at: instant(0),
        updated_at: instant(0),
      });
    return id;
  }

  public request(kind: "synthesis" | "backfill", projectId: string | null, status: string, at = this.time()): void {
    const id = this.id("r");
    const table = REQUEST_TABLES[kind];
    const open = ["pending", "processing"].includes(status);
    // The schema holds one open backfill request per project.
    if (kind === "backfill" && open) {
      const held = `SELECT 1 FROM ${table} WHERE project_id IS ? AND status IN ('pending', 'processing')`;
      if (this.truth.all(held, projectId).length > 0) return;
    }
    const sources = this.truth.all(
      "SELECT id FROM sessions WHERE ?1 IS NULL OR project_id = ?1 ORDER BY id LIMIT ?2",
      projectId,
      Math.floor(this.random() * 3),
    );
    const calendar = open ? this.pick(["c1", "c2"]) : this.pick(["c1", null]);
    this.insert(table, {
      id,
      idempotency_key: id,
      scope_type: projectId ? "project" : this.pick(["all", "all", "project"]),
      project_id: projectId,
      status,
      requested_at: at,
      source_session_ids_json: JSON.stringify(sources.map((row) => row.id)),
      ...(kind === "synthesis"
        ? {
            period: "day",
            range_from: this.pick(["2026-01-01", "2026-01-02"]),
            range_to: "2026-01-02",
            calendar_json: calendar && "{}",
            calendar_key: calendar,
          }
        : {}),
    });
  }

  public knowledge(projectId: string, supersedesId: string | null = null): string {
    const id = this.id("k");
    const at = this.time();
    this.insert("knowledge", {
      id,
      project_id: projectId,
      idempotency_key: id,
      kind: "pattern",
      title: "k",
      body: "b",
      status: "active",
      created_at: at,
      updated_at: at,
      supersedes_id: supersedesId,
      applies_to_json: this.pick(["[]", '["src/a.ts"]', '["docs"]']),
    });
    return id;
  }

  public contradict(knowledgeId: unknown, projectId: unknown, sessionId: unknown): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
         SELECT ?, ?, ?, id, 'contradicted', completed_at FROM sessions WHERE id = ? AND project_id = ?`,
      )
      .run(this.id("f"), String(knowledgeId), String(projectId), String(sessionId), String(projectId));
  }

  public page(projectId: string): void {
    const id = this.id("g");
    const at = this.time();
    this.insert("knowledge_pages", {
      id,
      project_id: projectId,
      slug: id,
      title: "g",
      question: "q",
      created_at: at,
      updated_at: at,
      ...this.pageText(projectId),
    });
    if (this.chance(0.3)) askPage(this.db, id, this.time());
  }

  private pageText(projectId: unknown): Row {
    const sources = this.truth
      .all("SELECT id FROM sessions WHERE project_id = ? ORDER BY id LIMIT 2", String(projectId))
      .map(({ id }) => id);
    return {
      sections_json: JSON.stringify([{ heading: "h", content: "c", sourceSessionIds: sources }]),
      covered_through_completed_at: this.chance(0.8) ? this.time() : null,
      source_marks_json: JSON.stringify([{ k: 1, stale: this.chance(0.4) ? sources.slice(0, 1) : [] }]),
    };
  }

  public choose(
    row: TrueRow,
    state: "hidden" | "snoozed" | "visible",
    at = instant(900 + Math.floor(this.random() * 4)),
    until = this.now + this.pick([-5, 0, 1, 40]),
    seen = this.chance(0.85) ? seenRevisionOf(row.facts) : seenRevisionOf({ own: ["other"], related: [] }),
  ): void {
    if (row.projectId === null) return;
    this.db
      .prepare(
        `INSERT INTO attention_preferences
           (id, project_id, kind, source_id, source_revision, state, snoozed_until, revision, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?) ON CONFLICT(project_id, kind, source_id) DO UPDATE SET
           source_revision = excluded.source_revision, state = excluded.state, snoozed_until = excluded.snoozed_until,
           revision = revision + 1, updated_at = excluded.updated_at`,
      )
      .run(
        this.id("a"),
        row.projectId,
        row.kind,
        row.sourceId,
        seen,
        state,
        state === "snoozed" ? instant(until) : null,
        at,
      );
  }

  public step(): void {
    const projects = this.truth.all("SELECT id FROM projects").map(({ id }) => String(id));
    this.pick(this.steps(projects, this.pick(projects)))();
  }

  private steps(projects: readonly string[], project: string): Array<() => void> {
    const on = (table: string, act: (row: Row) => void) => () => {
      const row = this.one(`SELECT * FROM ${table}`);
      if (row) act(row);
    };
    const session = () => void this.session(project);
    const choose = () => {
      const rows = this.truth.rows();
      if (rows.length > 0) this.choose(this.pick(rows), this.pick(["hidden", "hidden", "snoozed", "visible"]));
    };
    const request = (kind: "synthesis" | "backfill") => () =>
      this.request(
        kind,
        this.pick([null, ...projects]),
        this.pick(["pending", "processing", "failed", "failed", "completed", "cancelled"]),
      );
    return [
      session,
      session,
      session,
      session,
      choose,
      choose,
      choose,
      choose,
      request("synthesis"),
      request("backfill"),
      () => void this.knowledge(project),
      on("knowledge", (row) => void this.knowledge(String(row.project_id), String(row.id))),
      on("knowledge", (row) => {
        const by = this.truth.all("SELECT id FROM sessions WHERE project_id = ?", row.project_id!);
        if (by.length > 0) this.contradict(row.id, row.project_id, this.pick(by).id);
      }),
      on("knowledge", (row) => this.set("knowledge", row.id, { status: this.pick(["active", "active", "archived"]) })),
      on("knowledge_feedback", (row) => this.set("knowledge_feedback", row.id, { reversed_at: row.occurred_at! })),
      () => this.page(project),
      on("knowledge_pages", (row) => this.set("knowledge_pages", row.id, this.pageText(row.project_id))),
      on("knowledge_pages", (row) => {
        if (this.chance(0.5)) askPage(this.db, String(row.id), this.time());
        else answerPage(this.db, String(row.id));
      }),
      on("sessions", (row) => this.set("sessions", row.id, { voided_at: row.voided_at === null ? instant(9) : null })),
      on("sessions", (row) => this.set("sessions", row.id, { completed_at: this.time() })),
      on("sessions", (row) => {
        if (this.chance(0.4)) deleting(this.db, "DELETE FROM sessions WHERE id = ?", String(row.id));
      }),
      on("session_decisions", (row) =>
        this.set("session_decisions", row.id, {
          review_status: this.pick(["pending", "confirmed", "rejected"]),
          retired_at: this.pick([null, null, null, instant(9)]),
        }),
      ),
      on("outstanding_items", (row) => this.settleItem(row, row.status === "pending" ? "completed" : "pending")),
      on("report_synthesis_requests", (row) => {
        if (row.calendar_key !== null)
          this.set("report_synthesis_requests", row.id, { status: this.pick(["processing", "failed", "completed"]) });
      }),
      () => this.set("projects", project, { status: this.pick(["tracked", "tracked", "paused"]) }),
      () => void (this.now += this.pick([1, 5, 40])),
      on("session_decisions", (row) => this.overturn("decision", row)),
      on("knowledge", (row) => this.overturn("knowledge", row)),
    ];
  }

  /** An Agent's verdict a person overturned: the decision waits again, at whatever time the clock says. */
  private overturn(kind: "decision" | "knowledge", item: Row): void {
    const [request, id] = [this.id("q"), this.id("o")];
    const at = instant(0);
    this.insert("agent_review_requests", {
      id: request,
      project_id: item.project_id!,
      idempotency_key: request,
      status: "completed",
      requested_at: at,
      item_count: 1,
    });
    this.insert("agent_review_request_items", {
      id,
      request_id: request,
      project_id: item.project_id!,
      item_kind: kind,
      item_id: item.id!,
      position: 0,
      fingerprint: "f",
      outcome: "applied",
      overturned_at: at,
    });
    if (kind === "decision") this.set("session_decisions", item.id, { review_status: "pending" });
  }

  private settleItem(item: Row, status: string): void {
    // The clock may stand still or go back between two writes.
    this.now += this.pick([-3, 0, 1]);
    this.set("outstanding_items", item.id, { status });
    this.insert("outstanding_item_events", {
      id: this.id("e"),
      item_id: item.id!,
      project_id: item.project_id!,
      from_status: item.status!,
      to_status: status,
      source: "web",
      created_at: instant(this.now),
    });
  }
}
