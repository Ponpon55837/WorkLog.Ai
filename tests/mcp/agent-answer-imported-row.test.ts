import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterEach, describe, expect, it } from "vitest";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { connect, openWorld, times } from "./write-receipt-bounds/harness.js";
import { hours } from "./write-receipt-bounds/shared.js";

// Every page of a list <= B when no write limit held its values: an import file brings a text of any length into any
// column, and a tracked folder more costs a read across projects nothing.

type Json = Record<string, unknown>;
type Tables = Record<string, Json[]>;
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const WIDE = "w".repeat(30_000);
const SESSIONS = 3;

const REQUEST_TABLES = [
  "metadata_backfill_requests",
  "report_synthesis_requests",
  "outstanding_cleanup_requests",
  "outstanding_cleanup_request_items",
  "agent_review_requests",
  "agent_review_request_items",
];

const databaseOf = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

/** The rows of a file of an earlier version: the requests that a file no longer carries are read where they are. */
function tablesOf(store: WorkIntelligenceStore, carried: Tables): Tables {
  const db = databaseOf(store);
  const requests = REQUEST_TABLES.filter((table) => !(table in carried));
  // `walk_seq` belongs to the database that assigned it; no file ever named it.
  const rowsOf = (table: string) =>
    (db.prepare(`SELECT * FROM ${table}`).all() as Json[]).map(({ walk_seq: _seq, ...row }) => row);
  return { ...carried, ...Object.fromEntries(requests.map((table) => [table, rowsOf(table)])) };
}

/**
 * The requests that the import left out. An import carries no open request; an earlier version did, so a database can
 * still hold one as wide as its file had it.
 */
