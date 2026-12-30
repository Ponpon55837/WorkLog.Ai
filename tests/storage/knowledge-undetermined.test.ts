import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KnowledgeDoubtReader } from "../../packages/storage/src/knowledge-doubt.js";
import {
  projectionStanding,
  resetProjection,
  runProjectionSlice,
} from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { everyReminder } from "../helpers/attention-pages.js";
import { buildProjections } from "../helpers/build-projections.js";
import { capture, planFacts } from "../helpers/query-plan.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

// How many records nobody can tell are about a hidden reminder of Knowledge, against a count of the stored rows.

type Row = Record<string, string | number | null>;

const A = "src/a.ts";
const B = "src/b.ts";
const START = Date.UTC(2030, 0, 1);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});
afterEach(() => void vi.useRealTimers());

const tick = (minutes = 1) => vi.setSystemTime(Date.now() + minutes * 60_000);

function randomOf(seed: number): (below: number) => number {
  let state = (seed + 1) * 2_654_435_761;
  return (below) => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 0x9e3779b9) >>> 0;
    return (state >>> 8) % below;
  };
}

interface Truth {
  readonly state: "current" | "behind" | "skipped" | "rebuilding";
  /** By Knowledge; none where it is 0. */
  readonly counts: ReadonlyMap<string, number | "pending">;
}

/** Every rule of the count in turn over whole tables: O(Knowledge x Sessions), nothing shared with the product. */
function truthOf(db: DatabaseSync): Truth {
  const all = (table: string) => db.prepare(`SELECT * FROM ${table}`).all() as Row[];
  const of = (table: string) => all(table).filter(({ name }) => name === "session_paths");
  const [stored] = of("projection_state");
  const walks = of("projection_walks");
  const queue = all("record_changes").filter(
    (row) =>
      Number(row.revision) > Number(stored?.last_revision ?? 0) &&
      ["session", "knowledge", "project_path_inputs"].includes(String(row.entity_type)),
  );
  const skips = of("projection_skips");
  const groupWalks = walks.filter((row) => row.entity_type !== "");
  const state =
    !stored || walks.length > groupWalks.length
      ? "rebuilding"
      : queue.length + groupWalks.length > 0
        ? "behind"
        : skips.length > 0
          ? "skipped"
          : "current";
  const unsettled = new Set([...queue, ...skips, ...groupWalks].map((row) => `${row.entity_type} ${row.entity_id}`));
  const live = all("sessions").filter((session) => session.voided_at === null);
  const reports = all("knowledge_feedback");
  const counts = new Map<string, number | "pending">();
  for (const k of all("knowledge")) {
    if (k.status !== "active" || k.applies_to_json === "[]" || state === "current") continue;
    if (state === "rebuilding") {
      counts.set(String(k.id), "pending");
      continue;
    }
    const reported = (kind: string) =>
      live.filter((session) =>
        reports.some((row) => row.knowledge_id === k.id && row.kind === kind && row.session_id === session.id),
      );
    const lastUse = reported("applied")
      .map((session) => String(session.completed_at))
      .sort()
      .at(-1);
    const baseline = lastUse && lastUse > String(k.created_at) ? lastUse : String(k.created_at);
    const against = reported("contradicted").filter((session) => String(session.completed_at) > (lastUse ?? ""));
    const blind = unsettled.has(`knowledge ${k.id}`) || unsettled.has(`project_path_inputs ${k.project_id}`);
    const named = (session: Row) => {
      const files = JSON.parse(String(session.changed_files_json)) as unknown[];
      // Of an unfinished index nothing is told; of a Knowledge passed over no path is known.
      const told = state === "skipped" && !unsettled.has(`knowledge ${k.id}`);
      return (
        against.includes(session) || (told && files.includes((JSON.parse(String(k.applies_to_json)) as string[])[0]))
      );
    };
    const count = live.filter(
      (session) =>
        session.project_id === k.project_id &&
        String(session.completed_at) > baseline &&
        session.id !== k.session_id &&
        (blind || unsettled.has(`session ${session.id}`)) &&
        !named(session),
    ).length;
    if (count > 0) counts.set(String(k.id), count);
  }
  return { state, counts };
}

function countsOf(db: DatabaseSync): Map<string, number | "pending"> {
  const doubt = new KnowledgeDoubtReader(db);
  const ids = (db.prepare("SELECT id FROM knowledge WHERE status = 'active'").all() as Array<{ id: string }>).map(
    ({ id }) => id,
  );
  return new Map(
    [...doubt.reminderFacts(doubt.itemsOf(ids))].flatMap(([id, { undetermined }]) =>
      undetermined === undefined ? [] : [[id, undetermined] as const],
    ),
  );
}

let keys = 0;

