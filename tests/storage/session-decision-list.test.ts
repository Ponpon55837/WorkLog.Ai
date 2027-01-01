import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  SESSION_DECISION_LIST_STATUSES,
  SESSION_DECISION_ORIGINS,
  SESSION_DECISION_REVIEW_STATUSES,
  type ListSessionDecisionsInput,
  type SessionDecisionListResult,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { observeReads } from "../helpers/observe-reads.js";
import { randomFrom } from "../helpers/random-text.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const HOUR = 3_600_000;
const BASE = Date.UTC(2026, 0, 10);
const WORDS = ["cart", "Refund", "invoice", "ledger", "使用者", "100%", "a_b"];

type Row = Record<string, string | number | null>;

interface World {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  roots: string[];
  projects: string[];
}

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

/** Two tracked projects and a paused one, in a file that a second connection writes rows to. */
function world(): World {
  const directory = makeTemporaryDirectory("work-intelligence-decision-list-");
  cleanups.push(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, "work.sqlite");
  const store = new WorkIntelligenceStore(path);
  cleanups.push(() => store.close());
  const roots = ["one", "two", "paused"].map((name) => makeTemporaryDirectory(`${name}-`, directory));
  const projects = roots.map((root, index) => {
    const project = store.addProject(`Fictional ${index}`, root);
    store.updateProject(project.id, { status: index < 2 ? "tracked" : "paused" });
    return project.id;
  });
  const db = new DatabaseSync(path);
  cleanups.push(() => db.close());
  return { store, db, roots, projects };
}

function insert(db: DatabaseSync, table: string, row: Row): void {
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(
    ...Object.values(row),
  );
}

function addSession(db: DatabaseSync, id: string, projectId: string, at: number, voided = false): void {
  const time = new Date(at).toISOString();
  insert(db, "sessions", {
    id,
    project_id: projectId,
    idempotency_key: id,
    title: `Session ${id}`,
    summary: "Fictional work.",
    status: "finalized",
    completed_at: time,
    created_at: time,
    updated_at: time,
    voided_at: voided ? time : null,
    changed_files_json: "[]",
    verification_json: "{}",
  });
}

function addDecision(db: DatabaseSync, sessionId: string, projectId: string, position: number, more: Row = {}): void {
  insert(db, "session_decisions", {
    id: `${sessionId}-d${position}`,
    session_id: sessionId,
    project_id: projectId,
    position,
    text: "Use the cart total.",
    origin: "user_requested",
    review_status: "confirmed",
    ...more,
  });
}

function addItem(db: DatabaseSync, sessionId: string, projectId: string, position: number, status: string): void {
  const time = new Date(BASE).toISOString();
  insert(db, "outstanding_items", {
    id: `${sessionId}-i${position}`,
    source_session_id: sessionId,
    project_id: projectId,
    position,
    text: `Next ${position}`,
    status,
    created_at: time,
    updated_at: time,
  });
}

/** Rows of every state the list has to tell apart, many of them completed at the same instant. */
function randomRows({ db, projects }: World, random: (bound: number) => number, sessions: number): void {
  const pick = <T>(values: readonly T[]): T => values[random(values.length)]!;
  db.exec("BEGIN");
  for (let index = 0; index < sessions; index += 1) {
    const [id, projectId] = [`s${index}`, pick(projects)];
    addSession(db, id, projectId, BASE + random(40) * 3 * HOUR, random(100) < 15);
    for (let position = 0; position < random(6); position += 1) {
      const reviewed = random(100) < 40;
      addDecision(db, id, projectId, position, {
        text: Array.from({ length: 1 + random(4) }, () => pick(WORDS)).join(" "),
        origin: pick(SESSION_DECISION_ORIGINS),
        review_status: pick(SESSION_DECISION_REVIEW_STATUSES),
        reviewed_at: reviewed && random(100) < 80 ? new Date(BASE + random(9) * HOUR).toISOString() : null,
        reviewed_by: reviewed ? pick(["user", "agent"]) : null,
        retired_at: random(100) < 20 ? new Date(BASE).toISOString() : null,
      });
    }
    for (let position = 0; position < random(4); position += 1)
      addItem(db, id, projectId, position, pick(["pending", "completed", "not_needed"]));
  }
  db.exec("COMMIT");
}

