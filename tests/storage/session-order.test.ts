import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { sessionsInOrder, type SessionKeys } from "../../packages/storage/src/query/session-order.js";
import { storedCallerNames } from "../../packages/storage/src/secret-redaction.js";
import type { SessionListOptions, SessionRepository } from "../../packages/storage/src/session-repository.js";
import { runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observeReads } from "../helpers/observe-reads.js";
import { copyRows } from "../helpers/repro-fixture.js";

// The Sessions list against a truth of its own: every row read without a filter, tested one by one and sorted here. A
// history is a random run of writes (Sessions added now or in the past, completed again, voided, restored, deleted;
// projects paused and resumed; between two pages also imported), and every page of every walk is held to the state it
// is read in. The repository is read directly: the start-day and update-day filters are the report's, not a list's.

const HISTORIES = Number(process.env.WI_ORDER_HISTORIES ?? 2_000);
const SEED = Number(process.env.WI_ORDER_SEED ?? 0);
/** One Agent client as given and as stored since names are masked: a filter by the given name reads both. */
const MASKED_AGENT = `codex ghp_${"a1B2".repeat(9)}`;
const AGENTS = ["codex", "claude-code", ...storedCallerNames(MASKED_AGENT)];
const directory = mkdtempSync(join(tmpdir(), "work-intelligence-session-order-"));
let store: WorkIntelligenceStore;
let db: DatabaseSync;
let projects: string[] = [];
let template: Record<string, unknown>;
let exported: Record<string, unknown>;

type Row = {
  id: string;
  project_id: string;
  status: string;
  agent_client: string | null;
  voided_at: string | null;
  completed_at: string;
  walk_seq: number;
  verification: string;
  title: string;
  started_at: string | null;
  created_at: string;
  updated_at: string;
  commit_sha: string | null;
};
type Filter = SessionListOptions & { verification?: "passed" | "failed" | "in_progress" };

const day = (index: number) => new Date(Date.UTC(2026, 0, 1 + index)).toISOString();

function randomOf(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, pick: <T>(list: readonly T[]) => list[below(list.length)]!, chance: (p: number) => next() < p };
}

type CalendarRange = NonNullable<SessionListOptions["completedIn"]>;

/** A range with both ends, as the histories here make them. */
const between = (start: string, end: string) => ({ start, end }) as CalendarRange;
const within = (at: string, range: CalendarRange | undefined) => !range || (at >= range.start! && at < range.end!);

/** The rows the filter keeps by index keys, newest first; `tested` are those its other conditions keep. */
function truthOf(filter: Filter): { keyed: Row[]; tested(row: Row): boolean } {
  const rows = db
    .prepare(
      `SELECT s.id, s.project_id, p.status, s.agent_client, s.voided_at, s.completed_at, s.walk_seq, s.title,
         s.started_at, s.created_at, s.updated_at, s.commit_sha, s.verification_json ->> 'status' AS verification FROM sessions s JOIN projects p ON p.id = +s.project_id`,
    )
    .all() as unknown as Row[];
  const voided = filter.voided ?? "exclude";
  const keyed = rows
    .filter((row) => !filter.trackedOnly || row.status === "tracked")
    .filter((row) => !filter.projectId || row.project_id === filter.projectId)
    .filter((row) => !filter.agentClient || storedCallerNames(filter.agentClient).includes(row.agent_client!))
    .filter((row) => voided === "include" || (row.voided_at === null) === (voided === "exclude"))
    .filter((row) => within(row.completed_at, filter.completedIn))
    .sort((a, b) =>
      a.completed_at === b.completed_at ? b.walk_seq - a.walk_seq : a.completed_at < b.completed_at ? 1 : -1,
    );
  return {
    keyed,
    tested: (row) =>
      (!filter.verification || row.verification === filter.verification) &&
      (!filter.inProgress || (row.verification === "in_progress") === (filter.inProgress === "only")) &&
      (!filter.query || row.title.toLowerCase().includes(filter.query)) &&
      (!filter.commitSha || Boolean(row.commit_sha?.toLowerCase().startsWith(filter.commitSha))) &&
      (!filter.startedIn || (row.started_at !== null && within(row.started_at, filter.startedIn))) &&
      (!filter.updatedIn ||
        (within(row.updated_at, filter.updatedIn) && Date.parse(row.updated_at) > Date.parse(row.created_at) + 60_000)),
  };
}