const sourceOf = (db: DatabaseSync, id: string) =>
  (db.prepare("SELECT session_id AS source FROM knowledge WHERE id = ?").get(id) as { source: string | null }).source;

function rule(f: Fixture, root: string, appliesTo: string[], sessionId?: string): string {
  tick();
  const saved = f.store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: `rule-${(keys += 1)}`,
      kind: "gotcha",
      title: `Synthetic rule ${keys}`,
      body: "Synthetic.",
      appliesTo,
      ...(sessionId ? { sessionId } : {}),
    },
    "agent",
  );
  if (saved.outcome !== "knowledge_recorded") throw new Error(`Could not record: ${saved.outcome}.`);
  return saved.knowledge.id;
}

function session(
  f: Fixture,
  root: string,
  changedFiles: string[],
  more: { completedAt?: string; appliedKnowledgeIds?: string[]; contradictedKnowledgeIds?: string[] } = {},
): string {
  tick();
  const saved = f.store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `session-${(keys += 1)}`,
    title: `Synthetic session ${keys}`,
    summary: "Synthetic.",
    completedAt: new Date().toISOString(),
    changedFiles,
    verification: { status: "passed" },
    workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] },
    ...more,
  });
  if (saved.outcome !== "finalized") throw new Error(`Could not finalize: ${saved.outcome}.`);
  return saved.session.id;
}

/**
 * A hidden reminder of Knowledge about `A`, and the reader of what the list says of it. A Session contradicts it: the
 * list holds that whatever the index knows, and one that is only out of date just while the index can tell.
 */
function hidden() {
  const f = fixture();
  const project = f.project("one");
  buildProjections(f.store);
  const knowledge = rule(f, project.root, [A]);
  session(f, project.root, ["docs/x.md"], { contradictedKnowledgeIds: [knowledge] });
  buildProjections(f.store);
  const listed = (view?: "suppressed") => everyReminder(f.store, { projectId: project.id, kind: "knowledge", view });
  const [item] = listed();
  f.store.updateAttentionPreference({
    projectId: project.id,
    kind: "knowledge",
    sourceId: knowledge,
    sourceRevision: item!.sourceRevision,
    expectedRevision: 0,
    action: "hide",
  });
  return { f, project, knowledge, listed };
}