/** What the list must hold, from whole tables read without a condition and filtered here. */
function truthOf({ db, projects }: World, input: ListSessionDecisionsInput & { project?: number }) {
  const table = (name: string) => db.prepare(`SELECT * FROM ${name}`).all() as Row[];
  const sessions = new Map(table("sessions").map((row) => [row.id, row]));
  const items = table("outstanding_items");
  const dayOf = (instant: string) =>
    new Date(Date.parse(instant) + (input.timeZone === "Asia/Taipei" ? 8 * HOUR : 0)).toISOString().slice(0, 10);
  const inScope = input.project === undefined ? projects.slice(0, 2) : [projects[input.project]];
  const words = (input.q ?? "").toLowerCase().split(" ").filter(Boolean);
  const reads = (row: Row) =>
    row.review_status === "pending" && row.origin !== "agent_autonomous" ? "confirmed" : row.review_status;
  const matched = table("session_decisions").filter((row) => {
    const session = sessions.get(row.session_id)!;
    const day = dayOf(String(session.completed_at));
    const status = input.status ?? "pending";
    return (
      inScope.includes(String(row.project_id)) &&
      session.voided_at === null &&
      (input.retired === "include" || (row.retired_at !== null) === (input.retired === "only")) &&
      (status === "all" ||
        (status === "agent_reviewed"
          ? row.origin === "agent_autonomous" && row.reviewed_by === "agent"
          : reads(row) === status)) &&
      (input.from === undefined || day >= input.from) &&
      (input.to === undefined || day <= input.to) &&
      words.every((word) => String(row.text).toLowerCase().includes(word))
    );
  });
  const listed = matched.filter((row) => input.origin === undefined || row.origin === input.origin);
  const time = (row: Row) =>
    input.status === "agent_reviewed" ? (row.reviewed_at ?? "") : sessions.get(row.session_id)!.completed_at;
  listed.sort((a, b) => {
    if (time(a) !== time(b)) return String(time(a)) < String(time(b)) ? 1 : -1;
    const [one, other] = [sessions.get(a.session_id)!, sessions.get(b.session_id)!];
    return Number(other.walk_seq) - Number(one.walk_seq) || Number(a.position) - Number(b.position);
  });
  return {
    items: listed.map((row) => ({
      id: row.id,
      reviewStatus: reads(row),
      sessionTitle: sessions.get(row.session_id)!.title,
      open: items.filter((item) => item.source_session_id === row.session_id && item.status === "pending").length,
    })),
    unspecified: matched.filter((row) => row.origin === "unspecified").length,
  };
}

function read(store: WorkIntelligenceStore, input: ListSessionDecisionsInput): SessionDecisionListResult {
  const result = store.listSessionDecisions(input);
  if (result.outcome !== "session_decisions") throw new Error(`Expected a list, got ${result.outcome}.`);
  return result;
}

function nextOf({ completeness }: SessionDecisionListResult): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function walk(store: WorkIntelligenceStore, input: ListSessionDecisionsInput): SessionDecisionListResult[] {
  const pages: SessionDecisionListResult[] = [];
  for (let cursor: string | undefined; ;) {
    const page = read(store, { ...input, cursor });
    pages.push(page);
    if (page.completeness.state === "complete") return pages;
    cursor = nextOf(page);
    if (!cursor) throw new Error("An unfinished page has a cursor.");
  }
}

function expectTruth(at: World, { project, ...filters }: ListSessionDecisionsInput & { project?: number }): number {
  const truth = truthOf(at, { project, ...filters });
  const input = { ...filters, ...(project === undefined ? {} : { projectId: at.projects[project] }) };
  const label = JSON.stringify({ project, ...filters });
  const pages = walk(at.store, input);
  expect(
    pages.flatMap((page) =>
      page.items.map(({ id, reviewStatus, sessionTitle, sessionOpenItemCount: open }) => ({
        id,
        reviewStatus,
        sessionTitle,
        open,
      })),
    ),
    label,
  ).toEqual(truth.items);
  expect([pages[0]!.total, pages[0]!.unspecifiedOriginCount], label).toEqual([truth.items.length, truth.unspecified]);
  for (const page of pages.slice(1)) {
    expect(page).not.toHaveProperty("total");
    expect(page).not.toHaveProperty("unspecifiedOriginCount");
  }
  return truth.items.length;
}

