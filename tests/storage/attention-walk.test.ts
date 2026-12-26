import { randomUUID } from "node:crypto";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { afterAll, describe, expect, it } from "vitest";
import { ATTENTION_KINDS, type AttentionKind } from "../../packages/core/src/index.js";
import { isSeen, seenRevisionOf, type ReminderFacts } from "../../packages/storage/src/attention-facts.js";
import {
  AttentionWalk,
  STREAMS,
  type PutAwayCursor,
  type WalkCursor,
  type WalkQuery,
  type WalkRow,
} from "../../packages/storage/src/attention-walk.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const HISTORIES = Number(process.env.ATTENTION_HISTORIES ?? 60);
const SEED = Number(process.env.ATTENTION_SEED ?? 1);
const BASE = Date.UTC(2026, 0, 1);
const instant = (minute: number) => new Date(BASE + minute * 60_000).toISOString();

const store = new WorkIntelligenceStore(":memory:");
const db = (store as unknown as { db: DatabaseSync }).db;
afterAll(() => store.close());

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

type Row = Record<string, string | number | null>;
const all = (sql: string, ...parameters: SQLInputValue[]) => db.prepare(sql).all(...parameters) as Row[];
const run = (sql: string, ...parameters: SQLInputValue[]) => db.prepare(sql).run(...parameters);

interface TrueRow {
  id: string;
  kind: AttentionKind;
  priority: number;
  at: string;
  seq: number;
  sub: number;
  projectId: string | null;
  sourceId: string;
  facts: ReminderFacts;
}
const PRIORITY: Record<string, number> = {
  failed: 0,
  review: 0,
  pending: 1,
  stale: 2,
  requested: 3,
  new_data: 4,
  missing: 4,
  open: 5,
  processing: 6,
};
const knowledgeFactsOf = (id: string): ReminderFacts => {
  const [w] = all("SELECT reason, at FROM knowledge_waiting WHERE knowledge_id = ?", id);
  return { own: [id], related: [`${w!.reason}:${w!.at}`] };
};
const pageFactsOf = (id: string): ReminderFacts => {
  const [w] = all("SELECT reason, at FROM page_waiting WHERE page_id = ?", id);
  return { own: [id], related: [`${w!.reason}:${w!.at}`] };
};