describe("the records nobody can tell are about a reminder of Knowledge", () => {
  it(
    "are as many as the stored rows say, over random histories and however far the index is",
    { timeout: 120_000 },
    () => {
      const seen = { current: 0, behind: 0, skipped: 0, rebuilding: 0 };
      let largest = 0;
      let finishedAgain = 0;
      for (let seed = 0; seed < 8; seed += 1) {
        const next = randomOf(seed);
        const f = fixture();
        const projects = ["one", "two"].map((name) => f.project(name));
        buildProjections(f.store);
        const own: Array<{ rules: string[]; sessions: string[] }> = projects.map(() => ({ rules: [], sessions: [] }));
        for (let step = 0; step < 70; step += 1) {
          const at = next(2);
          const { root, id } = projects[at]!;
          const { rules, sessions } = own[at]!;
          const some = (list: readonly string[]) => list[next(Math.max(list.length, 1))];
          const action = next(20);
          const target = some(sessions);
          const about = some(rules);
          if (action < 3) {
            // A voided Session can be the source of none.
            const live = f.db.prepare("SELECT 1 FROM sessions WHERE id = ? AND voided_at IS NULL").get(target ?? "");
            rules.push(rule(f, root, next(5) ? [next(2) ? A : B] : [], live && next(2) ? target : undefined));
          } else if (action < 12) {
            const report =
              about && next(3) === 0 ? { [next(2) ? "appliedKnowledgeIds" : "contradictedKnowledgeIds"]: [about] } : {};
            const completedAt = new Date(Date.now() - next(20) * 60_000).toISOString();
            sessions.push(session(f, root, [[A], [B], [A, B], ["docs/x.md"]][next(4)]!, { completedAt, ...report }));
          } else if (action < 14 && target)
            f.store.setSessionVoid({ sessionId: target, voided: next(3) > 0, reason: "Synthetic." });
          else if (action === 14) f.store.updateProject(id, { name: `Renamed ${step}` });
          else if (action === 15 && target)
            f.db
              .prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?")
              .run(next(2) ? `["${A}",5]` : `[5]`, target);
          else if (action === 16 && target)
            f.db.prepare("UPDATE sessions SET changed_files_json = '[]' WHERE id = ?").run(target);
          else if (action === 17 && next(3) === 0)
            runImmediateTransaction(f.db, () => resetProjection(f.db, SESSION_PATHS));
          else if (action === 18 && about) {
            tick();
            // Finished again by another process, so also after a Knowledge that came from it.
            const now = new Date().toISOString();
            if (sourceOf(f.db, about)) finishedAgain += 1;
            f.db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(now, sourceOf(f.db, about));
          } else buildProjections(f.store);
          if (next(3) === 0)
            runProjectionSlice(f.db, SESSION_PATHS, next(4) ? "changes" : "walk", { maxEntities: 1 + next(4) });
          const truth = truthOf(f.db);
          const label = `seed ${seed}, step ${step}, ${truth.state}`;
          expect([...countsOf(f.db)].sort(), label).toEqual([...truth.counts].sort());
          seen[truth.state] += 1;
          for (const count of truth.counts.values()) if (count !== "pending") largest = Math.max(largest, count);
        }
      }
      for (const [state, times] of Object.entries(seen)) expect(times, state).toBeGreaterThan(20);
      expect(largest).toBeGreaterThan(5);
      expect(finishedAgain).toBeGreaterThan(5);
    },
  );

  it("are none while the index is up to date", () => {
    const { listed } = hidden();
    const [item] = listed("suppressed");
    expect(item).toBeDefined();
    expect(item).not.toHaveProperty("undetermined");
  });

  it("are the Sessions still queued, of its own project and later than it alone, while the index is behind", () => {
    const { f, project, knowledge, listed } = hidden();
    const other = f.project("two");
    buildProjections(f.store);
    // Written by another process: a write of this one catches up by itself.
    const [stored] = f.db.prepare("SELECT * FROM sessions").all() as Row[];
    const add = copyRows(f.db, "sessions", stored!);
    const write = (id: string, projectId: string, time: number) =>
      add({
        ...{ id, idempotency_key: id, external_session_id: null, project_id: projectId },
        ...{ completed_at: new Date(time).toISOString(), changed_files_json: '["docs/x.md"]' },
      });
    tick();
    write("other project", other.id, Date.now());
    write("earlier", project.id, START - 60_000);
    expect(projectionStanding(f.db, { projection: SESSION_PATHS })).toMatchObject({ behind: true });
    expect(countsOf(f.db).get(knowledge)).toBeUndefined();
    for (let index = 0; index < 3; index += 1) write(`later ${index}`, project.id, Date.now() + index);
    expect(countsOf(f.db).get(knowledge)).toBe(3);
    // The list tries to catch up first, so there it is behind only where it cannot.
    f.db.exec("PRAGMA query_only = ON");
    expect(listed("suppressed").map(({ undetermined }) => undetermined)).toEqual([3]);
    f.db.exec("PRAGMA query_only = OFF");
    expect(listed("suppressed").map(({ undetermined }) => undetermined)).toEqual([undefined]);
  });

  it("are not counted, and not said to be none, while the index is built again", () => {
    const { f, project, listed } = hidden();
    session(f, project.root, ["docs/x.md"]);
    runImmediateTransaction(f.db, () => resetProjection(f.db, SESSION_PATHS));
    expect(listed("suppressed").map(({ undetermined }) => undetermined)).toEqual(["pending"]);
    buildProjections(f.store);
    expect(listed("suppressed").map(({ undetermined }) => undetermined)).toEqual([undefined]);
  });

  it("are the Sessions passed over, and every later one of a Knowledge passed over", () => {
    const { f, project, knowledge } = hidden();
    const broken = session(f, project.root, ["docs/x.md"]);
    for (let index = 0; index < 3; index += 1) session(f, project.root, ["docs/x.md"]);
    f.db.prepare("UPDATE sessions SET changed_files_json = '[5]' WHERE id = ?").run(broken);
    buildProjections(f.store);
    expect(countsOf(f.db).get(knowledge)).toBe(1);
    // Longer than an entry list is read.
    const long = JSON.stringify([A, ...Array.from({ length: 200 }, (_, index) => `${"x".repeat(20_000)}${index}`)]);
    f.db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(long, knowledge);
    buildProjections(f.store);
    expect(f.db.prepare("SELECT reason FROM projection_skips WHERE entity_id = ?").all(knowledge)).toHaveLength(1);
    // The one that contradicts it is about it, whatever the index knows.
    expect(countsOf(f.db).get(knowledge)).toBe(4);
  });

  it("are read from the end of the queue alone, whatever was applied before", () => {
    const { f, project } = hidden();
    f.db
      .prepare("UPDATE sessions SET title = 'Synthetic', changed_files_json = '[5]' WHERE project_id = ?")
      .run(project.id);
    const statements = capture(f.db, /record_changes/, () => void countsOf(f.db)).filter(({ sql }) =>
      sql.includes("entity_id FROM"),
    );
    expect(statements).toHaveLength(1);
    expect(planFacts(f.db, statements[0]!)).toMatchObject({ unbounded: [], fullSort: false });
  });
});