beforeAll(() => {
  store = new WorkIntelligenceStore(join(directory, "order.sqlite"));
  db = store.databaseHandle;
  projects = [0, 1, 2, 3].map((index) => {
    const root = join(directory, `project-${index}`);
    mkdirSync(root);
    const { id } = store.addProject(`Project ${index}`, root);
    store.updateProject(id, { status: "tracked" });
    return id;
  });
  const seeded = store.finalizeSession({
    projectRoot: join(directory, "project-0"),
    idempotencyKey: "seed",
    title: "Seed",
    summary: "Seed.",
    completedAt: day(0),
    workSummary: { outcomes: ["Outcome"], scope: [], decisions: [], verification: [], nextSteps: [] },
    verification: { status: "passed" },
  });
  if (seeded.outcome !== "finalized") throw new Error(seeded.outcome);
  template = db.prepare("SELECT * FROM sessions WHERE id = ?").get(seeded.session.id) as Record<string, unknown>;
  const bundle = store.exportProjectData({ type: "project", projectId: projects[0]! });
  exported = bundle.tables.sessions[0] as Record<string, unknown>;
  db.prepare("DELETE FROM sessions").run();
});

afterAll(() => {
  store.close();
  rmSync(directory, { recursive: true, force: true });
});

let serial = 0;
function add(change: Record<string, unknown>) {
  serial += 1;
  const id = `order-${serial}`;
  copyRows(db, "sessions", template)({ id, idempotency_key: id, external_session_id: null, ...change });
}

/** Sessions of one project as another computer's export brings them: a real import, which needs no open transaction. */
function importSessions(projectId: string, changes: ReadonlyArray<Record<string, unknown>>) {
  const bundle = store.exportProjectData({ type: "project", projectId });
  const tables = Object.fromEntries(Object.keys(bundle.tables).map((name) => [name, [] as unknown[]]));
  tables.projects = bundle.tables.projects;
  tables.sessions = changes.map((change) => {
    serial += 1;
    const id = `order-${serial}`;
    // The columns an export carries, which are not all the table has.
    const given: Record<string, unknown> = { ...exported };
    for (const column of Object.keys(given)) if (column in change) given[column] = change[column];
    return { ...given, id, idempotency_key: id, external_session_id: null, project_id: projectId };
  });
  store.importProjectData({ bundle: { ...bundle, tables }, remap: [] } as never);
}