/** Everything read into memory, then filtered and sorted: no SQL condition, index or trigger of the walk is used. */
function truth(): TrueRow[] {
  const tracked = new Set(all("SELECT id FROM projects WHERE status = 'tracked'").map(({ id }) => id));
  const sessions = new Map(all("SELECT * FROM sessions").map((row) => [row.id, row]));
  const rows: TrueRow[] = [];
  const add = (
    kind: AttentionKind,
    reason: string,
    row: { at: string; seq: number; sub?: number; projectId: string | null; sourceId: string; facts: ReminderFacts },
  ) =>
    rows.push({
      id: JSON.stringify([kind, row.projectId, row.sourceId]),
      kind,
      priority: PRIORITY[reason]!,
      sub: 0,
      ...row,
    });
  const live = (id: unknown) => {
    const session = sessions.get(id as string);
    return session && session.voided_at === null && tracked.has(session.project_id!) ? session : undefined;
  };
  for (const kind of ["synthesis", "backfill"] as const) {
    const requests = all(
      `SELECT * FROM ${kind === "synthesis" ? "report_synthesis_requests" : "metadata_backfill_requests"}`,
    );
    const columns =
      kind === "synthesis" ? ["project_id", "period", "range_from", "range_to"] : ["project_id", "scope_type"];
    for (const r of requests) {
      if (!["pending", "processing", "failed"].includes(r.status as string)) continue;
      if (r.project_id !== null && !tracked.has(r.project_id!)) continue;
      const answered = requests.some(
        (b) =>
          columns.every((column) => b[column] === r[column]) &&
          (kind === "backfill" || r.calendar_key === null || r.calendar_key === b.calendar_key) &&
          (b.requested_at! > r.requested_at! || (b.requested_at === r.requested_at && b.id! > r.id!)),
      );
      const sources = JSON.parse(r.source_session_ids_json as string) as string[];
      if (
        answered ||
        !sources.every((id) => live(id) && (r.project_id === null || live(id)!.project_id === r.project_id))
      )
        continue;
      add(kind, r.status as string, {
        at: r.requested_at as string,
        seq: r.walk_seq as number,
        projectId: r.project_id as string | null,
        sourceId: r.id as string,
        facts: { own: [r.status], related: [] },
      });
    }
  }
  for (const d of all("SELECT * FROM session_decisions")) {
    const session = live(d.session_id);
    if (!session || d.origin !== "agent_autonomous" || d.review_status !== "pending" || d.retired_at !== null) continue;
    add("decision", "pending", {
      at: session.completed_at as string,
      seq: session.walk_seq as number,
      sub: d.position as number,
      projectId: d.project_id as string,
      sourceId: d.id as string,
      facts: { own: [], related: [] },
    });
  }
  const reopened = new Map<unknown, string>();
  for (const e of all("SELECT * FROM outstanding_item_events"))
    if (e.to_status === "pending" && e.from_status !== null && String(e.created_at) > (reopened.get(e.item_id) ?? ""))
      reopened.set(e.item_id, String(e.created_at));
  const counted = (kind: "outstanding" | "metadata", records: Array<{ session: Row; record: string }>) => {
    for (const project of new Set(records.map(({ session }) => session.project_id))) {
      const own = records.filter(({ session }) => session.project_id === project);
      const newest = own
        .map(({ session }) => session)
        .sort((a, b) =>
          a.completed_at === b.completed_at
            ? Number(b.walk_seq) - Number(a.walk_seq)
            : a.completed_at! > b.completed_at!
              ? -1
              : 1,
        )[0]!;
      add(kind, kind === "outstanding" ? "open" : "missing", {
        at: newest.completed_at as string,
        seq: newest.walk_seq as number,
        projectId: project as string,
        sourceId: project as string,
        facts: { own: [], related: own.map(({ record }) => record) },
      });
    }
  };
  counted(
    "outstanding",
    all("SELECT * FROM outstanding_items").flatMap((i) => {
      const session = live(i.source_session_id);
      return session && i.status === "pending" ? [{ session, record: `${i.id}@${reopened.get(i.id) ?? ""}` }] : [];
    }),
  );
  counted(
    "metadata",
    [...sessions.keys()].flatMap((id) => {
      const session = live(id);
      return session && (session.changed_files_confirmed === 0 || session.verification_json === null)
        ? [{ session, record: String(id) }]
        : [];
    }),
  );
  for (const w of all("SELECT * FROM knowledge_waiting"))
    if (tracked.has(w.project_id!))
      add("knowledge", w.reason as string, {
        at: w.at as string,
        seq: w.walk_seq as number,
        projectId: w.project_id as string,
        sourceId: w.knowledge_id as string,
        facts: knowledgeFactsOf(w.knowledge_id as string),
      });
  for (const w of all("SELECT * FROM page_waiting"))
    if (tracked.has(w.project_id!))
      add("knowledge_page", w.reason as string, {
        at: w.at as string,
        seq: w.walk_seq as number,
        projectId: w.project_id as string,
        sourceId: w.page_id as string,
        facts: pageFactsOf(w.page_id as string),
      });
  return rows.sort(
    (a, b) =>
      a.priority - b.priority ||
      (a.at === b.at ? 0 : a.at > b.at ? -1 : 1) ||
      ATTENTION_KINDS.indexOf(a.kind) - ATTENTION_KINDS.indexOf(b.kind) ||
      b.seq - a.seq ||
      a.sub - b.sub,
  );
}

const choices = () =>
  new Map(
    all("SELECT * FROM attention_preferences").map((c) => [JSON.stringify([c.kind, c.project_id, c.source_id]), c]),
  );
const isPutAway = (row: TrueRow, stored: Row | undefined, now: string) =>
  stored !== undefined &&
  (stored.state === "hidden" || (stored.state === "snoozed" && String(stored.snoozed_until) > now)) &&
  isSeen(stored.source_revision as string, row.facts);

