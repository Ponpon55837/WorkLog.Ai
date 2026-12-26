import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { sessionsInOrder, type SessionKeys } from "../../packages/storage/src/query/session-order.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observeReads } from "../helpers/observe-reads.js";
import { copyRows } from "../helpers/repro-fixture.js";

// The Sessions list against a truth of its own: every row read without a filter, tested one by one and sorted here. A
// history is a random run of writes (Sessions added now or in the past, completed again, voided, restored, deleted;
// projects paused and resumed), and every page of every walk is held to the state it is read in.

const HISTORIES = Number(process.env.WI_ORDER_HISTORIES ?? 2_000);
const directory = mkdtempSync(join(tmpdir(), "work-intelligence-session-order-"));
let store: WorkIntelligenceStore;
let db: DatabaseSync;
let projects: string[] = [];
let template: Record<string, unknown>;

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
};
type Filter = {
  projectId?: string;
  agentClient?: string;
  voided?: "exclude" | "only" | "include";
  verification?: "passed" | "failed";
  query?: string;
  from?: string;
  to?: string;
  timeZone?: string;
  trackedOnly?: boolean;
};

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

/** The rows the filter keeps by index keys, newest first; `tested` are those its other conditions keep. */
function truthOf(filter: Filter): { keyed: Row[]; tested(row: Row): boolean } {
  const rows = db
    .prepare(
      `SELECT s.id, s.project_id, p.status, s.agent_client, s.voided_at, s.completed_at, s.walk_seq, s.title,
         s.verification_json ->> 'status' AS verification FROM sessions s JOIN projects p ON p.id = +s.project_id`,
    )
    .all() as unknown as Row[];
  const voided = filter.voided ?? "exclude";
  const keyed = rows
    .filter((row) => !filter.trackedOnly || row.status === "tracked")
    .filter((row) => !filter.projectId || row.project_id === filter.projectId)
    .filter((row) => !filter.agentClient || row.agent_client === filter.agentClient)
    .filter((row) => voided === "include" || (row.voided_at === null) === (voided === "exclude"))
    .filter((row) => !filter.from || row.completed_at.slice(0, 10) >= filter.from)
    .filter((row) => !filter.to || row.completed_at.slice(0, 10) <= filter.to)
    .sort((a, b) =>
      a.completed_at === b.completed_at ? b.walk_seq - a.walk_seq : a.completed_at < b.completed_at ? 1 : -1,
    );
  return {
    keyed,
    tested: (row) =>
      (!filter.verification || row.verification === filter.verification) &&
      (!filter.query || row.title.toLowerCase().includes(filter.query)),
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

describe("the Sessions list in display order", () => {
  it(`gives every page the truth of its state in ${HISTORIES} random histories`, { timeout: 110_000 }, () => {
    let pages = 0;
    let budgetPages = 0;
    for (let history = 0; history < HISTORIES; history += 1) {
      const random = randomOf(history + 1);
      db.exec("BEGIN");
      const write = () => {
        const ids = (db.prepare("SELECT id FROM sessions").all() as Array<{ id: string }>).map((row) => row.id);
        const kind = random.below(ids.length < 4 ? 3 : 10);
        const id = ids.length > 0 ? random.pick(ids) : "";
        const at = day(random.below(5));
        if (kind < 4)
          add({
            project_id: random.pick(projects),
            agent_client: random.pick(["codex", "claude-code", null]),
            completed_at: at,
            voided_at: random.chance(0.25) ? at : null,
            title: random.pick(["Alpha", "Beta"]),
            verification_json: random.pick(['{"status":"passed"}', '{"status":"failed"}']),
          });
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
      for (let index = random.below(26); index > 0; index -= 1) write();
      for (let read = 0; read < 3; read += 1) {
        const filter: Filter = {
          trackedOnly: random.chance(0.85),
          voided: random.pick(["exclude", "exclude", "only", "include"]),
          ...(random.chance(0.35) ? { projectId: random.pick(projects) } : {}),
          ...(random.chance(0.45) ? { agentClient: random.pick(["codex", "claude-code", "nobody"]) } : {}),
          ...(random.chance(0.25) ? { verification: random.pick(["passed", "failed"] as const) } : {}),
          ...(random.chance(0.15) ? { query: random.pick(["alpha", "beta"]) } : {}),
          ...(random.chance(0.4)
            ? { from: day(random.below(3)).slice(0, 10), to: day(2 + random.below(3)).slice(0, 10), timeZone: "UTC" }
            : {}),
        };
        const label = `history ${history} ${JSON.stringify(filter)}`;
        // The page-number list, its total, and one Session's neighbours.
        const { keyed, tested } = truthOf(filter);
        const all = keyed.filter(tested).map((row) => row.id);
        const pageSize = 1 + random.below(4);
        const page = 1 + random.below(3);
        const listed = store.listSessionsPage({ ...filter, page, pageSize });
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
            ...(filter.agentClient ? { agentClients: [filter.agentClient] } : {}),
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
            from: undefined,
            to: undefined,
            trackedOnly: filter.trackedOnly && !filter.projectId,
          })
            .keyed.map((row) => row.id)
            .reverse(),
        );
        if (all.length > 0) {
          const place = random.below(all.length);
          const near = store.getAdjacentSessions({ ...filter, sessionId: all[place]! });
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
        const tests = filter.verification !== undefined || filter.query !== undefined;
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
          const answer = store.listSessionsByCursor(filter, { cursor, limit, examine } as { limit: number });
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
          if (random.chance(0.4)) write();
        }
      }
      db.exec("ROLLBACK");
    }
    expect(pages).toBeGreaterThan(HISTORIES);
    expect(budgetPages).toBeGreaterThan(HISTORIES / 20);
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
  });
});
