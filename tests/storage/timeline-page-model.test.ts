// #659 scale goal 7: every timeline page equals a model that uses no index: the stream sorted in JS, each Session's
// candidates as all its live links in walk order, and the page rules (meter, page-end Session, cursor) simulated.
import { describe, expect, it, vi } from "vitest";
import type { TimelineLink, TimelineQuery, TimelineResult } from "../../packages/core/src/index.js";
import { effectiveStart } from "../../packages/storage/src/query/validity.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

// These rules are about a spent meter, whatever the constant: at 1 the meter is the page's own limit, so small worlds
// reach it. link-candidate-limit.test.ts runs the real constant.
vi.mock("../../packages/storage/src/query/link-candidates.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  LINK_CANDIDATE_METER: 1,
}));

type Timeline = Extract<TimelineResult, { outcome: "timeline" }>;
type Candidate = { walk: number; link?: TimelineLink };
type StreamRow = { session: boolean; id: string; event: string; at: string; rank: number; walk: number };
type Position = { at: string; rank: number; walk: number; sub: number };
type ModelPage = { sessions: string[]; events: string[]; links: TimelineLink[]; reason?: string; next?: Position };

const RANGE = { from: "2031-03-01", to: "2031-03-31", timeZone: "UTC" } as const;
const START = "2031-03-01T00:00:00.000Z";
const END = "2031-04-01T00:00:00.000Z";
const WORLDS = 40;
const LIMITS = [1, 2, 3, 7, 40];
const instant = (minute: number) => new Date(Date.UTC(2031, 2, 1) + minute * 60_000).toISOString();

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A seeded world: four projects (one often paused), Sessions on few instants (ties are common), some before, after or
 * across the range end, some voided; created, superseded and feedback events; links of both relations either way,
 * some removed, at several densities, and up to two hubs.
 */