const idOf = (row: WalkRow) => JSON.stringify([row.kind, row.projectId, row.sourceId]);
const factsBy = (read: (id: string) => ReminderFacts) => (rows: readonly WalkRow[]) =>
  new Map(rows.map((row) => [row.sourceId, read(row.sourceId)]));
const walkWith = (scan = 5_000) =>
  new AttentionWalk(
    db,
    { knowledgeFacts: factsBy(knowledgeFactsOf), pageFacts: factsBy(pageFactsOf) },
    { scan, total: 100 },
  );

function walkAll(walk: AttentionWalk, query: WalkQuery, between?: () => void) {
  const items: WalkRow[] = [];
  let cursor: WalkCursor | undefined;
  let total: { value: number; exact: boolean } | undefined;
  for (let page = 0; page < 10_000; page += 1) {
    const result = walk.page(query, cursor);
    expect(result.items.length).toBeLessThanOrEqual(query.limit ?? 20);
    items.push(...result.items);
    total ??= result.total;
    if (!result.nextCursor) return { items, total: total!, groups: result.groups };
    cursor = result.nextCursor;
    between?.();
  }
  throw new Error("The walk does not end.");
}
function putAwayAll(walk: AttentionWalk, query: WalkQuery) {
  const items: WalkRow[] = [];
  let cursor: PutAwayCursor | undefined;
  for (;;) {
    const result = walk.putAway(query, cursor);
    items.push(...result.items);
    if (!result.nextCursor) return items;
    cursor = result.nextCursor;
  }
}