function keepOpenRequests(store: WorkIntelligenceStore, tables: Tables): void {
  const db = databaseOf(store);
  for (const table of REQUEST_TABLES) {
    for (const row of tables[table]!) {
      const columns = Object.keys(row);
      db.prepare(
        `INSERT OR IGNORE INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
      ).run(...(Object.values(row) as SQLInputValue[]));
    }
  }
}

/** A project with a row in every list, exported, changed by `change` and imported into a store of its own. */
async function imported(change: (tables: Tables) => void): Promise<Client> {
  const world = await openWorld("Imported");
  cleanups.push(() => world.close());
  const { store, root: projectRoot } = world;
  for (const index of times(SESSIONS, (value) => value)) {
    const { id: sessionId } = world.seedSession(`session-${index}`, {
      verification: { status: "not_run", summary: "Synthetic." },
      git: { branch: "main" },
      changedFiles: [],
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: index === 0 ? [{ text: "Use synthetic data.", origin: "agent_autonomous" }] : [],
        verification: [],
        nextSteps: [`Next ${index}`],
      },
      completedAt: hours(index),
    });
    const recorded = store.recordKnowledge({
      projectRoot,
      idempotencyKey: `knowledge-${index}`,
      kind: "decision",
      title: `Knowledge ${index}`,
      body: "Synthetic.",
      sessionId,
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  }
  store.requestOutstandingCleanup({ projectRoot });
  store.requestMetadataBackfill({ projectRoot });
  store.requestReportSynthesis({ period: "day", date: "2026-01-01", projectRoot });
  if (store.requestAgentReview({ projectRoot }).outcome !== "agent_review_request") throw new Error("review");
  const bundle = store.exportProjectData({ projectIds: [world.projectId] });
  const carried = bundle.tables as unknown as Tables;
  const tables = tablesOf(store, carried);
  change(tables);
  for (const table of Object.keys(carried)) carried[table] = tables[table]!;

  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-imported-row-")));
  const target = builtBeforeReads(new WorkIntelligenceStore(join(folder, "target.sqlite")));
  target.importProjectData({ bundle, remap: [] });
  keepOpenRequests(target, tables);
  for (const project of target.listProjects()) target.updateProject(project.id, { status: "tracked" });
  const client = await connect(target);
  cleanups.push(
    () => rmSync(folder, { recursive: true, force: true }),
    () => target.close(),
    () => client.close(),
  );
  return client;
}

/** Every row of a list, each page held to B and given to `seen`. */
async function walk(
  client: Client,
  operation: string,
  args: Json = {},
  seen: (page: Json) => void = () => undefined,
  tool = "work_read",
): Promise<Json[]> {
  const rows: Json[] = [];
  let cursor: string | undefined;
  do {
    const response = await client.callTool({
      name: tool,
      arguments: { operation, arguments: { ...args, ...(cursor && { cursor }) } },
    });
    const { text } = (response.content as Array<{ text: string }>)[0]!;
    const structured = response.structuredContent ? JSON.stringify(response.structuredContent).length : 0;
    expect(Math.max(text.length, structured)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    const page = JSON.parse(text) as Json;
    expect(page.items, text.slice(0, 300)).toBeInstanceOf(Array);
    // The outstanding list says a source Session's fields once a page: each row is read with its entry.
    const sessions = page.outcome === "outstanding_items" ? (page.sessions as Record<string, Json>) : undefined;
    rows.push(
      ...(page.items as Json[]).map((row) =>
        sessions ? { ...row, session: sessions[row.sourceSessionId as string]! } : row,
      ),
    );
    seen(page);
    cursor = (page.completeness as { nextCursor?: string } | undefined)?.nextCursor;
  } while (cursor);
  return rows;
}

const every =
  (table: string, column: string, value: (stored: unknown) => unknown = () => WIDE) =>
  (tables: Tables): void => {
    expect(tables[table]!.length).toBeGreaterThan(0);
    for (const row of tables[table]!) row[column] = value(row[column]);
  };
const json = (merge: Json) => (stored: unknown) => JSON.stringify({ ...JSON.parse(String(stored ?? "{}")), ...merge });

/** One record's id, wherever the file names it. */
const wideId =
  (table: string) =>
  (tables: Tables): void => {
    const stored = JSON.stringify(tables);
    const wide = tables[table]!.reduce(
      (text, row, index) => text.replaceAll(String(row.id), `${index}${WIDE}`),
      stored,
    );
    Object.assign(tables, JSON.parse(wide));
  };

const LISTS = {
  sessions: ["work_list_sessions", {}, SESSIONS],
  items: ["work_list_outstanding_items", {}, SESSIONS],
  full: ["work_search_knowledge", {}, SESSIONS],
  compact: ["work_search_knowledge", { view: "compact" }, SESSIONS],
  preview: ["work_preview_metadata_backfill", {}, SESSIONS],
  cleanup: ["work_list_outstanding_cleanup_requests", {}, 1],
  backfill: ["work_list_metadata_backfill_requests", {}, 1],
  synthesis: ["work_list_report_synthesis_requests", {}, 1],
} as const satisfies Record<string, readonly [string, Json, number]>;

/** An imported column wider than an answer, the lists that show it, and the change that makes it so. */
const FIELDS: ReadonlyArray<readonly [string, ReadonlyArray<keyof typeof LISTS>, (tables: Tables) => void]> = [
  [
    "projects.name",
    ["sessions", "items", "full", "compact", "preview", "backfill", "synthesis"],
    every("projects", "name"),
  ],
  ["projects.root_path", ["preview"], every("projects", "root_path", (root) => `${String(root)}/${WIDE}`)],
  ["sessions.title", ["sessions", "items", "preview"], every("sessions", "title")],
  ["sessions.verification_json summary", ["preview"], every("sessions", "verification_json", json({ summary: WIDE }))],
  [
    "sessions.verification_json unknown key",
    ["preview"],
    every("sessions", "verification_json", json({ note: { deep: [WIDE] } })),
  ],
  ["knowledge.title", ["full", "compact"], every("knowledge", "title")],
  ["knowledge.idempotency_key", ["full"], every("knowledge", "idempotency_key", (key) => `${String(key)}${WIDE}`)],
  [
    "metadata_backfill_requests.idempotency_key",
    ["backfill"],
    every("metadata_backfill_requests", "idempotency_key", (key) => `${String(key)}${WIDE}`),
  ],
  ["metadata_backfill_requests.failure_reason", ["backfill"], every("metadata_backfill_requests", "failure_reason")],
  [
    "report_synthesis_requests.idempotency_key",
    ["synthesis"],
    every("report_synthesis_requests", "idempotency_key", (key) => `${String(key)}${WIDE}`),
  ],
  ["report_synthesis_requests.failure_reason", ["synthesis"], every("report_synthesis_requests", "failure_reason")],
  ["outstanding_cleanup_requests.id", ["cleanup"], wideId("outstanding_cleanup_requests")],
  ["sessions.id", ["sessions", "items", "preview", "full"], wideId("sessions")],
  ["knowledge.id", ["full", "compact"], wideId("knowledge")],
];

describe("an imported text wider than an answer is cut and marked", () => {
  it.each(FIELDS.flatMap(([field, lists, change]) => lists.map((list) => ({ field, list, change }))))(
    "$field in $list",
    async ({ list, change }) => {
      const [operation, args, count] = LISTS[list];
      const rows = await walk(await imported(change), operation, args);
      expect(rows).toHaveLength(count);
      for (const row of rows) {
        expect(row.textTruncated).toBe(true);
        expect(JSON.stringify(row)).toMatch(/w…"/);
      }
    },
  );

  it("covers every list with rows of its own, and leaves ordinary rows whole", async () => {
    expect(new Set(FIELDS.flatMap(([, lists]) => lists))).toEqual(new Set(Object.keys(LISTS)));
    const client = await imported(() => undefined);
    for (const [operation, args, count] of Object.values(LISTS)) {
      const rows = await walk(client, operation, args);
      expect(rows).toHaveLength(count);
      expect(JSON.stringify(rows)).not.toMatch(/Truncated|…/);
    }
  });
});

/** A page without its rows. */
const frameOf = ({ items: _items, sessions: _sessions, existingKnowledge: _titles, ...frame }: Json) => frame;

describe("an imported doubt, computed from the file's reports and Sessions", () => {
  const AT = "2026-01-02T00:00:00.000Z";
  /** Every Knowledge of the file is in doubt by a Session of its own, in a report or in the column older files carry. */
  const doubted =
    (form: "report" | "column", at: string) =>
    (tables: Tables): void => {
      tables.knowledge!.forEach((row, index) => {
        const session = tables.sessions![index]!;
        if (form === "column") {
          row.review_json = JSON.stringify({ reason: "contradicted", at, sessionId: session.id });
          return;
        }
        tables.knowledge_feedback!.push({
          id: `00000000-0000-4000-8000-00000000000${index}`,
          knowledge_id: row.id,
          project_id: row.project_id,
          session_id: session.id,
          kind: "contradicted",
          occurred_at: at,
          reversed_at: null,
          seen_json: null,
        });
      });
    };

  it.each(["report", "column"] as const)("cuts and marks the wide id of its Session, from a %s", async (form) => {
    const client = await imported((tables) => {
      doubted(form, AT)(tables);
      wideId("sessions")(tables);
    });
    const rows = await walk(client, "work_search_knowledge");
    expect(rows).toHaveLength(SESSIONS);
    for (const row of rows) {
      expect(row.textTruncated).toBe(true);
      expect(row.review).toMatchObject({
        reason: "contradicted",
        at: expect.stringMatching(/^.{24}$/),
        sessionId: expect.stringMatching(/^\dw+…$/),
      });
    }
  });

  it("says the completion of its Session for a wide time in the column", async () => {
    const completed = new Map<unknown, unknown>();
    const client = await imported((tables) => {
      doubted("column", WIDE)(tables);
      for (const session of tables.sessions!) completed.set(session.id, session.completed_at);
    });
    const rows = await walk(client, "work_search_knowledge");
    expect(rows).toHaveLength(SESSIONS);
    for (const { review } of rows as Array<{ review: Json }>) {
      expect(review.at).toBe(completed.get(review.sessionId));
    }
    expect(JSON.stringify(rows)).not.toMatch(/Truncated|…|ww/);
  });
});

describe("an imported text wider than an answer in the frame", () => {
  const projectOf = (tables: Tables) => String(tables.projects![0]!.id);
  const SCOPED = {
    sessions: "projectId",
    items: "projectRoot",
    full: "projectId",
    compact: "projectId",
    preview: "projectRoot",
    cleanup: "projectId",
  } as const;

  // A folder of 30,000 characters cannot exist, so a read by root reaches the project by its real one.
  it.each(
    Object.entries(SCOPED).flatMap(([list, by]) =>
      (["name", "root_path"] as const)
        .filter((column) => column === "name" || by === "projectId")
        .map((column) => ({ list: list as keyof typeof SCOPED, by, column })),
    ),
  )("$list scoped by $by lists every row beside a project with a wide $column", async ({ list, by, column }) => {
    let scope = "";
    const client = await imported((tables) => {
      const project = tables.projects![0]!;
      scope = by === "projectId" ? projectOf(tables) : String(project.root_path);
      project[column] = column === "name" ? WIDE : `${String(project.root_path)}/${WIDE}`;
    });
    const [operation, args, count] = LISTS[list];
    const names = column === "name" || list === "full" || list === "compact";
    const rows = await walk(client, operation, { ...args, [by]: scope, limit: 1 }, (page) => {
      const frame = frameOf(page);
      expect((frame.project as Json).id).toMatch(/^[0-9a-f-]{36}$/);
      expect(frame.textTruncated).toBe(names ? true : undefined);
    });
    expect(rows).toHaveLength(count);
    expect(new Set(rows.map((row) => row.id ?? row.sessionId)).size).toBe(count);
    // The frame takes no more than half: ordinary rows are whole beside it. A preview's row names the project itself.
    const own = rows.map(({ projectName, textTruncated, ...row }) =>
      list === "preview" ? row : { ...row, projectName, textTruncated },
    );
    expect(JSON.stringify(own)).not.toMatch(/Truncated|…/);
  });

  it.each(["full", "compact"])("fills a %s page beside it, and rows as wide as an answer still fit", async (view) => {
    let projectId = "";
    const client = await imported((tables) => {
      projectId = projectOf(tables);
      tables.projects![0]!.name = WIDE;
      for (const row of tables.knowledge!) row.title = WIDE;
    });
    const pages: Json[] = [];
    const rows = await walk(client, "work_search_knowledge", { view, projectId }, (page) => pages.push(page));
    expect(rows).toHaveLength(SESSIONS);
    for (const page of pages) {
      expect(page.textTruncated).toBe(true);
      // Nearly half of the answer is the row's.
      expect(JSON.stringify(page.items).length).toBeGreaterThan(AGENT_ANSWER_CHARACTERS / 2 - 300);
    }
  });

  it.each([{}, { view: "compact" }])("cuts relaxedMatches with wide titles: %o", async (view) => {
    for (const scoped of [true, false]) {
      let projectId = "";
      const client = await imported((tables) => {
        projectId = projectOf(tables);
        for (const row of tables.knowledge!) row.title = WIDE;
      });
      const pages: Json[] = [];
      const args = { q: "Synthetic absentword", ...view, ...(scoped && { projectId }) };
      await walk(client, "work_search_knowledge", args, (page) => pages.push(page));
      expect(pages).toHaveLength(1);
      expect(pages[0]).toMatchObject({ match: "relaxed", items: [], textTruncated: true });
      const matches = pages[0]!.relaxedMatches as Json[];
      expect(matches).toHaveLength(SESSIONS);
      for (const match of matches) {
        expect(match.id).toMatch(/^[0-9a-f-]{36}$/);
        expect(match).toMatchObject({ status: "active", matchedTerms: ["synthetic"], excerpt: "Synthetic." });
        expect(String(match.title).endsWith("…")).toBe(true);
      }
    }
  });

  it("cuts the request of a backfill context and lists every Session", async () => {
    let requestId = "";
    const client = await imported((tables) => {
      const request = tables.metadata_backfill_requests![0]!;
      requestId = String(request.id);
      request.idempotency_key = `${String(request.idempotency_key)}${WIDE}`;
      request.failure_reason = WIDE;
      tables.projects![0]!.name = WIDE;
      for (const row of tables.sessions!) row.title = WIDE;
    });
    const pages: Json[] = [];
    const rows = await walk(
      client,
      "work_get_metadata_backfill_context",
      { requestId },
      (page) => pages.push(page),
      "work_write_idempotent",
    );
    expect(new Set(rows.map((row) => row.sessionId)).size).toBe(SESSIONS);
    for (const page of pages) {
      expect(page).toMatchObject({ textTruncated: true, server: { restartRequired: expect.any(Boolean) } });
      expect((page.request as Json).id).toBe(requestId);
    }
  });

  it("marks the id of a cleanup context's request and keeps its items whole", async () => {
    let projectRoot = "";
    const client = await imported((tables) => {
      projectRoot = String(tables.projects![0]!.root_path);
      wideId("outstanding_cleanup_requests")(tables);
    });
    const pages: Json[] = [];
    const rows = await walk(client, "work_get_outstanding_cleanup_context", { projectRoot }, (page) =>
      pages.push(page),
    );
    expect(rows).toHaveLength(SESSIONS);
    expect(JSON.stringify(rows)).not.toMatch(/Truncated":true|…/);
    for (const page of pages) {
      expect(page).toMatchObject({ truncated: false, request: { idOmitted: "too_wide" } });
      expect(page.request).not.toHaveProperty("id");
    }
  });

  it("keeps the titles, the rows and a wide frame of a review context within one answer", async () => {
    let requestId = "";
    const client = await imported((tables) => {
      const [knowledge] = tables.knowledge!;
      tables.projects![0]!.name = WIDE;
      // More titles than half an answer holds.
      tables.knowledge!.push(
        ...times(200, (index) => ({
          ...knowledge!,
          id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
          idempotency_key: `title-${index}`,
          title: `${index} ${"t".repeat(150)}`,
        })),
      );
      const [request] = tables.agent_review_requests!;
      requestId = String(request!.id);
    });
    const pages: Json[] = [];
    const rows = await walk(
      client,
      "work_get_agent_review_context",
      { requestId },
      (page) => pages.push(page),
      "work_write_idempotent",
    );
    expect(rows).toHaveLength(1);
    expect(pages[0]).toMatchObject({ truncated: true, textTruncated: true });
    expect((pages[0]!.request as Json).id).toBe(requestId);
    const titles = JSON.stringify(pages[0]!.existingKnowledge).length;
    expect(titles).toBeGreaterThan(8_000);
    expect(titles).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS / 2);
    expect(JSON.stringify(pages[0]!.existingKnowledge)).not.toContain("…");
  });
});

describe("a Knowledge read across projects", () => {
  it.each([100, 106, 120])("costs the same frame with %i tracked projects", async (count) => {
    const world = await openWorld("Projects 0");
    cleanups.push(() => world.close());
    const folder = world.folder();
    for (const index of times(count - 1, (value) => value + 1)) {
      const project = world.store.addProject(`Projects ${index}`, join(folder, `synthetic-project-${index}`));
      world.store.updateProject(project.id, { status: "tracked" });
    }
    const body = "b".repeat(9_000);
    for (const index of times(4, (value) => value)) {
      const recorded = world.store.recordKnowledge({
        projectRoot: world.root,
        idempotencyKey: `knowledge-${index}`,
        kind: "decision",
        title: `Knowledge ${index}`,
        body,
      });
      if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    }
    const client = await connect(world.store);
    cleanups.push(() => client.close());
    const full = await walk(client, "work_search_knowledge");
    expect(full.map((row) => row.body)).toEqual(times(4, () => body));
    expect(await walk(client, "work_search_knowledge", { view: "compact" })).toHaveLength(4);
    for (const view of ["full", "compact"]) {
      const response = await client.callTool({
        name: "work_read",
        arguments: { operation: "work_search_knowledge", arguments: { view } },
      });
      const page = JSON.parse((response.content as Array<{ text: string }>)[0]!.text) as Json;
      expect(page.projectCount).toBe(count);
      expect(page).not.toHaveProperty("projects");
      const { items: _items, completeness: _completeness, ...frame } = page;
      expect(JSON.stringify(frame).length).toBeLessThan(250);
    }
  });
});

it("weighs a Session at no more than its digest with the open items (a lower bound at every width)", async () => {
  const world = await openWorld("Weighed");
  cleanups.push(() => world.close());
  world.seedSession("weighed", {
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [],
      verification: [],
      nextSteps: times(4, (index) => `${index}${"\u0001".repeat(300)}`),
    },
  });
  type Budget = NonNullable<Parameters<WorkIntelligenceStore["listSessionsForAgent"]>[0]["budget"]>;
  type Session = Parameters<Budget["weigh"]>[0];
  let budget: Budget | undefined;
  let session: Session | undefined;
  const list = world.store.listSessionsForAgent.bind(world.store);
  world.store.listSessionsForAgent = (input) => {
    budget = input.budget!;
    return list({ ...input, budget: { ...budget, weigh: (row) => budget!.weigh((session = row)) } });
  };
  const client = await connect(world.store);
  cleanups.push(() => client.close());
  await walk(client, "work_list_sessions");

  let whole = 0;
  let cut = 0;
  for (let units = 0; units < 4_300; units += 7) {
    const titled = { ...session!, title: "\u0001".repeat(units) };
    const [exact] = budget!.exact!([titled]);
    const lower = budget!.weigh(titled);
    expect(lower, `${units}`).toBeLessThanOrEqual(exact!);
    if (lower > 0) whole += 1;
    else cut += 1;
  }
  expect(whole).toBeGreaterThan(300);
  expect(cut).toBeGreaterThan(50);
});