function world(seed: number) {
  const rnd = random(seed);
  const pick = (n: number) => Math.floor(rnd() * n);
  const f = fixture();
  const projects = ["a", "b", "c", "d"].map((name) => f.project(`${seed}-${name}`));
  const first = f.finalize(projects[0]!, "template", { completedAt: "2030-01-01T00:00:00.000Z", files: [] });
  const addSession = copyRows(
    f.db,
    "sessions",
    f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(first) as Record<string, unknown>,
  );
  const recorded = f.store.recordKnowledge(
    {
      projectRoot: projects[0]!.root,
      idempotencyKey: "template",
      kind: "gotcha",
      title: "Template",
      body: "Template body.",
      appliesTo: ["src/template.ts"],
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
  const addKnowledge = copyRows(
    f.db,
    "knowledge",
    f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(recorded.knowledge.id) as Record<string, unknown>,
  );
  const count = 8 + pick(40);
  const instants = 3 + pick(count);
  const ids: string[] = [];
  f.db.exec("BEGIN");
  for (let index = 0; index < count; index += 1) {
    const id = `s-${String(index).padStart(4, "0")}`;
    const where = rnd();
    let completed = instant(1440 + pick(instants) * 7);
    let started: string | null = rnd() < 0.5 ? null : instant(1440 + pick(instants) * 7 - 3);
    if (where < 0.08) {
      completed = `2031-02-2${pick(8)}T10:00:00.000Z`;
      started = null;
    } else if (where < 0.2) {
      completed = `2031-04-0${1 + pick(8)}T10:00:00.000Z`;
      started = rnd() < 0.5 ? instant(1440 + pick(instants) * 7) : null;
    }
    if (started !== null && started > completed) started = completed;
    // Stored with a start after its completion, past the range's end: listed by its completion (review F3b C1).
    if (where >= 0.2 && where < 0.26) started = "2031-04-05T10:00:00.000Z";
    addSession({
      id,
      idempotency_key: id,
      project_id: projects[pick(4)]!.id,
      completed_at: completed,
      started_at: started,
      voided_at: rnd() < 0.1 ? completed : null,
    });
    ids.push(id);
  }
  const items = pick(10);
  for (let index = 0; index < items; index += 1) {
    const id = `k-${index}`;
    const at = instant(1440 + pick(instants) * 7);
    addKnowledge({ id, idempotency_key: id, project_id: projects[pick(3)]!.id, created_at: at, updated_at: at });
  }
  for (let index = 0; items > 1 && index < pick(4); index += 1) {
    const id = `r-${index}`;
    const at = instant(1440 + pick(instants) * 7);
    const old = `k-${pick(items)}`;
    try {
      addKnowledge({
        id,
        idempotency_key: id,
        project_id: projects[pick(3)]!.id,
        created_at: at,
        updated_at: at,
        supersedes_id: old,
      });
    } catch {
      // An item is replaced once.
    }
  }
  const addFeedback = f.db.prepare(
    `INSERT OR IGNORE INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at, reversed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let index = 0; items > 0 && index < pick(8); index += 1) {
    const at = instant(1440 + pick(instants) * 7);
    const kind = (["applied", "contradicted", "manual_confirm"] as const)[pick(3)]!;
    const session = kind === "manual_confirm" ? null : ids[pick(count)]!;
    addFeedback.run(
      `f-${index}`,
      `k-${pick(items)}`,
      projects[pick(4)]!.id,
      session,
      kind,
      at,
      rnd() < 0.15 ? at : null,
    );
  }
  const addLink = f.db.prepare(
    `INSERT OR IGNORE INTO session_links (id, session_id, related_session_id, relation, source, created_at, removed_at)
     VALUES (?, ?, ?, ?, 'web', '2031-03-01T00:00:00.000Z', ?)`,
  );
  let links = 0;
  const link = (from: string, to: string) => {
    if (from === to) return;
    links += 1;
    const relation = rnd() < 0.5 ? "related" : "continues";
    addLink.run(`l-${links}`, from, to, relation, rnd() < 0.1 ? "2031-03-02T00:00:00.000Z" : null);
  };
  const density = [0, 0.5, 1.5, 4][pick(4)]!;
  for (let index = 0; index < count * density; index += 1) link(ids[pick(count)]!, ids[pick(count)]!);
  for (let hub = 0; hub < pick(3); hub += 1) {
    const center = ids[pick(count)]!;
    for (const id of ids) if (rnd() < 0.8) rnd() < 0.5 ? link(center, id) : link(id, center);
  }
  f.db.exec("COMMIT");
  if (rnd() < 0.7) f.store.updateProject(projects[3]!.id, { status: "paused" });
  return { f, projects };
}

/** The stream of the range in key order, newest first, and each Session's candidates, read without any index order. */
function modelStream(f: Fixture, scope: readonly string[]) {
  const inScope = new Set(scope);
  type SessionRow = {
    id: string;
    project_id: string;
    started_at: string | null;
    completed_at: string | null;
    voided_at: string | null;
    walk_seq: number;
  };
  const sessions = new Map(
    (f.db.prepare("SELECT * FROM sessions").all() as SessionRow[]).map((row) => [row.id, row] as const),
  );
  const listed = (row: SessionRow | undefined) =>
    row !== undefined &&
    row.voided_at === null &&
    row.completed_at !== null &&
    inScope.has(row.project_id) &&
    row.completed_at >= START &&
    effectiveStart({ started_at: row.started_at, completed_at: row.completed_at }) < END;
  const inRange = (at: string) => at >= START && at < END;
  const rows: StreamRow[] = [];
  for (const row of sessions.values())
    if (listed(row))
      rows.push({ session: true, id: row.id, event: "", at: row.completed_at!, rank: 3, walk: row.walk_seq });
  type KnowledgeRow = {
    id: string;
    project_id: string;
    created_at: string;
    walk_seq: number;
    supersedes_id: string | null;
  };
  const knowledge = new Map(
    (f.db.prepare("SELECT * FROM knowledge").all() as KnowledgeRow[]).map((row) => [row.id, row] as const),
  );
  for (const row of knowledge.values()) {
    if (!inScope.has(row.project_id) || !inRange(row.created_at)) continue;
    rows.push({
      session: false,
      id: row.id,
      event: `created:${row.id}:${row.created_at}`,
      at: row.created_at,
      rank: 0,
      walk: row.walk_seq,
    });
    if (row.supersedes_id !== null && knowledge.has(row.supersedes_id))
      rows.push({
        session: false,
        id: row.id,
        event: `superseded:${row.supersedes_id}:${row.created_at}`,
        at: row.created_at,
        rank: 2,
        walk: row.walk_seq,
      });
  }
  type FeedbackRow = {
    knowledge_id: string;
    project_id: string;
    kind: string;
    occurred_at: string;
    session_id: string | null;
    reversed_at: string | null;
    walk_seq: number;
  };
  const standing = new Set(
    (f.db.prepare("SELECT id FROM sessions WHERE voided_at IS NULL").all() as Array<{ id: string }>).map((r) => r.id),
  );
  for (const row of f.db.prepare("SELECT * FROM knowledge_feedback").all() as FeedbackRow[]) {
    if (!inScope.has(row.project_id) || !inRange(row.occurred_at) || row.reversed_at !== null) continue;
    if (!knowledge.has(row.knowledge_id)) continue;
    if (row.session_id !== null && !standing.has(row.session_id)) continue;
    const kind = row.kind === "contradicted" ? "contradicted" : "confirmed";
    rows.push({
      session: false,
      id: row.knowledge_id,
      event: `${kind}:${row.knowledge_id}:${row.occurred_at}`,
      at: row.occurred_at,
      rank: 1,
      walk: row.walk_seq,
    });
  }
  rows.sort((a, b) => (a.at !== b.at ? (a.at < b.at ? 1 : -1) : b.rank - a.rank || b.walk - a.walk));
  type LinkRow = {
    session_id: string;
    related_session_id: string;
    relation: TimelineLink["relation"];
    removed_at: string | null;
    walk_seq: number;
  };
  const live = (f.db.prepare("SELECT * FROM session_links").all() as LinkRow[]).filter(
    (row) => row.removed_at === null,
  );
  const candidates = new Map<string, Candidate[]>();
  for (const row of rows) {
    if (!row.session) continue;
    const anchor = sessions.get(row.id)!;
    const own: Candidate[] = [];
    for (const link of live) {
      const other =
        link.session_id === row.id
          ? link.related_session_id
          : link.related_session_id === row.id
            ? link.session_id
            : undefined;
      if (other === undefined) continue;
      const end = sessions.get(other);
      const newer =
        end !== undefined &&
        end.completed_at !== null &&
        (end.completed_at > anchor.completed_at! ||
          (end.completed_at === anchor.completed_at && end.walk_seq > anchor.walk_seq));
      own.push(
        listed(end) && newer
          ? {
              walk: link.walk_seq,
              link: { sessionId: link.session_id, relatedSessionId: link.related_session_id, relation: link.relation },
            }
          : { walk: link.walk_seq },
      );
    }
    candidates.set(
      row.id,
      own.sort((a, b) => a.walk - b.walk),
    );
  }
  return { rows, candidates };
}

/** One page by the timeline's rules: `limit` rows, a meter of `limit` candidates, the page-end Session's look-ahead. */
function modelPage(stream: ReturnType<typeof modelStream>, limit: number, from: Position | undefined): ModelPage {
  const page: ModelPage = { sessions: [], events: [], links: [] };
  let count = 0;
  let meter = limit;
  let last: Position | undefined;
  let reason: string | undefined;
  const linksOf = (row: StreamRow, after: number): boolean => {
    const room = limit - count;
    const own = stream.candidates.get(row.id)!.filter((candidate) => candidate.walk > after);
    const cut = () => {
      reason = count >= limit ? "page_limit" : "work_budget";
      return false;
    };
    if (room <= 0) return own.length === 0 ? true : cut();
    if (meter <= 0) return cut();
    let index = 0;
    let counted = 0;
    let decided: number | undefined;
    while (counted < room && meter > 0 && index < own.length) {
      const candidate = own[index]!;
      index += 1;
      meter -= 1;
      decided = candidate.walk;
      if (candidate.link === undefined) continue;
      page.links.push(candidate.link);
      count += 1;
      counted += 1;
    }
    if (decided !== undefined) last = { at: row.at, rank: 3, walk: row.walk, sub: decided };
    return index >= own.length ? true : cut();
  };
  let start = 0;
  if (from !== undefined) {
    const after = (row: StreamRow) =>
      row.at < from.at ||
      (row.at === from.at && (row.rank < from.rank || (row.rank === from.rank && row.walk < from.walk)));
    start = stream.rows.findIndex(after);
    if (start < 0) start = stream.rows.length;
    const anchor = stream.rows.find(
      (row) => row.session && row.at === from.at && row.walk === from.walk && from.rank === 3,
    );
    if (anchor !== undefined && !linksOf(anchor, from.sub)) return { ...page, reason, next: last };
  }
  for (const row of stream.rows.slice(start)) {
    if (count >= limit) {
      reason = "page_limit";
      break;
    }
    count += 1;
    last = { at: row.at, rank: row.rank, walk: row.walk, sub: 0 };
    if (row.session) page.sessions.push(row.id);
    else page.events.push(row.event);
    if (row.session && !linksOf(row, 0)) break;
  }
  return reason === undefined || last === undefined ? page : { ...page, reason, next: last };
}

function actual(page: Timeline): ModelPage {
  const completeness = page.completeness;
  return {
    sessions: page.sessions.map((session) => session.id),
    events: page.knowledgeEvents.map((event) => `${event.kind}:${event.knowledgeId}:${event.at}`),
    links: page.links,
    ...(completeness.state === "partial" ? { reason: completeness.reason } : {}),
  };
}

function compareWalk(f: Fixture, scope: readonly string[], query: TimelineQuery, limit: number): ModelPage[] {
  const stream = modelStream(f, scope);
  let cursor: string | undefined;
  let from: Position | undefined;
  const pages: ModelPage[] = [];
  for (;;) {
    const page = f.store.getTimeline({ ...RANGE, ...query, limit, cursor });
    if (page.outcome !== "timeline") throw new Error(`Expected a timeline: ${page.outcome}`);
    const model = modelPage(stream, limit, from);
    const { next, ...expected } = model;
    expect(actual(page), `page ${pages.length} at limit ${limit}`).toEqual(expected);
    pages.push(model);
    const { completeness } = page;
    cursor = completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
    expect(cursor === undefined).toBe(next === undefined);
    if (next === undefined) return pages;
    from = next;
    if (pages.length > 20_000) throw new Error("The walk did not end.");
  }
}

describe("timeline pages against a model without indexes (#659 scale goal 7)", () => {
  const seen = { pages: 0, links: 0, workBudget: 0, superseded: 0, feedback: 0 };

  it.each(Array.from({ length: WORLDS }, (_, index) => index + 1))(
    `matches every page of world %i at limits ${LIMITS.join(", ")} in three scopes`,
    (seed) => {
      const { f, projects } = world(seed);
      const tracked = (
        f.db.prepare("SELECT id FROM projects WHERE status = 'tracked'").all() as Array<{ id: string }>
      ).map((row) => row.id);
      for (const limit of LIMITS) {
        for (const [scope, query] of [
          [tracked, {}],
          [[projects[0]!.id], { projectId: projects[0]!.id }],
          [[projects[1]!.id], { projectId: projects[1]!.id }],
        ] as const)
          for (const page of compareWalk(f, scope, query, limit)) {
            seen.pages += 1;
            seen.links += page.links.length;
            if (page.reason === "work_budget") seen.workBudget += 1;
            seen.superseded += page.events.filter((event) => event.startsWith("superseded:")).length;
            seen.feedback += page.events.filter((event) => /^(confirmed|contradicted):/.test(event)).length;
          }
      }
    },
  );

  it("covered link rows, work-budget pages, superseded and feedback events", () => {
    expect(seen.pages).toBeGreaterThan(WORLDS * LIMITS.length * 3);
    for (const count of [seen.links, seen.workBudget, seen.superseded, seen.feedback]) expect(count).toBeGreaterThan(0);
  });
});
