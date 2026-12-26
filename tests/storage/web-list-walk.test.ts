import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { afterAll, describe, expect, it, vi } from "vitest";
import type { CursorValue } from "../../packages/storage/src/query/cursor-codec.js";
import { decodeCursor } from "../../packages/storage/src/query/cursor-codec.js";
import { KEYSET_CURSOR_SHAPES, type Completeness } from "../../packages/core/src/index.js";
import { KnowledgeRepository } from "../../packages/storage/src/knowledge-repository.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/** Small enough that a history of a few rows reaches it. */
const EXAMINED = 5;
vi.mock("../../packages/storage/src/query/examined-rows.js", () => ({ EXAMINED_ROW_LIMIT: 5 }));

const HISTORIES = Number(process.env.WEB_LIST_HISTORIES ?? 60);
const SEED = Number(process.env.WEB_LIST_SEED ?? 1);
const instant = (minute: number) => new Date(Date.UTC(2026, 0, 1) + minute * 60_000).toISOString();

const store = new WorkIntelligenceStore(":memory:");
const db = (store as unknown as { db: DatabaseSync }).db;
afterAll(() => store.close());

type Row = Record<string, string | number | null>;
const all = (sql: string, ...parameters: SQLInputValue[]) => db.prepare(sql).all(...parameters) as Row[];
const run = (sql: string, ...parameters: SQLInputValue[]) => db.prepare(sql).run(...parameters);

const projectOf = (row: Row) => ({
  id: row.id as string,
  name: row.name as string,
  rootPath: row.root_path as string,
  status: row.status as "tracked",
  createdAt: "",
  updatedAt: "",
});
const knowledgeList = new KnowledgeRepository(db, (row) => ({ id: row.id }) as never, undefined, {
  listTrackedProjects: () => all("SELECT * FROM projects WHERE status = 'tracked' ORDER BY name").map(projectOf),
  checkProjectRoot: () => ({ allowed: false }) as never,
  checkProjectById: (id: string) => {
    const [row] = all("SELECT * FROM projects WHERE id = ?", id);
    return row?.status === "tracked"
      ? { allowed: true, projectStatus: "tracked", canonicalRoot: row.root_path as string, project: projectOf(row) }
      : ({ allowed: false, projectStatus: row?.status ?? "untracked" } as never);
  },
  inDoubt: () => ({ items: [], unchecked: 0 }),
});

