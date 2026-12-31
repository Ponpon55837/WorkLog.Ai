import { describe, expect, it } from "vitest";
import type { ThreadListResult, ThreadMember, ThreadRow, ThreadSummary } from "../../packages/core/src/index.js";
import { readThreadStarts } from "../../packages/storage/src/query/thread-starts.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { CONTINUATIONS_READ } from "../../packages/storage/src/query/link-candidates.js";
import { expectBoundedPlan } from "../helpers/query-plan.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

interface Spec {
  id: string;
  project: "a" | "b" | "paused";
  time: number;
  voided?: boolean;
  verification?: "passed" | "failed" | "not_run" | "in_progress" | null;
  /** Unverified items listed beside the status. */
  gaps?: number;
  checkout?: "main" | "linked:side" | null;
  items?: number;
  pending?: number;
  rejected?: number;
  knowledge?: number;
}

interface Link {
  from: string;
  to: string;
  relation?: "continues" | "related";
  removed?: boolean;
}

interface World {
  f: Fixture;
  projects: Record<Spec["project"], string>;
}

/** Rows written as they would be stored, so histories the write paths do not make (cycles, many upstreams) exist. */
function world(specs: readonly Spec[], links: readonly Link[]): World {
  const f = fixture();
  const owners = { a: f.project("a"), b: f.project("b"), paused: f.project("paused") };
  const projects = { a: owners.a.id, b: owners.b.id, paused: owners.paused.id };
  const seed = f.finalize(owners.a, "seed", { completedAt: at(0), files: ["src/seed.ts"] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(seed) as Record<string, unknown>;
  f.store.setSessionVoid({ sessionId: seed, voided: true, reason: "Template only." });
  const addSession = copyRows(f.db, "sessions", template);
  const addLink = copyRows(f.db, "session_links", {
    id: "",
    session_id: "",
    related_session_id: "",
    relation: "continues",
    source: "agent",
    created_at: at(0),
    removed_at: null,
    changed_at: null,
  });
  const addItem = copyRows(f.db, "outstanding_items", {
    id: "",
    source_session_id: "",
    project_id: "",
    position: 0,
    text: "",
    status: "pending",
    created_at: at(0),
    updated_at: at(0),
  });
  const addDecision = copyRows(f.db, "session_decisions", {
    id: "",
    session_id: "",
    project_id: "",
    position: 0,
    text: "",
    origin: "agent_autonomous",
    review_status: "pending",
  });
  const knowledge = f.store.recordKnowledge(
    {
      projectRoot: owners.a.root,
      idempotencyKey: "template",
      kind: "gotcha",
      title: "Template rule",
      body: "Template rule body.",
      appliesTo: ["src/template.ts"],
    },
    "agent",
  );
  if (knowledge.outcome !== "knowledge_recorded") throw new Error("Could not seed Knowledge.");
  const addKnowledge = copyRows(
    f.db,
    "knowledge",
    f.db.prepare("SELECT * FROM knowledge WHERE project_id = ?").get(owners.a.id) as Record<string, unknown>,
  );
  f.db.exec("BEGIN");
  for (const spec of specs) {
    const projectId = projects[spec.project];
    const status = spec.verification === undefined ? "passed" : spec.verification;
    addSession({
      id: spec.id,
      idempotency_key: spec.id,
      project_id: projectId,
      title: `Title ${spec.id}`,
      completed_at: at(1, spec.time),
      voided_at: spec.voided ? at(2) : null,
      verification_json: status === null ? null : JSON.stringify({ status, gaps: Array(spec.gaps ?? 0).fill("gap") }),
      checkout: spec.checkout ?? null,
    });
    for (let index = 0; index < (spec.items ?? 0); index += 1) {
      const id = `${spec.id}-i${index}`;
      addItem({ id, source_session_id: spec.id, project_id: projectId, position: index, text: `Item ${id}` });
    }
    const decisions = [...Array(spec.pending ?? 0).fill("pending"), ...Array(spec.rejected ?? 0).fill("rejected")];
    decisions.forEach((status, index) => {
      const id = `${spec.id}-d${index}`;
      addDecision({
        id,
        session_id: spec.id,
        project_id: projectId,
        position: index,
        text: `Decision ${id}`,
        review_status: status,
      });
    });
    for (let index = 0; index < (spec.knowledge ?? 0); index += 1) {
      const id = `${spec.id}-k${index}`;
      addKnowledge({ id, idempotency_key: id, session_id: spec.id, project_id: projectId });
    }
  }
  links.forEach((link, index) => {
    addLink({
      id: `l-${index}`,
      session_id: link.from,
      related_session_id: link.to,
      relation: link.relation ?? "continues",
      removed_at: link.removed ? at(3) : null,
    });
  });
  f.db.exec("COMMIT");
  f.store.updateProject(projects.paused, { status: "paused" });
  return { f, projects };
}

// The truth: the rules of the thread applied to the whole history in memory, using none of the product's reads.

interface TruthThread {
  members: Spec[];
  visible: Spec[];
}

const time = (specs: readonly Spec[], left: Spec, right: Spec) =>
  left.time - right.time || specs.indexOf(left) - specs.indexOf(right);

function truthThreads(specs: readonly Spec[], links: readonly Link[]): TruthThread[] {
  const byId = new Map(specs.map((spec) => [spec.id, spec]));
  const tracked = (spec: Spec) => spec.project !== "paused";
  const upstream = new Map<string, string>();
  for (const { from, to, relation = "continues", removed } of links)
    if (!removed && relation === "continues" && tracked(byId.get(to)!) && !upstream.has(from)) upstream.set(from, to);
  const startOf = (spec: Spec) => {
    const passed = new Set([spec.id]);
    for (let at = spec.id; ;) {
      const next = upstream.get(at);
      if (next === undefined) return at;
      if (passed.has(next)) {
        const path = [...passed];
        const cycle = path.slice(path.indexOf(next)).map((id) => byId.get(id)!);
        return cycle.sort((a, b) => time(specs, a, b))[0]!.id;
      }
      passed.add(next);
      at = next;
    }
  };
  const groups = new Map<string, Spec[]>();
  for (const spec of specs.filter(tracked)) {
    const start = startOf(spec);
    groups.set(start, [...(groups.get(start) ?? []), spec]);
  }
  return [...groups.values()]
    .map((members) => ({ members, visible: members.filter((m) => !m.voided).sort((a, b) => time(specs, a, b)) }))
    .filter((thread) => thread.visible.length >= 2)
    .sort((a, b) => time(specs, b.visible.at(-1)!, a.visible.at(-1)!));
}

const owes = (spec: Spec) => {
  const status = spec.verification === undefined ? "passed" : spec.verification;
  return (status !== null && status !== "passed" ? 1 : 0) + (spec.pending ?? 0) + (spec.items ?? 0);
};

/** What the latest also owes: each thing its verification left out, whatever its status; without a status it has none. */
const gapsOwed = (thread: TruthThread, spec: Spec) =>
  spec === thread.visible.at(-1) && spec.verification !== null ? (spec.gaps ?? 0) : 0;

function truthLayer(specs: readonly Spec[], links: readonly Link[], thread: TruthThread, spec: Spec): number {
  if (spec === thread.visible[0] || spec === thread.visible.at(-1)) return 0;
  if (owes(spec) > 0) return 1;
  if ((spec.rejected ?? 0) > 0) return 2;
  const followers = links.filter((link) => {
    const from = specs.find((s) => s.id === link.from)!;
    return (
      link.to === spec.id &&
      !link.removed &&
      (link.relation ?? "continues") === "continues" &&
      !from.voided &&
      from.project !== "paused"
    );
  });
  if (followers.length >= 2) return 3;
  return (spec.knowledge ?? 0) > 0 ? 4 : 9;
}

type TruthRow =
  string | { after: string; before: string; ids: string[]; owed: number; setbacks: number; smooth: boolean };

function truthRows(specs: readonly Spec[], links: readonly Link[], thread: TruthThread): TruthRow[] {
  const layer = new Map(thread.visible.map((spec) => [spec, truthLayer(specs, links, thread, spec)]));
  let shown = thread.visible;
  if (thread.visible.length > 23) {
    const rest = thread.visible
      .filter((spec) => layer.get(spec)! > 0 && layer.get(spec)! < 9)
      .sort((a, b) => layer.get(a)! - layer.get(b)! || time(specs, b, a));
    const kept = new Set([...thread.visible.filter((spec) => layer.get(spec) === 0), ...rest.slice(0, 10)]);
    shown = thread.visible.filter((spec) => kept.has(spec));
  }
  const rows: TruthRow[] = [];
  let previous = -1;
  for (const spec of shown) {
    const place = thread.visible.indexOf(spec);
    const hidden = thread.visible.slice(previous + 1, place);
    if (hidden.length === 1) rows.push(hidden[0]!.id);
    if (hidden.length > 1) {
      rows.push({
        after: thread.visible[previous]!.id,
        before: spec.id,
        ids: hidden.map((s) => s.id),
        owed: hidden.filter((s) => owes(s) > 0).length,
        setbacks: hidden.filter((s) => s.verification === "failed" || (s.rejected ?? 0) > 0).length,
        smooth: hidden.every((s) => layer.get(s) === 9),
      });
    }
    rows.push(spec.id);
    previous = place;
  }
  return rows;
}

function shownStatus(spec: Spec) {
  const status = spec.verification === undefined ? "passed" : (spec.verification ?? "not_supplied");
  return status === "passed" && (spec.gaps ?? 0) > 0 ? "partial" : status;
}

function truthSummary(thread: TruthThread, projects: World["projects"]) {
  const latest = thread.visible.at(-1)!;
  return {
    startSessionId: thread.visible[0]!.id,
    latestSessionId: latest.id,
    latestVerificationStatus: shownStatus(latest),
    projectId: projects[latest.project],
    sessionCount: thread.visible.length,
    voidedCount: thread.members.length - thread.visible.length,
    owedCount: thread.visible.reduce((total, spec) => total + owes(spec) + gapsOwed(thread, spec), 0),
  };
}

const picked = (summary: ThreadSummary) => ({
  startSessionId: summary.startSessionId,
  latestSessionId: summary.latestSessionId,
  latestVerificationStatus: summary.latestVerificationStatus,
  projectId: summary.projectId,
  sessionCount: summary.sessionCount,
  voidedCount: summary.voidedCount,
  owedCount: summary.owedCount,
});

type ThreadsPage = Extract<ThreadListResult, { outcome: "threads_page" }>;

function pagesOf(f: Fixture, request: { projectId?: string; q?: string; limit?: number } = {}): ThreadsPage[] {
  const pages: ThreadsPage[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < 5_000; page += 1) {
    const result = f.store.listThreads({ ...request, ...(cursor ? { cursor } : {}) });
    if (result.outcome !== "threads_page") throw new Error(result.outcome);
    pages.push(result);
    if (result.completeness.state !== "partial" || !("nextCursor" in result.completeness)) return pages;
    cursor = result.completeness.nextCursor;
  }
  throw new Error("The thread list did not end.");
}

/** Every thread of the list. Each page says how many there are, whatever it lists. */
function listAll(f: Fixture, request: { projectId?: string; q?: string; limit?: number } = {}): ThreadSummary[] {
  const pages = pagesOf(f, request);
  const items = pages.flatMap((page) => page.items);
  expect(pages.map((page) => page.total)).toEqual(pages.map(() => items.length));
  return items;
}

function thread(f: Fixture, sessionId: string) {
  const result = f.store.getThread(sessionId);
  if (result.outcome !== "thread") throw new Error(`${sessionId}: ${result.outcome}`);
  return result;
}

function shape(rows: readonly ThreadRow[]) {
  return rows.map((row) =>
    row.kind === "session"
      ? row.sessionId
      : {
          after: row.afterSessionId,
          before: row.beforeSessionId,
          count: row.count,
          owed: row.owedCount,
          setbacks: row.setbackCount,
          smooth: row.allSmooth,
        },
  );
}

function segment(f: Fixture, sessionId: string, after: string, before: string, limit: number): ThreadMember[] {
  const items: ThreadMember[] = [];
  let cursor: string | undefined;
  do {
    const page = f.store.listThreadSegment({ sessionId, after, before, limit, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "thread_segment_page") throw new Error(page.outcome);
    items.push(...page.items);
    cursor =
      page.completeness.state === "partial" && "nextCursor" in page.completeness
        ? page.completeness.nextCursor
        : undefined;
  } while (cursor);
  return items;
}

function random(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function history(seed: number): { specs: Spec[]; links: Link[] } {
  const next = random(seed);
  const pick = <T>(values: readonly T[]) => values[Math.floor(next() * values.length)]!;
  // Every third history is one long chain with a few detours, so threads longer than 23 appear.
  const long = seed % 3 === 0;
  const count = long ? 24 + Math.floor(next() * 30) : 2 + Math.floor(next() * 14);
  const chance = (p: number) => next() < p;
  const specs: Spec[] = Array.from({ length: count }, (_, index) => ({
    id: `s-${seed}-${String(index).padStart(3, "0")}`,
    project: chance(long ? 0.03 : 0.12) ? "paused" : chance(0.25) ? "b" : "a",
    // Ties in completion time are settled by arrival.
    time: long && chance(0.9) ? index : Math.floor(next() * count),
    voided: chance(0.12),
    verification: chance(0.15) ? pick(["failed", "not_run", "in_progress", null] as const) : "passed",
    gaps: chance(0.2) ? 1 : 0,
    checkout: chance(0.2) ? pick(["main", "linked:side"] as const) : null,
    items: chance(0.1) ? 1 + Math.floor(next() * 2) : 0,
    pending: chance(0.06) ? 1 : 0,
    rejected: chance(0.06) ? 1 : 0,
    knowledge: chance(0.1) ? 1 : 0,
  }));
  const links: Link[] = [];
  const pairs = new Set<string>();
  const add = (from: number, to: number, extra: Partial<Link> = {}) => {
    // The database keeps one link per pair of Sessions.
    const key = `${Math.min(from, to)}>${Math.max(from, to)}`;
    if (from === to || from < 0 || to < 0 || pairs.has(key)) return;
    pairs.add(key);
    links.push({ from: specs[from]!.id, to: specs[to]!.id, ...extra });
  };
  for (let index = 0; index < count; index += 1) {
    if (long && chance(0.92)) add(index, index - 1);
    while (chance(long ? 0.12 : 0.35)) {
      add(index, Math.floor(next() * count), {
        removed: chance(0.15),
        relation: chance(0.12) ? "related" : "continues",
      });
    }
  }
  return { specs, links };
}

describe("session threads against the rules applied to the whole history", () => {
  // Three blocks, so a slow disk stays within one test's time limit.
  it.each([1, 21, 41])(
    "agrees on 20 random histories from seed %i",
    (from) => {
      let threads = 0;
      let folds = 0;
      for (let seed = from; seed < from + 20; seed += 1) {
        const { specs, links } = history(seed);
        const { f, projects } = world(specs, links);
        const truth = truthThreads(specs, links);
        threads += truth.length;
        const expected = truth.map((t) => truthSummary(t, projects));
        expect(listAll(f, { limit: 1 + (seed % 4) }).map(picked), `seed ${seed}`).toEqual(expected);
        expect(listAll(f, { projectId: projects.b }).map(picked), `seed ${seed} project`).toEqual(
          expected.filter((t) => t.projectId === projects.b),
        );
        expect(listAll(f, { projectId: projects.paused })).toEqual([]);
        // These histories have few links; the starts are the same as told where links are many.
        for (const projectId of [undefined, ...Object.values(projects)]) {
          const [few, many] = [true, false].map((fewLinks) => {
            const { count, doubted } = readThreadStarts(f.db, fewLinks, projectId);
            return { count, doubted: doubted.sort() };
          });
          expect(few, `seed ${seed} ${projectId}`).toEqual(many);
        }
        for (const [index, wanted] of truth.entries()) {
          const member = wanted.members[(seed + index) % wanted.members.length]!;
          const got = thread(f, member.id);
          expect(picked(got.thread), `seed ${seed} ${member.id}`).toEqual(expected[index]);
          const rows = truthRows(specs, links, wanted);
          expect(rows.length, `seed ${seed}`).toBeLessThanOrEqual(23);
          expect(shape(got.thread.rows), `seed ${seed} ${member.id}`).toEqual(
            rows.map((row) =>
              typeof row === "string"
                ? row
                : {
                    after: row.after,
                    before: row.before,
                    count: row.ids.length,
                    owed: row.owed,
                    setbacks: row.setbacks,
                    smooth: row.smooth,
                  },
            ),
          );
          for (const row of rows) {
            if (typeof row === "string") continue;
            folds += 1;
            expect(segment(f, member.id, row.after, row.before, 2).map((m) => m.sessionId)).toEqual(row.ids);
          }
          const owed = [...got.owed.items];
          let completeness = got.owed.completeness;
          while (completeness.state === "partial" && "nextCursor" in completeness) {
            const page = f.store.listThreadOwed({ sessionId: member.id, cursor: completeness.nextCursor, limit: 2 });
            if (page.outcome !== "thread_owed_page") throw new Error(page.outcome);
            owed.push(...page.items);
            completeness = page.completeness;
          }
          expect(owed.map((thing) => thing.sessionId)).toEqual(
            [...wanted.visible]
              .reverse()
              .flatMap((spec) => Array<string>(owes(spec) + gapsOwed(wanted, spec)).fill(spec.id)),
          );
        }
      }
      expect(threads).toBeGreaterThan(20);
      expect(folds).toBeGreaterThan(0);
    },
    110_000,
  );
});

describe("session threads", () => {
  const chain = (length: number, project: Spec["project"] = "a") => ({
    specs: Array.from({ length }, (_, i): Spec => ({ id: `c-${String(i).padStart(5, "0")}`, project, time: i })),
    links: Array.from({ length: length - 1 }, (_, i): Link => ({
      from: `c-${String(i + 1).padStart(5, "0")}`,
      to: `c-${String(i).padStart(5, "0")}`,
    })),
  });

  it("gives the list the verification of the latest record that is not voided", () => {
    const { f } = world(
      [
        { id: "a1", project: "a", time: 1 },
        { id: "a2", project: "a", time: 2, verification: "failed" },
        { id: "a3", project: "a", time: 3, voided: true },
        { id: "b1", project: "a", time: 4 },
        { id: "b2", project: "a", time: 5, verification: null },
      ],
      [
        { from: "a2", to: "a1" },
        { from: "a3", to: "a2" },
        { from: "b2", to: "b1" },
      ],
    );
    expect(listAll(f).map((item) => [item.latestSessionId, item.latestVerificationStatus])).toEqual([
      ["b2", "not_supplied"],
      ["a2", "failed"],
    ]);
    expect(thread(f, "a1").thread.latestVerificationStatus).toBe("failed");
  });

  it("says partial for a pass with unverified items, on the list, the lead and the members alike", () => {
    const { f } = world(
      [
        { id: "a1", project: "a", time: 1 },
        { id: "a2", project: "a", time: 2, gaps: 1 },
        { id: "b1", project: "a", time: 3, gaps: 1 },
        { id: "b2", project: "a", time: 4 },
        { id: "c1", project: "a", time: 5 },
        { id: "c2", project: "a", time: 6, verification: "in_progress", gaps: 1 },
      ],
      [
        { from: "a2", to: "a1" },
        { from: "b2", to: "b1" },
        { from: "c2", to: "c1" },
      ],
    );
    expect(listAll(f).map((item) => [item.latestSessionId, item.latestVerificationStatus])).toEqual([
      ["c2", "in_progress"],
      ["b2", "passed"],
      ["a2", "partial"],
    ]);
    const partial = thread(f, "a1").thread;
    expect(partial.latestVerificationStatus).toBe("partial");
    expect(partial.rows.map((row) => row.kind === "session" && row.verificationStatus)).toEqual(["passed", "partial"]);
    expect(partial.owedCount).toBe(1);
  });

  it("follows the link written first and names the other upstreams on the row", () => {
    const specs: Spec[] = [
      { id: "one", project: "a", time: 0, checkout: "main" },
      { id: "two", project: "a", time: 1 },
      { id: "three", project: "a", time: 2, checkout: "linked:side" },
    ];
    const { f } = world(specs, [
      { from: "three", to: "one" },
      { from: "three", to: "two" },
    ]);
    const rows = thread(f, "three").thread.rows as Array<ThreadMember>;
    expect(rows.map((row) => row.sessionId)).toEqual(["one", "three"]);
    expect(rows[1]!.alsoContinues).toEqual([{ sessionId: "two", title: "Title two" }]);
    expect(rows.map((row) => row.workspace)).toEqual([{ kind: "main" }, { kind: "worktree", name: "side" }]);
    expect(f.store.getThread("two")).toEqual({ outcome: "no_thread", sessionId: "two" });
  });

  it("opens the same thread from any member of a cycle and ends", () => {
    const specs: Spec[] = ["x", "y", "z"].map((id, i) => ({ id, project: "a" as const, time: i }));
    const { f } = world(specs, [
      { from: "x", to: "z" },
      { from: "y", to: "x" },
      { from: "z", to: "y" },
    ]);
    for (const id of ["x", "y", "z"]) {
      expect(picked(thread(f, id).thread)).toMatchObject({
        startSessionId: "x",
        latestSessionId: "z",
        sessionCount: 3,
      });
    }
    expect(listAll(f)).toHaveLength(1);
  });

  it("finds a thread by the title of its first or latest record", () => {
    const { specs, links } = chain(3);
    const { f } = world(specs, links);
    expect(listAll(f, { q: "title C-00002" })).toHaveLength(1);
    expect(listAll(f, { q: "title c-00000" })).toHaveLength(1);
    expect(listAll(f, { q: "title c-00001" })).toEqual([]);
    expect(listAll(f, { q: "c-00002 TITLE C-00000" })).toHaveLength(1);
    expect(listAll(f, { q: "c-00000 c-00001" })).toEqual([]);
    expect(listAll(f, { q: '"' })).toHaveLength(1);
  });

  it("is not found outside tracked projects and refuses a cursor of another query", () => {
    const { specs, links } = chain(3, "paused");
    const two = chain(2);
    const more: Spec[] = two.specs.map((spec) => ({ ...spec, id: `o-${spec.id}`, time: spec.time + 10 }));
    const { f } = world(
      [...specs, ...more, { id: "p", project: "b", time: 20 }, { id: "q", project: "b", time: 21 }],
      [...links, { from: more[1]!.id, to: more[0]!.id }, { from: "q", to: "p" }],
    );
    expect(f.store.getThread("c-00000")).toEqual({ outcome: "not_found", sessionId: "c-00000" });
    const first = f.store.listThreads({ limit: 1 });
    if (first.outcome !== "threads_page" || first.completeness.state !== "partial") throw new Error("One page.");
    const cursor = (first.completeness as { nextCursor: string }).nextCursor;
    expect(f.store.listThreads({ cursor, q: "other" })).toEqual({ outcome: "invalid_cursor", reason: "other_query" });
    expect(f.store.listThreadSegment({ sessionId: "q", after: "p", before: "c-00000" })).toEqual({
      outcome: "not_found",
      sessionId: "q",
    });
  });

  it("counts a thread of 2,100 Sessions, some voided, owing and in a paused project, as the history does", () => {
    const base = chain(2_100);
    const specs = base.specs.map((spec, i): Spec => ({
      ...spec,
      // The first and the last show, and no paused Session is on the way, or the chain would end there.
      voided: i % 7 === 3,
      items: i % 5 === 0 ? 1 : 0,
      pending: i % 11 === 0 ? 1 : 0,
      verification: i % 13 === 0 ? "failed" : "passed",
    }));
    const hidden: Spec = { id: "hidden", project: "paused", time: 5_000, items: 3 };
    const links = [...base.links, { from: hidden.id, to: "c-01000" }];
    const { f, projects } = world([...specs, hidden], links);
    const [truth] = truthThreads([...specs, hidden], links);

    const expected = truthSummary(truth!, projects);
    expect(expected.sessionCount).toBe(1_800);
    for (const id of ["c-00000", "c-01003", "c-02099"]) expect(picked(thread(f, id).thread)).toEqual(expected);
    expect(f.store.listThreads()).toMatchObject({ outcome: "threads_page", total: 1, items: [expected] });
    const { rows } = thread(f, "c-02099").thread;
    expect(rows.reduce((sum, row) => sum + (row.kind === "fold" ? row.count : 1), 0)).toBe(expected.sessionCount);
  }, 60_000);

  it("is a thread from its start too when the records read after it are all voided", () => {
    const specs = chain(2_000).specs.map((spec, i) => ({ ...spec, voided: i > 0 && i < 1_999 }));
    const links = specs.slice(1).map((spec): Link => ({ from: spec.id, to: "c-00000" }));
    const { f } = world(specs, links);

    const counted = { sessionCount: 2, voidedCount: 1_998 };
    expect(f.store.getThread("c-01999")).toMatchObject({ outcome: "thread", thread: counted });
    expect(f.store.getThread("c-00000")).toMatchObject({ outcome: "thread", thread: counted });
  }, 60_000);

  it("counts what a fold still owes and what failed in it", () => {
    const { specs, links } = chain(40);
    const failed = specs.map((spec, i): Spec => ({ ...spec, verification: i % 2 ? "failed" : "passed" }));
    const { f } = world(failed, links);

    const folds = thread(f, "c-00039").thread.rows.filter((row) => row.kind === "fold");

    // Twelve records show, the first and the latest among them: ten of the nineteen that owe, besides the latest.
    expect(folds.reduce((sum, fold) => sum + fold.owedCount, 0)).toBe(9);
    expect(folds.reduce((sum, fold) => sum + fold.setbackCount, 0)).toBe(9);
    expect(folds.filter((fold) => fold.allSmooth).every((fold) => fold.owedCount === 0)).toBe(true);
  });

  it("reads a member whose stored verification cannot be read", () => {
    const { specs, links } = chain(2);
    const { f } = world(specs, links);
    f.db.prepare("UPDATE sessions SET verification_json = '{' WHERE id = 'c-00000'").run();

    expect(listAll(f)).toHaveLength(1);
    expect(thread(f, "c-00001").thread.rows).toMatchObject([
      { sessionId: "c-00000", verificationStatus: "not_supplied" },
      { sessionId: "c-00001" },
    ]);
  });

  it("fills every page and gives each the total of the whole list, at one page, one more and all of them", () => {
    const pairs = 61;
    const specs = Array.from({ length: 2 * pairs }, (_, i): Spec => ({ id: `s-${i}`, project: "a", time: i }));
    const { f } = world(
      specs,
      Array.from({ length: pairs }, (_, i): Link => ({ from: `s-${2 * i}`, to: `s-${2 * i + 1}` })),
    );
    for (const [limit, lengths] of [
      [1, Array(pairs).fill(1)],
      [pairs - 1, [pairs - 1, 1]],
      [pairs, [pairs]],
    ] as const) {
      expect(pagesOf(f, { limit }).map((page) => [page.items.length, page.total])).toEqual(
        lengths.map((length) => [length, pairs]),
      );
    }
  });

  it("counts, on a later page, the threads as they are when that page is read", () => {
    const specs = Array.from({ length: 6 }, (_, i): Spec => ({ id: `s-${i}`, project: "a", time: i }));
    const { f } = world(specs, [
      { from: "s-1", to: "s-0" },
      { from: "s-3", to: "s-2" },
      { from: "s-5", to: "s-4" },
    ]);
    const first = f.store.listThreads({ limit: 1 });
    if (first.outcome !== "threads_page" || first.completeness.state !== "partial") throw new Error("One page.");
    expect(first.total).toBe(3);
    f.store.setSessionVoid({ sessionId: "s-0", voided: true, reason: "Wrong." });
    const { nextCursor: cursor } = first.completeness as { nextCursor: string };
    expect(f.store.listThreads({ limit: 1, cursor })).toMatchObject({ total: 2, items: [{ latestSessionId: "s-3" }] });
  });

  it("reads a page in the same statements and rows however many threads there are", () => {
    const read = (pairs: number) => {
      const specs = Array.from({ length: 2 * pairs }, (_, i): Spec => ({ id: `s-${i}`, project: "a", time: i }));
      const links = Array.from({ length: pairs }, (_, i): Link => ({ from: `s-${2 * i + 1}`, to: `s-${2 * i}` }));
      const { f } = world(specs, links);
      const { totals } = withReadProbe(f.db, () => f.store.listThreads({ limit: 10 }));
      const each = [...totals.bySql].map(([, statement]) => statement);
      return {
        calls: each.reduce((sum, { executions }) => sum + executions, 0),
        rows: each.reduce((sum, { rows }) => sum + rows, 0),
      };
    };
    for (const pairs of [1, 2, 9, 10]) expect(read(pairs)).toEqual({ calls: 9 * pairs + 5, rows: 7 * pairs + 4 });
    // The thread after the page tells that there is more.
    for (const pairs of [11, 20, 700]) expect(read(pairs)).toEqual({ calls: 9 * 10 + 10, rows: 7 * 10 + 8 });
  }, 60_000);

  it("lists and counts the same threads where the links are too many to sort", () => {
    const pairs = 8_300;
    const specs = Array.from({ length: 2 * pairs }, (_, i): Spec => {
      const pair = Math.floor(i / 2);
      const project = pair % 7 === 3 ? "paused" : pair % 3 === 0 ? "b" : "a";
      return { id: `s-${i}`, project, time: i, voided: pair % 10 === 1 && i % 2 === 1 };
    });
    const { f, projects } = world(
      specs,
      Array.from({ length: pairs }, (_, i): Link => ({ from: `s-${2 * i + 1}`, to: `s-${2 * i}` })),
    );
    const latest = specs.filter((spec, i) => i % 2 === 1 && !spec.voided && spec.project !== "paused").reverse();
    for (const projectId of [undefined, projects.b]) {
      const wanted = latest.filter((spec) => projectId === undefined || spec.project === "b").map((spec) => spec.id);
      const items = pagesOf(f, { limit: 100, ...(projectId ? { projectId } : {}) }).flatMap((page) => {
        expect(page.total).toBe(wanted.length);
        return page.items;
      });
      expect(items.map((item) => item.latestSessionId)).toEqual(wanted);
    }
  }, 60_000);

  it("counts again after a project is paused", () => {
    const { specs, links } = chain(2);
    const { f, projects } = world(specs, links);
    expect(f.store.listThreads()).toMatchObject({ total: 1 });
    f.store.updateProject(projects.a, { status: "paused" });
    expect(f.store.listThreads()).toMatchObject({ total: 0, items: [] });
  });

  it("reads the continuations of a record through one index range", () => {
    const { specs, links } = chain(3);
    const { f } = world(specs, links);
    const facts = expectBoundedPlan(f.db, { sql: CONTINUATIONS_READ, parameters: ["c-00000", 0] }, undefined, "down");
    expect(facts.ranges.map((range) => range.index)).toContain("idx_session_links_to_walk");
  });
});