describe("the decision list", () => {
  it("lists exactly the decisions each filter and any mix of filters matches, in order, with their true counts", () => {
    const random = randomFrom(20260926);
    const at = world();
    randomRows(at, random, 160);
    const choices: { [Key in keyof ListSessionDecisionsInput | "project"]?: readonly unknown[] } = {
      project: [0, 1],
      origin: SESSION_DECISION_ORIGINS,
      status: SESSION_DECISION_LIST_STATUSES,
      retired: ["exclude", "include", "only"],
      from: ["2026-01-09", "2026-01-11", "2026-01-13"],
      to: ["2026-01-13", "2026-01-14", "2026-01-20"],
      q: ["cart", "refund INVOICE", "使用者", "100%", "a_b", "absent"],
      timeZone: ["UTC", "Asia/Taipei"],
    };
    const cases: Array<ListSessionDecisionsInput & { project?: number }> = [{ timeZone: "UTC", status: "all" }];
    for (const [key, values] of Object.entries(choices))
      for (const value of values) cases.push({ timeZone: "UTC", status: "all", [key]: value });
    for (let round = 0; round < 250; round += 1) {
      const picked = Object.entries(choices).flatMap(([key, values]) =>
        random(100) < 50 ? [[key, values[random(values.length)]] as const] : [],
      );
      cases.push({ timeZone: "UTC", limit: 1 + random(30), ...Object.fromEntries(picked) });
    }
    const sizes = cases.map((filters) => expectTruth(at, filters));
    // The mixes are not all empty, so the comparison says something.
    expect(sizes.filter((size) => size > 0).length).toBeGreaterThan(cases.length / 3);
  });

  it("holds at no row, one, one page and one more, and finds the last of 2,001", () => {
    const at = world();
    const [projectId] = at.projects as [string];
    expect(expectTruth(at, { status: "all", timeZone: "UTC" })).toBe(0);
    const empty = read(at.store, { status: "all" });
    expect(empty).toMatchObject({
      items: [],
      total: 0,
      unspecifiedOriginCount: 0,
      completeness: { state: "complete" },
    });
    let written = 0;
    const growTo = (count: number) => {
      at.db.exec("BEGIN");
      for (; written < count; written += 1) {
        addSession(at.db, `n${written}`, projectId, BASE - written * HOUR);
        addDecision(at.db, `n${written}`, projectId, 0, { text: written === 2_000 ? "Keep the rarebird." : "Cart." });
      }
      at.db.exec("COMMIT");
    };
    for (const count of [1, 50, 51]) {
      growTo(count);
      expect(expectTruth(at, { status: "all", timeZone: "UTC", limit: 50 })).toBe(count);
      expect(walk(at.store, { status: "all", limit: 50 })).toHaveLength(count > 50 ? 2 : 1);
    }
    growTo(2_001);
    // The rows were written past the store, so no search index holds them: the words are read from the decisions.
    const found = read(at.store, { status: "all", q: "RAREBIRD" });
    expect(found).toMatchObject({ total: 1, completeness: { state: "complete" } });
    expect(found.items.map((item) => item.id)).toEqual(["n2000-d0"]);
    expect(read(at.store, { status: "all" }).total).toBe(2_001);
  });

  it("goes on inside a Session, and refuses a cursor once any filter changed", () => {
    const at = world();
    const [projectId, other] = at.projects as [string, string];
    addSession(at.db, "many", projectId, BASE);
    for (let position = 0; position < 5; position += 1) addDecision(at.db, "many", projectId, position);
    addSession(at.db, "elsewhere", other, BASE);
    addDecision(at.db, "elsewhere", other, 0);
    const input: ListSessionDecisionsInput = { status: "all", limit: 2 };
    expect(walk(at.store, input).map((page) => page.items.map((item) => item.position))).toEqual([
      [0, 0],
      [1, 2],
      [3, 4],
    ]);
    const cursor = nextOf(read(at.store, input));
    expect(cursor).toBeDefined();
    // Another page size is the same list.
    expect(read(at.store, { ...input, limit: 4, cursor }).items).toHaveLength(4);
    const changes: ListSessionDecisionsInput[] = [
      { projectId },
      { origin: "user_requested" },
      { status: "confirmed" },
      { status: "agent_reviewed" },
      { retired: "include" },
      { from: "2026-01-01" },
      { to: "2026-02-01" },
      { q: "cart" },
    ];
    for (const change of changes)
      expect(at.store.listSessionDecisions({ ...input, ...change, cursor }), JSON.stringify(change)).toMatchObject({
        outcome: "invalid_cursor",
      });
    const reviewed: ListSessionDecisionsInput = { status: "agent_reviewed", limit: 1 };
    for (const position of [5, 6])
      addDecision(at.db, "many", projectId, position, {
        origin: "agent_autonomous",
        reviewed_by: "agent",
        reviewed_at: new Date(BASE).toISOString(),
      });
    const next = nextOf(read(at.store, reviewed));
    expect(next).toBeDefined();
    expect(
      at.store.listSessionDecisions({
        ...reviewed,
        from: "2026-01-01",
        cursor: next,
      }),
    ).toMatchObject({ outcome: "invalid_cursor", reason: "other_query" });
  });

  it("reads its page and its counts from one snapshot, and writes nothing", () => {
    const at = world();
    const [projectId] = at.projects as [string];
    addSession(at.db, "before", projectId, BASE);
    addDecision(at.db, "before", projectId, 0);
    const before = (at.db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
    // Between the counts and the page, another process saves a newer Session.
    const page = at.store.listSessionDecisionsForAgent({
      status: "all",
      budget: {
        capacity: 24_000,
        frame: () => {
          addSession(at.db, "during", projectId, BASE + HOUR);
          addDecision(at.db, "during", projectId, 0);
          return 0;
        },
        weigh: () => 1,
      },
    });
    expect(page).toMatchObject({ total: 1, items: [{ id: "before-d0" }] });
    expect(page).not.toHaveProperty("pendingCount");
    expect(read(at.store, { status: "all" }).total).toBe(2);
    expect((at.db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version).toBe(before);
  });

  it("counts the waiting decisions once for their first page, and apart wherever a condition may leave some out", () => {
    const at = world();
    const [first, second] = at.projects as [string, string, string];
    const waiting = { origin: "agent_autonomous", review_status: "pending" };
    for (const [index, projectId] of [first, first, second].entries()) {
      addSession(at.db, `s${index}`, projectId, BASE + index * 24 * HOUR);
      addDecision(at.db, `s${index}`, projectId, 0, waiting);
      addDecision(at.db, `s${index}`, projectId, 1);
    }
    const db = (at.store as unknown as { db: DatabaseSync }).db;
    const counts = (input: ListSessionDecisionsInput) => {
      const { result, reads } = observeReads(db, () => at.store.listSessionDecisions(input));
      if (result.outcome !== "session_decisions") throw new Error(result.outcome);
      return {
        ...result,
        countings: reads.filter(({ sql }) => /^SELECT [^(]*COUNT\(\*\) AS (count|decisions)/.test(sql)),
      };
    };
    // One grouped count per project of the scope, and nothing more.
    for (const input of [{}, { status: "pending" }, { q: " " }, { origin: "agent_autonomous" }] as const)
      expect(counts(input)).toMatchObject({ total: 3, pendingCount: 3, countings: { length: 2 } });
    expect(counts({ projectId: first })).toMatchObject({ total: 2, pendingCount: 2, countings: { length: 1 } });
    // A day that leaves waiting decisions out, and every other condition: what waits in all is a count of its own.
    const cursor = nextOf(counts({ limit: 1 }));
    expect(cursor).toBeDefined();
    const day = new Date(BASE).toISOString().slice(0, 10);
    for (const [input, total] of [
      [{ from: day, to: day, timeZone: "UTC" }, 1],
      [{ q: "nowhere" }, 0],
      [{ status: "all" }, 6],
      [{ retired: "include" }, 3],
      [{ origin: "user_requested" }, 0],
      [{ followUp: "open" }, undefined],
      [{ cursor, limit: 1 }, undefined],
    ] as Array<[ListSessionDecisionsInput, number | undefined]>) {
      const answer = counts(input);
      expect(answer.pendingCount, JSON.stringify(input)).toBe(3);
      expect(
        answer.countings.filter(({ sql }) => / AS count\b/.test(sql)),
        JSON.stringify(input),
      ).toHaveLength(1);
      if (total !== undefined) expect(answer.total).toBe(total);
    }
  });

  it("answers a project that is not tracked, and a root and id of two projects, with a refusal and no list", () => {
    const at = world();
    const [, second, paused] = at.projects;
    for (const input of [{ projectId: paused }, { projectRoot: at.roots[2] }, { projectId: "missing" }])
      expect(at.store.listSessionDecisions(input)).toMatchObject({ outcome: "skipped" });
    expect(at.store.listSessionDecisions({ projectRoot: at.roots[0], projectId: second })).toMatchObject({
      outcome: "skipped",
      projectStatus: "tracked",
    });
    expect(at.store.listSessionDecisions({ from: "2026-02-01", to: "2026-01-01" })).toMatchObject({
      outcome: "invalid_range",
    });
    expect(read(at.store, { q: "a b c d e f g h i" }).warnings).toHaveLength(1);
  });
});