function mulberry(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface TrueRow {
  id: string;
  key: CursorValue[];
  /** False for a row the read examines and drops. */
  listed: boolean;
}
type Order = readonly ("asc" | "desc")[];
const ITEM_ORDER: Order = ["desc", "desc", "asc", "asc"];
const KNOWLEDGE_ORDER: Order = ["desc", "desc"];
function compare(order: Order, a: readonly CursorValue[], b: readonly CursorValue[]): number {
  for (const [index, direction] of order.entries()) {
    if (a[index] === b[index]) continue;
    return a[index]! < b[index]! === (direction === "asc") ? -1 : 1;
  }
  return 0;
}

interface ItemFilter {
  projectId?: string;
  status: "pending" | "completed" | "not_needed";
  closedBy?: ("user" | "later_session" | "source_session")[];
  sourceSessionId?: string;
  from?: string;
  to?: string;
}
/** Everything read into memory, then filtered and sorted: no condition, index or trigger of the read is used. */
function trueItems(filter: ItemFilter): TrueRow[] {
  const tracked = new Set(
    all("SELECT id, status FROM projects").flatMap((p) => (p.status === "tracked" ? [p.id] : [])),
  );
  const sessions = new Map(all("SELECT * FROM sessions").map((row) => [row.id, row]));
  const events = all("SELECT * FROM outstanding_item_events");
  return all("SELECT * FROM outstanding_items")
    .flatMap((item) => {
      const session = sessions.get(item.source_session_id!);
      if (!session || session.voided_at !== null || session.project_id !== item.project_id) return [];
      if (!tracked.has(item.project_id) || (filter.projectId && item.project_id !== filter.projectId)) return [];
      if (item.status !== filter.status) return [];
      if (filter.sourceSessionId && item.source_session_id !== filter.sourceSessionId) return [];
      const day = (session.completed_at as string).slice(0, 10);
      if ((filter.from && day < filter.from) || (filter.to && day > filter.to)) return [];
      const [last] = events
        .filter((event) => event.item_id === item.id && event.to_status === item.status)
        .sort((a, b) => (a.created_at! < b.created_at! || (a.created_at === b.created_at && a.id! < b.id!) ? 1 : -1));
      const closer =
        item.status === "pending" || !last
          ? undefined
          : last.source !== "agent"
            ? "user"
            : last.actor_session_id === item.source_session_id && last.to_status === "not_needed"
              ? "source_session"
              : "later_session";
      return [
        {
          id: item.id as string,
          key: [session.completed_at!, session.walk_seq!, item.position!, item.walk_seq!],
          listed: !filter.closedBy || (closer !== undefined && filter.closedBy.includes(closer)),
        },
      ];
    })
    .sort((a, b) => compare(ITEM_ORDER, a.key, b.key));
}

interface KnowledgeFilter {
  projectId?: string;
  status: "active" | "archived";
  kind?: "pattern" | "gotcha";
  q?: string;
}
function trueKnowledge(filter: KnowledgeFilter): TrueRow[] {
  const tracked = new Set(
    all("SELECT id, status FROM projects").flatMap((p) => (p.status === "tracked" ? [p.id] : [])),
  );
  return all("SELECT * FROM knowledge")
    .filter(
      (row) =>
        tracked.has(row.project_id) &&
        (!filter.projectId || row.project_id === filter.projectId) &&
        row.status === filter.status,
    )
    .map((row) => ({
      id: row.id as string,
      key: [row.updated_at!, row.walk_seq!],
      listed:
        (!filter.kind || row.kind === filter.kind) &&
        (filter.q ?? "").split(" ").every((word) =>
          [row.title, row.body, row.tags_json, row.references_json, row.applies_to_json].some((text) =>
            String(text ?? "")
              .toLowerCase()
              .includes(word),
          ),
        ),
    }))
    .sort((a, b) => compare(KNOWLEDGE_ORDER, a.key, b.key));
}

interface Page {
  ids: string[];
  completeness: Completeness;
  total?: number;
  totalAtLeast?: true;
}

/**
 * The page is what the facts at its time hold between its two cursors: page = { r listed | from < key(r) <= next }, all
 * the rest when it is complete. It ends for its stated reason, and its total is the facts' own count or a floor of it.
 */
function check(
  page: Page,
  from: CursorValue[] | undefined,
  rows: TrueRow[],
  order: Order,
  limit: number,
  /** Whether the page has a condition its index does not hold. */
  tested: boolean,
  shape: keyof typeof KEYSET_CURSOR_SHAPES,
): CursorValue[] | undefined {
  const after = rows.filter((row) => !from || compare(order, row.key, from) > 0);
  let next: CursorValue[] | undefined;
  if (page.completeness.state === "partial" && "nextCursor" in page.completeness) {
    const decoded = decodeCursor(page.completeness.nextCursor!, KEYSET_CURSOR_SHAPES[shape]);
    if (typeof decoded === "string") throw new Error(decoded);
    next = [...decoded.values];
    if (from) expect(compare(order, next, from)).toBeGreaterThan(0);
  } else expect(page.completeness.state).toBe("complete");
  const passed = after.filter((row) => !next || compare(order, row.key, next) <= 0);
  expect(page.ids).toEqual(passed.filter((row) => row.listed).map((row) => row.id));
  expect(page.ids.length).toBeLessThanOrEqual(limit);
  if (tested) expect(passed.length).toBeLessThanOrEqual(EXAMINED);
  if (next) {
    expect(after.length).toBeGreaterThan(passed.length);
    if (page.completeness.state === "partial" && page.completeness.reason === "work_budget")
      expect(passed.length).toBe(EXAMINED);
    else expect(page.ids.length).toBe(limit);
  }
  if (from) expect(page.total).toBeUndefined();
  else {
    const total = rows.filter((row) => row.listed).length;
    if (page.totalAtLeast) {
      expect(rows.length).toBeGreaterThan(EXAMINED);
      expect(page.total).toBeLessThanOrEqual(total);
      if (!tested) expect(page.total).toBe(EXAMINED);
    } else {
      expect(rows.length).toBeLessThanOrEqual(EXAMINED);
      expect(page.total).toBe(total);
    }
  }
  return next;
}

class History {
  private readonly random: () => number;
  private n = 0;
  public constructor(seed: number) {
    this.random = mulberry(seed);
    db.exec("DELETE FROM projects");
    const [projects, sessions, knowledge] = [3, 16, 36].map((most) => Math.floor(this.random() * most));
    for (let i = 0; i <= projects!; i += 1) this.project();
    for (let i = 0; i < sessions!; i += 1) this.session(this.pick(this.projects()));
    for (let i = 0; i < knowledge!; i += 1) this.knowledge(this.pick(this.projects()));
  }
  public pick = <T>(values: readonly T[]): T => values[Math.floor(this.random() * values.length)]!;
  public chance = (p: number) => this.random() < p;
  public limit = () => 1 + Math.floor(this.random() * 4);
  /** Few distinct instants over three days, so many rows share one. */
  private time = () => instant(Math.floor(this.random() * 3) * 1440 + Math.floor(this.random() * 2));
  private projects = () => all("SELECT id FROM projects").map((row) => row.id as string);
  private one(table: string): Row | undefined {
    const rows = all(`SELECT * FROM ${table} ORDER BY rowid`);
    return rows.length ? this.pick(rows) : undefined;
  }
  private project() {
    const id = randomUUID();
    this.n += 1;
    run(
      "INSERT INTO projects (id,name,root_path,status,created_at,updated_at) VALUES (?,?,?,'tracked',?,?)",
      id,
      `P${this.n}`,
      `/p/${id}`,
      instant(0),
      instant(0),
    );
  }
  private session(projectId: string) {
    const id = randomUUID();
    run(
      `INSERT INTO sessions (id,project_id,idempotency_key,title,summary,status,completed_at,created_at)
       VALUES (?,?,?,'t','s','finalized',?,?)`,
      id,
      projectId,
      id,
      this.time(),
      instant(0),
    );
    const items = Math.floor(this.random() * 5);
    for (let i = 0; i < items; i += 1) this.item(id, projectId, i);
  }
  private item(sessionId: string, projectId: string, position: number, retired = false) {
    const id = randomUUID();
    run(
      `INSERT INTO outstanding_items (id,source_session_id,project_id,position,text,status,created_at,updated_at,retired_at)
       VALUES (?,?,?,?,'i','pending',?,?,?)`,
      id,
      sessionId,
      projectId,
      position,
      instant(0),
      instant(0),
      retired ? instant(0) : null,
    );
    if (retired || this.chance(0.4)) this.turn(id, this.pick(["completed", "not_needed"]));
  }
  private turn(id: string, status: string) {
    const [item] = all("SELECT * FROM outstanding_items WHERE id = ?", id);
    run("UPDATE outstanding_items SET status = ? WHERE id = ?", status, id);
    run(
      `INSERT INTO outstanding_item_events (id,item_id,project_id,from_status,to_status,source,actor_session_id,created_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      randomUUID(),
      id,
      item!.project_id!,
      item!.status!,
      status,
      this.pick(["agent", "web"]),
      this.chance(0.5) ? item!.source_session_id! : null,
      this.time(),
    );
  }
  private knowledge(projectId: string) {
    const id = randomUUID();
    run(
      `INSERT INTO knowledge (id,project_id,idempotency_key,kind,title,body,status,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      id,
      projectId,
      id,
      this.pick(["pattern", "pattern", "gotcha"]),
      this.pick(["Alpha", "beta"]),
      this.pick(["gamma 100%", "delta"]),
      this.pick(["active", "active", "archived"]),
      instant(0),
      this.time(),
    );
  }
  public step() {
    const session = this.one("sessions");
    const item = this.one("outstanding_items");
    const known = this.one("knowledge");
    const project = this.pick(this.projects());
    const steps: Array<() => void> = [
      () => this.session(project),
      () => this.knowledge(project),
      () => run("UPDATE projects SET status = ? WHERE id = ?", this.pick(["tracked", "tracked", "paused"]), project),
      () => session && run("UPDATE sessions SET completed_at = ? WHERE id = ?", this.time(), session.id!),
      () =>
        session &&
        run("UPDATE sessions SET voided_at = ? WHERE id = ?", session.voided_at ? null : instant(9), session.id!),
      () => session && this.chance(0.4) && run("DELETE FROM sessions WHERE id = ?", session.id!),
      () => session && this.item(session.id as string, session.project_id as string, 0, true),
      () => item && this.turn(item.id as string, this.pick(["pending", "completed", "not_needed"])),
      () => item && run("DELETE FROM outstanding_items WHERE id = ?", item.id!),
      () => known && run("UPDATE knowledge SET updated_at = ? WHERE id = ?", this.time(), known.id!),
      () => known && run("UPDATE knowledge SET status = ? WHERE id = ?", this.pick(["active", "archived"]), known.id!),
      () => known && run("DELETE FROM knowledge WHERE id = ?", known.id!),
      () => {
        // As an import or an archive restore writes: rows of a chosen time and state in one transaction.
        db.exec("BEGIN");
        this.session(project);
        this.session(project);
        db.exec("COMMIT");
      },
    ];
    this.pick(steps)();
  }
  public itemFilter(): ItemFilter {
    const session = this.one("sessions");
    const status = this.pick(["pending", "pending", "completed", "not_needed"] as const);
    const source = session && this.chance(0.1) ? (session.id as string) : undefined;
    const tracked = all("SELECT id FROM projects WHERE status = 'tracked'").map((row) => row.id as string);
    return {
      status,
      ...(tracked.length && !source && this.chance(0.5) ? { projectId: this.pick(tracked) } : {}),
      ...(source ? { sourceSessionId: source } : {}),
      ...(status !== "pending" && this.chance(0.6)
        ? { closedBy: this.pick([["user"], ["later_session"], ["user", "source_session"]] as const).slice() }
        : {}),
      ...(this.chance(0.2) ? { from: "2026-01-02" } : {}),
      ...(this.chance(0.2) ? { to: "2026-01-02" } : {}),
    };
  }
  public knowledgeFilter(): KnowledgeFilter {
    const tracked = all("SELECT id FROM projects WHERE status = 'tracked'").map((row) => row.id as string);
    return {
      status: this.pick(["active", "active", "archived"] as const),
      ...(tracked.length && this.chance(0.5) ? { projectId: this.pick(tracked) } : {}),
      ...(this.chance(0.3) ? { kind: this.pick(["pattern", "gotcha"] as const) } : {}),
      ...(this.chance(0.4) ? { q: this.pick(["alpha", "100%", "beta delta"]) } : {}),
    };
  }
}

const derived = () => all("SELECT * FROM item_sessions ORDER BY session_id, status").map((row) => ({ ...row }));
const derivedTruth = () => {
  const rows = new Map<string, Row>();
  const items = all("SELECT * FROM outstanding_items");
  for (const s of all("SELECT * FROM sessions WHERE voided_at IS NULL"))
    for (const i of items)
      if (i.source_session_id === s.id && i.project_id === s.project_id)
        rows.set(`${s.id} ${i.status}`, {
          session_id: s.id!,
          status: i.status!,
          project_id: s.project_id!,
          completed_at: s.completed_at!,
          walk_seq: s.walk_seq!,
        });
  return [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
};

const seen = { pages: 0, skippedPages: 0, atLeast: 0, moved: 0 };

function walkItems(history: History, writes: boolean) {
  const filter = history.itemFilter();
  const limit = history.limit();
  let cursor: string | undefined;
  let from: CursorValue[] | undefined;
  for (;;) {
    const answer = store.walkOutstandingItems({ ...filter, order: "session", limit, cursor, timeZone: "UTC" });
    if (answer.outcome !== "outstanding_items") {
      // The project was paused or the source Session deleted between two pages.
      expect(["skipped", "not_found"]).toContain(answer.outcome);
      return;
    }
    const page = { ...answer, ids: answer.items.map((item) => item.id) };
    from = check(page, from, trueItems(filter), ITEM_ORDER, limit, Boolean(filter.closedBy), "outstandingList");
    note(page);
    if (!from) return;
    cursor = (answer.completeness as { nextCursor: string }).nextCursor;
    if (writes && history.chance(0.6)) writeBetween(history);
  }
}
function walkKnowledge(history: History, writes: boolean) {
  const filter = history.knowledgeFilter();
  const limit = history.limit();
  let cursor: string | undefined;
  let from: CursorValue[] | undefined;
  for (;;) {
    const answer = knowledgeList.searchCompactByCursor({ ...filter, limit, cursor, withTotal: true });
    if (answer.outcome !== "knowledge") {
      expect(answer.outcome).toBe("skipped");
      return;
    }
    const page = { ...answer, ids: answer.items.map((item) => item.id) };
    from = check(
      page,
      from,
      trueKnowledge(filter),
      KNOWLEDGE_ORDER,
      limit,
      Boolean(filter.kind || filter.q),
      "knowledgeList",
    );
    note(page);
    if (!from) return;
    cursor = (answer.completeness as { nextCursor: string }).nextCursor;
    if (writes && history.chance(0.6)) writeBetween(history);
  }
}
function writeBetween(history: History) {
  history.step();
  seen.moved += 1;
}
function note(page: Page) {
  seen.pages += 1;
  if (page.completeness.state === "partial" && page.completeness.reason === "work_budget") seen.skippedPages += 1;
  if (page.totalAtLeast) seen.atLeast += 1;
}

describe("the two lists by cursor against everything read and sliced", () => {
  it(`holds page by page over ${HISTORIES} random histories`, () => {
    for (let n = 0; n < HISTORIES; n += 1) {
      const seed = SEED * 1_000_000 + n;
      try {
        const history = new History(seed);
        for (let round = 0; round < 3; round += 1) {
          for (let i = 0; i < 4; i += 1) history.step();
          expect(derived()).toEqual(derivedTruth());
          walkItems(history, round > 0);
          walkKnowledge(history, round > 0);
        }
      } catch (error) {
        throw new Error(`seed ${seed}: ${(error as Error).message}`, { cause: error });
      }
    }
    process.stdout.write(`${JSON.stringify({ histories: HISTORIES, ...seen })}\n`);
    expect(seen.skippedPages).toBeGreaterThan(0);
    expect(seen.atLeast).toBeGreaterThan(0);
  }, 600_000);

  it("keeps the derived rows through the services: void, restore, permanent delete and import", () => {
    db.exec("DELETE FROM projects");
    const root = mkdtempSync(join(tmpdir(), "wi-web-list-"));
    try {
      const project = store.addProject("P", root);
      store.updateProject(project.id, { status: "tracked" });
      const ids = [0, 1, 2].map((n) => {
        const saved = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `s${n}`,
          title: "t",
          summary: "s",
          completedAt: instant(n),
          workSummary: { outcomes: ["o"], scope: ["src"], decisions: [], verification: ["v"], nextSteps: ["a", "b"] },
        });
        if (saved.outcome !== "finalized") throw new Error(saved.outcome);
        return saved.session.id;
      });
      const same = (rows: number) => {
        expect(derived()).toEqual(derivedTruth());
        expect(derived()).toHaveLength(rows);
      };
      same(3);
      store.setSessionVoid({ sessionId: ids[0]!, voided: true, reason: "r" });
      same(2);
      store.setSessionVoid({ sessionId: ids[0]!, voided: false });
      same(3);
      const bundle = store.exportProjectData({ type: "project", projectId: project.id });
      store.setSessionVoid({ sessionId: ids[1]!, voided: true, reason: "r" });
      // The statement of a permanent delete, whose service first copies a database file this store does not have.
      run("DELETE FROM sessions WHERE id = ?", ids[1]!);
      same(2);
      db.exec("DELETE FROM projects");
      same(0);
      store.importProjectData({ bundle });
      same(3);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("refuses a cursor of another filter, project, order or list", () => {
    db.exec("DELETE FROM projects");
    const history = new History(7);
    for (let i = 0; i < 40; i += 1) history.step();
    const first = store.walkOutstandingItems({ order: "session", limit: 1 });
    if (first.outcome !== "outstanding_items") throw new Error(first.outcome);
    const { nextCursor: cursor } = first.completeness as { nextCursor: string };
    expect(cursor).toBeTypeOf("string");
    const [project] = all("SELECT id FROM projects WHERE status = 'tracked'");
    for (const changed of [
      { status: "completed" as const },
      { projectId: project!.id as string },
      { from: "2026-01-01" },
      { order: "arrival" as const },
    ])
      expect(store.walkOutstandingItems({ order: "session", limit: 1, cursor, ...changed })).toEqual({
        outcome: "invalid_cursor",
        reason: "other_query",
      });
    run("UPDATE sessions SET voided_at = NULL");
    run("UPDATE projects SET status = 'tracked'");
    run("UPDATE outstanding_items SET status = 'completed'");
    run(`INSERT INTO outstanding_item_events (id,item_id,project_id,from_status,to_status,source,created_at)
         SELECT 'e'||id, id, project_id, 'pending', 'completed', 'web', '2026-02-01T00:00:00.000Z' FROM outstanding_items`);
    const closed = store.walkOutstandingItems({ order: "session", limit: 1, status: "completed", closedBy: ["user"] });
    const closedCursor = (closed as { completeness: { nextCursor: string } }).completeness.nextCursor;
    expect(closedCursor).toBeTypeOf("string");
    expect(
      store.walkOutstandingItems({
        order: "session",
        limit: 1,
        status: "completed",
        closedBy: ["later_session"],
        cursor: closedCursor,
      }),
    ).toEqual({ outcome: "invalid_cursor", reason: "other_query" });
    expect(knowledgeList.searchCompactByCursor({ cursor })).toEqual({
      outcome: "invalid_cursor",
      reason: "other_query",
    });
  });

  it("reads a page at the same cost however deep it is", () => {
    db.exec("DELETE FROM projects");
    run(
      "INSERT INTO projects (id,name,root_path,status,created_at,updated_at) VALUES ('p','P','/p','tracked','2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')",
    );
    db.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 1000)
      INSERT INTO sessions (id,project_id,idempotency_key,title,summary,status,completed_at,created_at)
      SELECT 's'||i,'p','s'||i,'t','s','finalized','2026-01-01T00:00:00.'||printf('%03d', i/4)||'Z','2026-01-01T00:00:00.000Z' FROM n;
      INSERT INTO outstanding_items (id,source_session_id,project_id,position,text,status,created_at,updated_at)
      SELECT 'i'||s.id||p.value, s.id, 'p', p.value, 'i', 'pending', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z' FROM sessions s, json_each('[0,1]') p;`);
    const steps: number[] = [];
    let cursor: string | undefined;
    do {
      const { value: result, totals } = withReadProbe(db, () =>
        store.walkOutstandingItems({ projectId: "p", order: "session", limit: 50, cursor }),
      );
      if (result.outcome !== "outstanding_items") throw new Error(result.outcome);
      if (cursor) steps.push(totals.vmSteps!);
      cursor = "nextCursor" in result.completeness ? result.completeness.nextCursor : undefined;
    } while (cursor);
    expect(steps.length).toBe(39);
    expect(Math.max(...steps)).toBeLessThan(Math.min(...steps.slice(0, -1)) * 1.1);
  });
});