class World {
  public now = 1_000;
  private n = 0;
  public constructor(public readonly random: () => number) {}
  public pick<T>(values: readonly T[]): T {
    return values[Math.floor(this.random() * values.length)]!;
  }
  /** Few distinct instants, so many rows share one. */
  public time = () => instant(Math.floor(this.random() * 6));
  public one = (sql: string) => {
    const rows = all(sql);
    return rows.length ? this.pick(rows) : undefined;
  };
  public project(status = "tracked") {
    this.n += 1;
    const id = randomUUID();
    run(
      "INSERT INTO projects (id,name,root_path,status,created_at,updated_at) VALUES (?,?,?,?,?,?)",
      id,
      `P${this.n}`,
      `/p/${id}`,
      status,
      instant(0),
      instant(0),
    );
    return id;
  }
  public session(
    projectId: string,
    options: { at?: string; decisions?: number; items?: number; missing?: boolean } = {},
  ) {
    const id = randomUUID();
    const missing = options.missing ?? this.random() < 0.3;
    run(
      `INSERT INTO sessions (id,project_id,idempotency_key,title,summary,status,completed_at,created_at,changed_files_confirmed,verification_json)
       VALUES (?,?,?,'t','s','finalized',?,?,?,?)`,
      id,
      projectId,
      id,
      options.at ?? this.time(),
      instant(0),
      missing ? 0 : 1,
      missing && this.random() < 0.5 ? null : "{}",
    );
    for (let i = 0; i < (options.decisions ?? Math.floor(this.random() * 4)); i += 1)
      run(
        "INSERT INTO session_decisions (id,session_id,project_id,position,text,origin,review_status) VALUES (?,?,?,?,'d',?,?)",
        randomUUID(),
        id,
        projectId,
        i,
        options.decisions === undefined
          ? this.pick(["agent_autonomous", "agent_autonomous", "user_requested"])
          : "agent_autonomous",
        options.decisions === undefined ? this.pick(["pending", "pending", "confirmed"]) : "pending",
      );
    for (let i = 0; i < (options.items ?? Math.floor(this.random() * 3)); i += 1)
      run(
        "INSERT INTO outstanding_items (id,source_session_id,project_id,position,text,status,created_at,updated_at) VALUES (?,?,?,?,'i','pending',?,?)",
        randomUUID(),
        id,
        projectId,
        i,
        instant(0),
        instant(0),
      );
    return id;
  }
  public request(kind: "synthesis" | "backfill", projectId: string | null, status: string, at = this.time()) {
    const id = randomUUID();
    const sources = JSON.stringify(
      all(
        `SELECT id FROM sessions WHERE ? IS NULL OR project_id = ? ORDER BY id LIMIT ${Math.floor(this.random() * 3)}`,
        projectId,
        projectId,
      ).map((row) => row.id),
    );
    const scope = projectId ? "project" : this.pick(["all", "all", "project"]);
    if (kind === "synthesis") {
      const calendar =
        status === "pending" || status === "processing" ? this.pick(["c1", "c2"]) : this.pick(["c1", null]);
      run(
        `INSERT INTO report_synthesis_requests (id,idempotency_key,scope_type,project_id,period,range_from,range_to,status,requested_at,source_session_ids_json,calendar_json,calendar_key)
         VALUES (?,?,?,?,'day',?,?,?,?,?,?,?)`,
        id,
        id,
        scope,
        projectId,
        this.pick(["2026-01-01", "2026-01-02"]),
        "2026-01-02",
        status,
        at,
        sources,
        calendar && "{}",
        calendar,
      );
    } else {
      if (
        ["pending", "processing"].includes(status) &&
        all(
          "SELECT 1 FROM metadata_backfill_requests WHERE project_id IS ? AND status IN ('pending','processing')",
          projectId,
        ).length
      )
        return;
      run(
        `INSERT INTO metadata_backfill_requests (id,idempotency_key,scope_type,project_id,status,requested_at,source_session_ids_json)
         VALUES (?,?,?,?,?,?,?)`,
        id,
        id,
        scope,
        projectId,
        status,
        at,
        sources,
      );
    }
  }
  public knowledge(projectId: string) {
    const id = randomUUID();
    run(
      `INSERT INTO knowledge (id,project_id,idempotency_key,kind,title,body,status,created_at,updated_at)
       VALUES (?,?,?,'pattern','k','b','active',?,?)`,
      id,
      projectId,
      id,
      this.time(),
      this.time(),
    );
    return id;
  }
  /** What card 5 keeps: a row <=> active and in doubt, with one reason. */
  public waits(id: string, at: string | null) {
    run("DELETE FROM knowledge_waiting WHERE knowledge_id = ?", id);
    if (at)
      run(
        `INSERT INTO knowledge_waiting SELECT id, project_id, ?, ?, walk_seq FROM knowledge
         WHERE id = ? AND status = 'active'`,
        this.pick(["review", "stale"]),
        at,
        id,
      );
  }
  public choose(
    row: TrueRow,
    state: "hidden" | "snoozed" | "visible",
    at: string,
    until = this.now + this.pick([-5, 0, 1, 40]),
  ) {
    if (!row.projectId) return;
    const seen = this.random() < 0.85 ? seenRevisionOf(row.facts) : seenRevisionOf({ own: ["other"], related: [] });
    run(
      `INSERT INTO attention_preferences (id,project_id,kind,source_id,source_revision,state,snoozed_until,revision,updated_at)
       VALUES (?,?,?,?,?,?,?,1,?) ON CONFLICT(project_id,kind,source_id) DO UPDATE SET source_revision=excluded.source_revision,
         state=excluded.state,snoozed_until=excluded.snoozed_until,revision=revision+1,updated_at=excluded.updated_at`,
      randomUUID(),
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
    const projects = all("SELECT id FROM projects").map((row) => row.id as string);
    const project = this.pick(projects);
    const session = this.one("SELECT id, voided_at FROM sessions");
    const knowledge = this.one("SELECT id FROM knowledge");
    const item = this.one("SELECT * FROM outstanding_items");
    const decision = this.one("SELECT * FROM session_decisions");
    const action = Math.floor(this.random() * 20);
    if (action <= 3) this.session(project);
    else if (action === 4)
      this.request(
        "synthesis",
        this.pick([null, ...projects]),
        this.pick(["pending", "processing", "failed", "failed", "completed", "cancelled"]),
      );
    else if (action === 5)
      this.request(
        "backfill",
        this.pick([null, ...projects]),
        this.pick(["pending", "processing", "failed", "failed", "completed"]),
      );
    else if (action === 6) {
      const id = this.knowledge(project);
      if (this.random() < 0.7) this.waits(id, this.time());
    } else if (action === 7)
      run(
        "INSERT INTO page_waiting (page_id,walk_seq,project_id,reason,at) VALUES (?,(SELECT count(*) FROM page_waiting),?,?,?)",
        randomUUID(),
        project,
        this.pick(["review", "requested", "new_data"]),
        this.time(),
      );
    else if (action === 8 && session)
      run("UPDATE sessions SET voided_at = ? WHERE id = ?", session.voided_at ? null : instant(9), session.id!);
    else if (action === 9 && session)
      run("UPDATE sessions SET completed_at = ? WHERE id = ?", this.time(), session.id!);
    else if (action === 10 && session && this.random() < 0.4) run("DELETE FROM sessions WHERE id = ?", session.id!);
    else if (action === 11 && decision) {
      if (this.random() < 0.2)
        run("UPDATE session_decisions SET retired_at = ? WHERE id = ?", this.pick([null, instant(9)]), decision.id!);
      else if (this.random() < 0.1) run("DELETE FROM session_decisions WHERE id = ?", decision.id!);
      else
        run(
          "UPDATE session_decisions SET review_status = ? WHERE id = ?",
          this.pick(["pending", "confirmed", "rejected"]),
          decision.id!,
        );
    } else if (action === 12 && item) {
      const next = item.status === "pending" ? "completed" : "pending";
      this.now += 1;
      run("UPDATE outstanding_items SET status = ? WHERE id = ?", next, item.id!);
      run(
        "INSERT INTO outstanding_item_events (id,item_id,project_id,from_status,to_status,source,created_at) VALUES (?,?,?,?,?,'web',?)",
        randomUUID(),
        item.id!,
        item.project_id!,
        item.status!,
        next,
        instant(this.now),
      );
    } else if (action === 13 && knowledge) {
      const review =
        this.random() < 0.6
          ? this.pick([JSON.stringify({ reason: "contradicted", at: this.time() }), "{}", "not json"])
          : null;
      run(
        "UPDATE knowledge SET review_json = ?, status = ? WHERE id = ?",
        review,
        this.pick(["active", "active", "archived"]),
        knowledge.id!,
      );
      this.waits(knowledge.id as string, this.random() < 0.5 ? this.time() : null);
    } else if (action === 14)
      run("UPDATE projects SET status = ? WHERE id = ?", this.pick(["tracked", "tracked", "paused"]), project);
    else if (action === 15) {
      const request = this.one("SELECT id, status FROM report_synthesis_requests WHERE calendar_key IS NOT NULL");
      if (request)
        run(
          "UPDATE report_synthesis_requests SET status = ? WHERE id = ?",
          this.pick(["processing", "failed", "completed"]),
          request.id!,
        );
    } else if (action === 16) this.now += this.pick([1, 5, 40]);
    else {
      const rows = truth();
      if (rows.length)
        this.choose(
          this.pick(rows),
          this.pick(["hidden", "hidden", "snoozed", "visible"]),
          instant(900 + Math.floor(this.random() * 4)),
        );
    }
  }
}

function inWorld(seed: number, body: (world: World) => void) {
  db.exec("SAVEPOINT world");
  try {
    body(new World(mulberry(seed)));
  } finally {
    db.exec("ROLLBACK TO world; RELEASE world");
  }
}

/** `open_sessions` holds exactly the live Sessions with an open record of the kind, at the Session's own place. */
function expectDerived(label: string) {
  const place = (s: Row) => [s.project_id, s.completed_at, s.walk_seq].join("|");
  const sessions = new Map(all("SELECT * FROM sessions WHERE voided_at IS NULL").map((row) => [row.id, row]));
  const open = [
    ...all("SELECT * FROM session_decisions")
      .filter((d) => d.origin === "agent_autonomous" && d.review_status === "pending" && d.retired_at === null)
      .map((d) => ["decision", d.session_id] as const),
    ...all("SELECT * FROM outstanding_items")
      .filter((i) => i.status === "pending")
      .map((i) => ["outstanding", i.source_session_id] as const),
  ].flatMap(([kind, id]) => (sessions.has(id) ? [`${kind}|${id}|${place(sessions.get(id)!)}`] : []));
  const derived = all("SELECT * FROM open_sessions").map((row) => `${row.kind}|${row.session_id}|${place(row)}`);
  expect(derived.sort(), `${label} open_sessions`).toEqual([...new Set(open)].sort());
}

function compare(world: World, label: string) {
  const now = instant(world.now);
  const stored = choices();
  const projects = all("SELECT id FROM projects WHERE status = 'tracked'").map((row) => row.id as string);
  const query: WalkQuery = {
    now,
    limit: world.pick([1, 2, 3, 7, 20]),
    ...(world.random() < 0.3 && projects.length ? { projectId: world.pick(projects) } : {}),
    ...(world.random() < 0.3 ? { kind: world.pick(ATTENTION_KINDS) } : {}),
  };
  const rows = truth().filter(
    (row) => (!query.kind || row.kind === query.kind) && (!query.projectId || row.projectId === query.projectId),
  );
  const visible = rows.filter((row) => !isPutAway(row, stored.get(row.id), now));
  const walk = walkWith(world.pick([1, 3, 10, 5_000]));
  const walked = walkAll(walk, query);
  expect(walked.items.map(idOf), `${label} visible`).toEqual(visible.map(({ id }) => id));
  expect(walked.groups.every((group) => group.state !== "failed")).toBe(true);
  if (walked.total.exact) expect(walked.total.value, `${label} total`).toBe(visible.length);
  else expect(walked.total.value).toBeLessThanOrEqual(visible.length);
  const hidden = rows
    .filter((row) => isPutAway(row, stored.get(row.id), now))
    .map((row) => ({ id: row.id, choice: stored.get(row.id)! }))
    .sort((a, b) =>
      a.choice.updated_at === b.choice.updated_at
        ? Number(b.choice.walk_seq) - Number(a.choice.walk_seq)
        : a.choice.updated_at! > b.choice.updated_at!
          ? -1
          : 1,
    );
  expect(putAwayAll(walk, query).map(idOf), `${label} put away`).toEqual(hidden.map(({ id }) => id));
  return { rows: rows.length, hidden: hidden.length };
}

describe("attention walk (prototype)", () => {
  it(`lists what reading everything lists, over ${HISTORIES} random histories`, { timeout: 115_000 }, () => {
    const seen = { rows: 0, hidden: 0, checks: 0, kinds: new Set<string>() };
    for (let seed = SEED; seed < SEED + HISTORIES; seed += 1)
      inWorld(seed, (world) => {
        const projects = world.pick([1, 2, 4]);
        for (let i = 0; i < projects; i += 1) world.project();
        for (let step = 1; step <= 45; step += 1) {
          world.step();
          expectDerived(`seed ${seed} step ${step}`);
          if (step % 15 !== 0) continue;
          const found = compare(world, `seed ${seed} step ${step}`);
          seen.rows += found.rows;
          seen.hidden += found.hidden;
          seen.checks += 1;
        }
        for (const row of truth()) seen.kinds.add(row.kind);
      });
    console.log(`histories ${HISTORIES} from ${SEED}: ${JSON.stringify({ ...seen, kinds: seen.kinds.size })}`);
    expect(seen.hidden).toBeGreaterThan(0);
  });

  it(
    `lists once what does not move while others write between pages, over ${HISTORIES} histories`,
    { timeout: 115_000 },
    () => {
      for (let seed = SEED; seed < SEED + HISTORIES; seed += 1)
        inWorld(seed + 1_000_000, (world) => {
          world.project();
          world.project();
          for (let step = 0; step < 30; step += 1) world.step();
          const asOf = instant(world.now);
          const keyOf = (row: TrueRow) => JSON.stringify([row.id, row.priority, row.at, row.seq, row.sub]);
          const eligible = () => {
            const stored = choices();
            return new Map(
              truth()
                .filter((row) => !isPutAway(row, stored.get(row.id), asOf))
                .map((row) => [row.id, keyOf(row)]),
            );
          };
          let still = eligible();
          const { items } = walkAll(walkWith(), { limit: 2, now: asOf }, () => {
            world.step();
            const now = eligible();
            still = new Map([...still].filter(([id, key]) => now.get(id) === key));
          });
          const times = new Map<string, number>();
          for (const item of items) times.set(idOf(item), (times.get(idOf(item)) ?? 0) + 1);
          for (const id of still.keys()) expect(times.get(id), `seed ${seed} ${id}`).toBe(1);
        });
    },
  );

  it("shows a snoozed reminder again when only time has passed, and not in the middle of a walk", () =>
    inWorld(7, (world) => {
      const project = world.project();
      for (let i = 0; i < 6; i += 1) world.session(project, { at: instant(i), decisions: 1, items: 0, missing: false });
      const oldest = truth().at(-1)!;
      world.choose(oldest, "snoozed", instant(900), 1_001);
      run("UPDATE attention_preferences SET source_revision = ?", seenRevisionOf(oldest.facts));
      const walk = walkWith();
      const first = walk.page({ limit: 2, now: instant(1_000) });
      const rest = walk.page({ limit: 20, now: instant(1_002) }, first.nextCursor);
      expect(rest.items).toHaveLength(3);
      expect(walkAll(walk, { now: instant(1_001) }).items.map(idOf)).toContain(oldest.id);
    }));

  it("lists the other kinds and names the one whose source fails", () =>
    inWorld(8, (world) => {
      const project = world.project();
      world.session(project, { decisions: 2, items: 1, missing: true });
      world.waits(world.knowledge(project), instant(3));
      db.exec("DROP TABLE knowledge_waiting");
      const { items, groups } = walkAll(walkWith(), { now: instant(1_000) });
      expect(items.map(({ kind }) => kind)).toEqual(["decision", "decision", "metadata", "outstanding"]);
      expect(groups.filter(({ state }) => state === "failed")).toEqual([{ kind: "knowledge", state: "failed" }]);
    }));

  it("takes work in proportion to the page when thousands share one instant", () =>
    inWorld(9, (world) => {
      const project = world.project();
      const work = (rows: number) => {
        db.exec(`DELETE FROM open_sessions; DELETE FROM knowledge_waiting; DELETE FROM page_waiting;
          WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM g WHERE i < ${rows})
          INSERT INTO knowledge_waiting SELECT 'k' || i, '${project}', 'stale', '${instant(1)}', i FROM g;
          WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM g WHERE i < ${rows})
          INSERT INTO page_waiting SELECT 'p' || i, i, '${project}', 'review', '${instant(1)}' FROM g;
          WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM g WHERE i < ${rows})
          INSERT INTO open_sessions SELECT i, 'outstanding', 's' || i, '${project}', '${instant(1)}', i, 1 FROM g`);
        const cursor: WalkCursor = {
          key: [2, instant(1), ATTENTION_KINDS.indexOf("knowledge"), rows / 2, 0],
          asOf: instant(1),
        };
        const { value, totals } = withReadProbe(db, () => walkWith().page({ limit: 20 }, cursor));
        expect(value.items).toHaveLength(20);
        return totals.vmSteps;
      };
      expect(work(4_000)).toBeLessThanOrEqual(work(400) * 1.25 + 500);
    }));

  it("has one stream per kind and reason, each with its reason's one priority", () => {
    expect(new Set(STREAMS.map(({ kind, reason }) => `${kind}|${reason}`)).size).toBe(STREAMS.length);
    expect(new Set(STREAMS.map(({ kind }) => kind))).toEqual(new Set(ATTENTION_KINDS));
    for (const { reason, priority } of STREAMS) expect(priority).toBe(PRIORITY[reason]);
  });
});