describe("the Sessions list in display order", () => {
  it(`gives every page the truth of its state in ${HISTORIES} random histories`, { timeout: 110_000 }, () => {
    let pages = 0;
    let budgetPages = 0;
    let imports = 0;
    const repository = (store as unknown as { sessions: SessionRepository }).sessions;
    const read = <T>(operation: () => T) => runReadTransaction(db, operation);
    for (let history = 0; history < HISTORIES; history += 1) {
      const random = randomOf(SEED + history + 1);
      db.exec("BEGIN");
      let imported = false;
      const instant = (at: string, minutes: number) => new Date(Date.parse(at) + minutes * 60_000).toISOString();
      const row = () => {
        const at = day(random.below(5));
        const created = day(random.below(5));
        return {
          agent_client: random.pick([...AGENTS, null]),
          completed_at: at,
          started_at: random.chance(0.5) ? day(random.below(5)) : null,
          created_at: created,
          updated_at: random.chance(0.5) ? instant(created, random.pick([0, 1, 2, 1440])) : created,
          commit_sha: random.pick(["abc1234", "ABC9999", "def0000", null]),
          voided_at: random.chance(0.25) ? at : null,
          title: random.pick(["Alpha", "Beta"]),
          verification_json: random.pick(['{"status":"passed"}', '{"status":"failed"}', '{"status":"in_progress"}']),
        };
      };
      const write = () => {
        const ids = (db.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>).map((each) => each.id);
        const kind = random.below(ids.length < 4 ? 3 : 10);
        const id = ids.length > 0 ? random.pick(ids) : "";
        const at = day(random.below(5));
        if (kind < 4) add({ ...row(), project_id: random.pick(projects) });
        else if (kind === 4) db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at, id);
        else if (kind === 5) db.prepare("UPDATE sessions SET voided_at = NULL WHERE id = ?").run(id);
        else if (kind === 6) db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?").run(at, id);
        else if (kind === 7) db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
        else
          db.prepare("UPDATE projects SET status = ? WHERE id = ?").run(
            kind === 8 ? "paused" : "tracked",
            random.pick(projects),
          );
      };
      // An import reads and backs up outside any transaction: the history commits, and cleans up after itself.
      const bring = () => {
        db.exec("COMMIT");
        const target = random.pick(projects);
        db.prepare("UPDATE projects SET status = 'tracked' WHERE id = ?").run(target);
        importSessions(target, [row(), row()]);
        db.exec("BEGIN");
        imported = true;
        imports += 1;
      };
      for (let index = random.below(26); index > 0; index -= 1) write();
      for (let walk = 0; walk < 3; walk += 1) {
        const range = () => between(day(random.below(3)), day(2 + random.below(3)));
        const filter: Filter = {
          trackedOnly: random.chance(0.85),
          voided: random.pick(["exclude", "exclude", "only", "include"]),
          ...(random.chance(0.35) ? { projectId: random.pick(projects) } : {}),
          ...(random.chance(0.45) ? { agentClient: random.pick([...AGENTS, "nobody"]) } : {}),
          ...(random.chance(0.2) ? { verification: random.pick(["passed", "failed", "in_progress"] as const) } : {}),
          ...(random.chance(0.12) ? { inProgress: random.pick(["exclude", "only"] as const) } : {}),
          ...(random.chance(0.15) ? { query: random.pick(["alpha", "beta"]) } : {}),
          ...(random.chance(0.1) ? { commitSha: random.pick(["abc", "def0000"]) } : {}),
          ...(random.chance(0.1) ? { startedIn: range() } : {}),
          ...(random.chance(0.1) ? { updatedIn: range() } : {}),
          ...(random.chance(0.4) ? { completedIn: range() } : {}),
        };
        const label = `history ${history} ${JSON.stringify(filter)}`;
        // The page-number list, its total, and one Session's neighbours.
        const { keyed, tested } = truthOf(filter);
        const all = keyed.filter(tested).map((row) => row.id);
        const pageSize = 1 + random.below(4);
        const page = 1 + random.below(3);
        const listed = read(() => repository.listPage({ ...filter, page, pageSize }));
        if (listed.outcome !== "sessions") throw new Error(listed.outcome);
        expect(listed.pageInfo.total, label).toBe(all.length);
        const first = (listed.pageInfo.page - 1) * pageSize;
        expect(
          listed.items.map((item) => item.id),
          label,
        ).toEqual(all.slice(first, first + pageSize));
        // The keys alone, oldest first: the reverse of the truth.
        const oldest = sessionsInOrder(
          {
            projects: filter.projectId ? { id: filter.projectId } : filter.trackedOnly ? "tracked" : "all",
            voided: filter.voided ?? "exclude",
            ...(filter.agentClient ? { agentClients: storedCallerNames(filter.agentClient) } : {}),
          },
          { direction: "asc" },
        );
        const ascending = db.prepare(`SELECT s.id FROM ${oldest.from}`).all(...oldest.parameters) as Array<{
          id: string;
        }>;
        expect(
          ascending.map((row) => row.id),
          label,
        ).toEqual(
          truthOf({
            ...filter,
            completedIn: undefined,
            trackedOnly: filter.trackedOnly && !filter.projectId,
          })
            .keyed.map((row) => row.id)
            .reverse(),
        );
        if (all.length > 0 && !filter.commitSha) {
          const place = random.below(all.length);
          const near = read(() => repository.adjacent(all[place]!, filter));
          expect(near, label).toMatchObject({
            previousId: all[place - 1] ?? null,
            nextId: all[place + 1] ?? null,
            position: place + 1,
            total: all.length,
          });
        }
        // The cursor list, with writes between its pages.
        const limit = 1 + random.below(4);
        const examine = 1 + random.below(6);
        // A commit prefix names its rows, so no page of it is cut by work.
        const tests =
          !filter.commitSha &&
          [filter.verification, filter.inProgress, filter.query, filter.startedIn, filter.updatedIn].some(Boolean);
        let cursor: string | undefined;
        let after: Row | undefined;
        for (let step = 0; step < 60; step += 1) {
          const state = truthOf(filter);
          const rest = state.keyed.filter(
            (row) =>
              after === undefined ||
              row.completed_at < after.completed_at ||
              (row.completed_at === after.completed_at && row.walk_seq < after.walk_seq),
          );
          const examined = tests ? rest.slice(0, examine) : rest;
          const matches = examined.filter(state.tested);
          const request = { cursor, limit, examine };
          const answer = read(() => repository.listByCursor(filter, request));
          if (answer.outcome !== "sessions") throw new Error(`${label}: ${JSON.stringify(answer)}`);
          pages += 1;
          expect(
            answer.items.map((item) => item.id),
            label,
          ).toEqual(matches.slice(0, limit).map((row) => row.id));
          const { completeness } = answer;
          const goesOn = matches.length > limit || rest.length > examined.length;
          expect(completeness.state, label).toBe(goesOn ? "partial" : "complete");
          if (completeness.state !== "partial" || !("nextCursor" in completeness)) break;
          const full = matches.length > limit;
          expect(completeness.reason, label).toBe(full ? "page_limit" : "work_budget");
          if (!full) budgetPages += 1;
          after = full ? matches[limit - 1] : examined[examined.length - 1];
          cursor = completeness.nextCursor;
          if (random.chance(0.01)) bring();
          else if (random.chance(0.4)) write();
        }
      }
      db.exec("ROLLBACK");
      if (imported) {
        db.exec("DELETE FROM sessions");
        db.prepare("UPDATE projects SET status = 'tracked'").run();
      }
    }
    expect(imports).toBeGreaterThan(0);
    expect(pages).toBeGreaterThan(HISTORIES);
    expect(budgetPages).toBeGreaterThan(HISTORIES / 20);
  });

  it("goes on through rows that share their time, in a read that tests each row", () => {
    db.exec("BEGIN");
    // Three rows at each time, and only the oldest passes: the rounds (2 keys, then 4, ...) end inside a time, so the
    // next one reads both seeks.
    for (let index = 0; index < 12; index += 1)
      add({
        project_id: projects[0],
        completed_at: day(Math.floor(index / 3)),
        voided_at: null,
        verification_json: index === 0 ? '{"status":"passed"}' : '{"status":"failed"}',
      });
    const filter = { projectId: projects[0]!, verification: "passed" as const };
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const answer = store.listSessionsByCursor(filter, { cursor, limit: 1 });
      if (answer.outcome !== "sessions") throw new Error(answer.outcome);
      ids.push(...answer.items.map((item) => item.id));
      cursor = "nextCursor" in answer.completeness ? answer.completeness.nextCursor : undefined;
    } while (cursor);
    const { keyed, tested } = truthOf(filter);
    expect(ids).toEqual(keyed.filter(tested).map((row) => row.id));
    expect(ids).toHaveLength(1);
    db.exec("ROLLBACK");
  });

  it("pages through 2,001 Sessions of one time without a gap or a repeat, and always goes on", () => {
    db.exec("BEGIN");
    // One more than a page by cursor examines. Only the first added, which the list reaches last, passed.
    for (let index = 0; index < 2_001; index += 1)
      add({
        project_id: projects[index % 3],
        completed_at: day(1),
        voided_at: null,
        verification_json: index === 0 ? '{"status":"passed"}' : '{"status":"failed"}',
      });
    const walk = (filter: Filter, limit: number) => {
      const ids: string[] = [];
      const cursors: string[] = [];
      let cursor: string | undefined;
      do {
        const answer = store.listSessionsByCursor(filter, { cursor, limit });
        if (answer.outcome !== "sessions") throw new Error(answer.outcome);
        ids.push(...answer.items.map((item) => item.id));
        cursor = "nextCursor" in answer.completeness ? answer.completeness.nextCursor : undefined;
        if (cursor) cursors.push(cursor);
      } while (cursor && cursors.length < 100);
      expect(cursor).toBeUndefined();
      expect(new Set(cursors).size).toBe(cursors.length);
      return { ids, pages: cursors.length + 1 };
    };
    const numbered = (filter: Filter) => {
      const ids: string[] = [];
      for (let page = 1, total = 1; ids.length < total; page += 1) {
        const answer = store.listSessionsPage({ ...filter, page, pageSize: 100 });
        if (answer.outcome !== "sessions" || answer.items.length === 0) throw new Error("a page ended the walk");
        ids.push(...answer.items.map((item) => item.id));
        total = answer.pageInfo!.total;
      }
      return ids;
    };
    for (const scope of [{ trackedOnly: true }, { projectId: projects[0]! }])
      for (const verification of [undefined, "failed", "passed"] as const) {
        const filter = { ...scope, ...(verification ? { verification } : {}) };
        const { keyed, tested } = truthOf(filter);
        const truth = keyed.filter(tested).map((row) => row.id);
        expect(walk(filter, 50).ids, JSON.stringify(filter)).toEqual(truth);
        expect(numbered(filter), JSON.stringify(filter)).toEqual(truth);
      }
    // 2,000 rows that do not pass fill the first page's bound: it is empty and goes on.
    expect(walk({ trackedOnly: true, verification: "passed" }, 50)).toMatchObject({ pages: 2, ids: { length: 1 } });
    db.exec("ROLLBACK");
  });

  it("counts and chooses a page by verification state from the index, and reads only the page's rows", () => {
    db.exec("BEGIN");
    for (let index = 0; index < 60; index += 1)
      add({
        project_id: projects[index % 3],
        completed_at: day(index % 5),
        voided_at: index % 7 === 0 ? day(6) : null,
        verification_json: `{"status":"${index % 2 === 0 ? "passed" : "in_progress"}"}`,
      });
    const states = [{ verification: "passed" }, { inProgress: "only" }, { inProgress: "exclude" }] as const;
    const scopes = [{ trackedOnly: true }, { projectId: projects[0]! }, { voided: "include" }] as const;
    for (const filter of scopes.flatMap((scope) => states.map((state) => ({ ...scope, ...state })))) {
      const { result, reads } = observeReads(db, () => store.listSessionsPage({ ...filter, page: 2, pageSize: 5 }));
      const label = JSON.stringify(filter);
      const { keyed, tested } = truthOf(filter);
      const truth = keyed.filter(tested).map((row) => row.id);
      if (result.outcome !== "sessions") throw new Error(result.outcome);
      expect(result.pageInfo!.total, label).toBe(truth.length);
      expect(
        result.items.map((item) => item.id),
        label,
      ).toEqual(truth.slice(5, 10));
      const listed = reads.filter(({ sql }) => sql.includes("idx_sessions_project_voided_completed"));
      expect(listed, label).toHaveLength(2);
      for (const { plan } of listed)
        expect(plan, label).toContain("USING COVERING INDEX idx_sessions_project_voided_completed");
      expect(listed[1]!.rows, label).toBe(truth.slice(5, 10).length);
    }
    db.exec("ROLLBACK");
  });

  it.skipIf(!vmStepsAvailable())("reads no row its keys reject, and one seek more per tracked project (E1-E4)", () => {
    const live = { completed_at: day(2), agent_client: "codex", voided_at: null };
    const steps = (grow: () => void): number[] => {
      db.exec("BEGIN");
      for (let index = 0; index < 60; index += 1) add({ ...live, project_id: projects[index % 3] });
      for (let index = 0; index < 60; index += 1) add({ ...live, project_id: projects[index % 3], voided_at: day(2) });
      db.prepare("UPDATE projects SET status = 'paused' WHERE id = ?").run(projects[3]!);
      grow();
      const scopes: SessionKeys["projects"][] = ["tracked", { id: projects[0]! }];
      const cost = scopes.flatMap((scope) =>
        (["exclude", "only"] as const).flatMap((voided) =>
          [undefined, ["codex"]].map((agentClients) => {
            const { from, parameters } = sessionsInOrder(
              { projects: scope, voided, ...(agentClients ? { agentClients } : {}) },
              { completed: { from: day(1), before: day(4) } },
            );
            const { reads } = observeReads(db, () =>
              db.prepare(`SELECT s.id FROM ${from} LIMIT 10`).all(...parameters),
            );
            expect(reads).toHaveLength(1);
            expect(reads[0]!.rows).toBe(10);
            return reads[0]!.vmSteps!;
          }),
        ),
      );
      db.exec("ROLLBACK");
      return cost;
    };
    const many = (change: Record<string, unknown>) => () => {
      for (let index = 0; index < 300; index += 1) add({ project_id: projects[index % 3], ...live, ...change });
    };
    const base = steps(() => undefined);
    // Outside the range, after the page, and a paused project's rows before the page.
    expect(steps(many({ completed_at: day(0) })), "out of range").toEqual(base);
    expect(steps(many({ completed_at: day(1) })), "after the page").toEqual(base);
    expect(steps(many({ completed_at: day(3), project_id: projects[3] })), "paused project").toEqual(base);
    // Rows before the page that one key rejects: the reads that name the key do not see them.
    const reading = (keep: (voided: string, agent: boolean) => boolean, cost: number[]) =>
      cost.filter((_, index) => keep(index % 4 < 2 ? "exclude" : "only", index % 2 === 1));
    const voidedFront = steps(many({ completed_at: day(3), voided_at: day(3) }));
    expect(
      reading((voided) => voided === "exclude", voidedFront),
      "voided",
    ).toEqual(reading((voided) => voided === "exclude", base));
    const liveFront = steps(many({ completed_at: day(3) }));
    expect(
      reading((voided) => voided === "only", liveFront),
      "live",
    ).toEqual(reading((voided) => voided === "only", base));
    const agentFront = steps(many({ completed_at: day(3), agent_client: "claude-code" }));
    expect(
      reading((_, agent) => agent, agentFront),
      "another Agent",
    ).toEqual(reading((_, agent) => agent, base));

    // A step of the merge starts at the key before it alone: a second bound on that side (the range's near end) would
    // let SQLite seek from that one instead, and every step would pass over all the rows handed over so far.
    // Rows at one time (each step seeks past the key at that time) and at times of their own (it seeks beyond it).
    const at = (index: number) => new Date(Date.parse(day(3)) + index * 1000).toISOString();
    for (const [name, time] of [
      ["one time", () => day(3)],
      ["times of their own", at],
    ] as const) {
      db.exec("BEGIN");
      for (let index = 0; index < 300; index += 1)
        add({ ...live, project_id: projects[index % 3], completed_at: time(index) });
      const handed = [60, 120, 180].map((limit) => {
        const { from, parameters } = sessionsInOrder(
          { projects: "tracked", voided: "exclude" },
          { completed: { before: day(4) }, limit },
        );
        const { reads } = observeReads(db, () => db.prepare(`SELECT s.id FROM ${from}`).all(...parameters));
        expect(reads[0]!.rows).toBe(limit);
        return reads[0]!.vmSteps!;
      });
      db.exec("ROLLBACK");
      const [first, second, third] = handed as [number, number, number];
      expect(third - second, `${name} ${handed}`).toBeLessThan((second - first) * 1.1);
    }
  });
});
