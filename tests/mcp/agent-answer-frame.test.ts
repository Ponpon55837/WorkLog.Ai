import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import { setListSearchScanProbe } from "../../packages/storage/src/list-search-scan.js";
import { withMatchingProjects } from "../../apps/mcp/src/matching-projects.js";
import {
  connect,
  openWorld,
  plain,
  times,
  wide,
  type ServerStatus,
  type World,
} from "./write-receipt-bounds/harness.js";

// What frames an Agent's answer beside its rows: the `server` status the dispatcher appends to every answer of a write
// dispatcher, and the matching projects of an unregistered folder.
//   I1  F + |server| + Σ w(row) <= B for every budgeted read
//   I5  every refusal of an unregistered folder <= B

type Json = Record<string, unknown>;
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** What the dispatcher may append: nothing to say, a compatible update to report, and the same after a launcher change. */
const STATUSES: Record<string, ServerStatus> = {
  quiet: { restartRequired: false, monitoringAvailable: true },
  update: { restartRequired: false, monitoringAvailable: true, updateAvailable: true, message: "更".repeat(56) },
  launcher: {
    restartRequired: false,
    monitoringAvailable: true,
    updateAvailable: true,
    message: "更".repeat(56),
    launcher: { version: 99, restartRequired: true },
  },
};

async function world(projectName?: string, status?: ServerStatus): Promise<{ world: World; client: Client }> {
  const opened = await openWorld(projectName);
  const client = await connect(opened.store, status && (() => status));
  cleanups.push(
    () => opened.close(),
    () => client.close(),
  );
  return { world: opened, client };
}

async function call(client: Client, tool: string, operation: string, args: Json) {
  const response = await client.callTool({ name: tool, arguments: { operation, arguments: args } });
  const text = (response.content as Array<{ text: string }>)[0]!.text;
  const structured = response.structuredContent ? JSON.stringify(response.structuredContent).length : 0;
  return { json: JSON.parse(text) as Json, size: Math.max(text.length, structured) };
}

describe("a page's frame counts the server status its dispatcher appends", () => {
  it.each(Object.keys(STATUSES))(
    "work_get_metadata_backfill_context: %s",
    async (name) => {
      const { world: w, client } = await world("Synthetic", STATUSES[name]);
      for (const index of times(60, (value) => value)) {
        w.seedSession(`gap-${index}`, {
          title: plain(200),
          verification: { status: "not_run" },
          completedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
        });
      }
      const db = (w.store as unknown as { db: { exec(sql: string): void } }).db;
      const created = w.store.createMetadataBackfillRequest({
        scopeType: "project",
        projectId: w.projectId,
        idempotencyKey: "request",
      } as never) as unknown as { request: { id: string } };
      // The first three rows together take 897 widths, more than one row is wide (about 730), so whatever the length of the
      // project root, one of the pages is filled to B - F.
      const largest: number[] = [];
      for (const extra of times(450, (value) => value * 2)) {
        for (const place of [0, 1, 2]) {
          const width = 1 + Math.min(Math.max(extra - 299 * place, 0), 299);
          db.exec(
            `UPDATE sessions SET title = printf('%.*c', ${width}, 'x') WHERE idempotency_key = 'gap-${59 - place}'`,
          );
        }
        const read = await call(client, "work_write_idempotent", "work_get_metadata_backfill_context", {
          requestId: created.request.id,
        });
        expect(read.json.server).toEqual(STATUSES[name]);
        largest.push(read.size);
      }
      expect(Math.max(...largest)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      // The sweep did reach a full page: with the longest cursor and count the frame reserves, no more than 60 are unused.
      expect(Math.max(...largest)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS - 60);
    },
    60_000,
  );
});

it("work_get_agent_review_context stays within B at every width of the server status", async () => {
  const opened = await openWorld("Synthetic");
  let message = "";
  const client = await connect(opened.store, () => ({ ...STATUSES.update!, message }));
  cleanups.push(
    () => opened.close(),
    () => client.close(),
  );
  for (const session of times(12, (value) => value)) {
    opened.seedSession(`review-${session}`, {
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: times(20, (index) => ({ text: `${session}-${index} ${plain(120)}`, origin: "agent_autonomous" })),
        verification: [],
        nextSteps: [],
      },
    });
  }
  const created = opened.store.requestAgentReview({ projectRoot: opened.root });
  if (created.outcome !== "agent_review_request") throw new Error(created.outcome);
  const rows: number[] = [];
  for (const width of times(60, (index) => index * 12)) {
    message = plain(width);
    const { json, size } = await call(client, "work_write_idempotent", "work_get_agent_review_context", {
      requestId: created.request.id,
    });
    expect(size).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    rows.push((json.items as unknown[]).length);
  }
  // The rows make room for the status: the widest one leaves fewer of them.
  expect(rows.at(-1)).toBeLessThan(rows[0]!);
  // A status within the reserve moves no page boundary: every page is the one read without a budget.
  message = "";
  let cursor: string | undefined;
  do {
    const query = { requestId: created.request.id, ...(cursor && { cursor }) };
    const { json } = await call(client, "work_write_idempotent", "work_get_agent_review_context", query);
    const unbudgeted = opened.store.getAgentReviewContext(query);
    if (unbudgeted.outcome !== "agent_review_context") throw new Error(unbudgeted.outcome);
    expect((json.items as unknown[]).length).toBe(unbudgeted.items.length);
    cursor = (json.completeness as { nextCursor?: string } | undefined)?.nextCursor;
  } while (cursor);
});

describe("a refusal of an unregistered folder", () => {
  const matching = (name: string, rootPath: string) => times(5, () => ({ name, rootPath, status: "tracked" as const }));

  // The widest name and root the project schema takes (120 and 1,000 characters), through both kinds of dispatcher.
  it.each([
    ["work_read", "work_get_context"],
    ["work_write_idempotent", "work_request_agent_review"],
  ])("stays within B with five matching projects of the widest names and roots: %s", async (tool, operation) => {
    const { world: w, client } = await world("Synthetic", STATUSES.launcher);
    vi.spyOn(w.store, "matchingProjects").mockReturnValue({ items: matching(wide(120), wide(1_000)), total: 9 });
    const { json, size } = await call(client, tool, operation, { projectRoot: w.folder() });
    expect(json).toMatchObject({ projectStatus: "unregistered" });
    expect(size).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    // A bounded receipt counts them; work_get_project_status lists them.
    if (operation === "work_request_agent_review") {
      expect(json.matchingProjects).toBe(9);
      return;
    }
    const shown = json.matchingProjects as Array<{ name: string; truncated?: true }>;
    expect(shown).toHaveLength(5);
    expect(json.matchingProjectsOmitted).toBe(4);
    expect(shown.every((project) => project.truncated === true && project.name.endsWith("…"))).toBe(true);
  });

  it("shows ordinary names and roots whole, and says nothing of a cut", () => {
    const projects = matching("Synthetic \u{1F333}", `/work/${plain(180)}`);
    const answer = { projectStatus: "unregistered", reason: "Not registered." };
    const shown = withMatchingProjects(answer, "/work", () => ({ items: projects, total: 5 })) as Json;
    expect(shown.matchingProjects).toEqual(projects);
    expect(shown).not.toHaveProperty("matchingProjectsOmitted");
  });

  it.each([5, 8])("counts the projects that do not fit beside the refusal and the server status, of %i", (total) => {
    const projects = times(5, (index) => ({
      name: `Synthetic ${index}`,
      rootPath: `/work/${index}`,
      status: "paused" as const,
    }));
    for (const taken of times(120, (index) => 23_400 + index * 6)) {
      const answer = { projectStatus: "unregistered", echo: plain(taken) };
      const shown = withMatchingProjects(answer, "/work", () => ({ items: projects, total }), STATUSES.update) as Json;
      const listed = (shown.matchingProjects ?? []) as unknown[];
      const omitted = (shown.matchingProjectsOmitted ?? 0) as number;
      expect(listed).toEqual(projects.slice(0, listed.length));
      expect(listed.length + omitted).toBe(total);
      const bare = JSON.stringify({ ...answer, matchingProjectsOmitted: total, server: STATUSES.update }).length;
      if (bare <= AGENT_ANSWER_CHARACTERS) {
        expect(JSON.stringify({ ...shown, server: STATUSES.update }).length).toBeLessThanOrEqual(
          AGENT_ANSWER_CHARACTERS,
        );
      }
    }
  });
});

it("work_list_sessions reserves the number of Sessions nobody can search, and says it on the first page of a search", async () => {
  setListSearchScanProbe({ maxRowBytes: 2_000, scans: [] });
  cleanups.push(() => setListSearchScanProbe(undefined));
  const { world: w, client } = await world("Synthetic");
  // The index replaces U+FFFD, so the word is compared record by record and the long record is left out with a warning.
  const word = "quagga\ufffd";
  for (const index of times(170, (value) => value))
    w.seedSession(`row-${index}`, {
      title: index < 3 ? `zebra ${index}` : `${word} ${index}`,
      ...(index === 2 ? { summary: plain(3_000) } : {}),
      completedAt: new Date(Date.UTC(2026, 0, 1) + index * 60_000).toISOString(),
    });
  const { db } = w.store as unknown as { db: { exec(sql: string): void } };
  const list = (args: Json = {}) =>
    call(client, "work_read", "work_list_sessions", { projectRoot: w.root, q: word, ...args });
  expect((await list()).json).not.toHaveProperty("unreadableSessions");
  db.exec("UPDATE sessions SET work_summary_json = '{' WHERE idempotency_key IN ('row-0', 'row-1')");

  // What the same page would take with the widest counts a store can hold, which is what the frame reserves.
  const widest = (json: Json) =>
    JSON.stringify(json, (key, value: unknown) => {
      if (["total", "searchedText", "examined"].includes(key)) return Number.MAX_SAFE_INTEGER;
      if (key !== "warnings") return value;
      return (value as string[]).map((text) => text.replace("1 record is", `${Number.MAX_SAFE_INTEGER} records are`));
    }).length;
  const sizes: number[] = [];
  for (const extra of times(300, (value) => value)) {
    for (const place of [0, 1, 2]) {
      const width = 1 + Math.min(Math.max(extra - 99 * place, 0), 99);
      db.exec(
        `UPDATE sessions SET title = '${word} ' || printf('%.*c', ${width}, 'x') WHERE idempotency_key = 'row-${169 - place}'`,
      );
    }
    const { json } = await list();
    expect(json).toMatchObject({ unreadableSessions: { searchedText: 2 }, warnings: [expect.any(String)] });
    sizes.push(widest(json));
  }
  expect(Math.max(...sizes)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);

  const first = (await list({ limit: 5 })).json as { completeness: { nextCursor: string } };
  const { nextCursor: cursor } = first.completeness;
  expect((await list({ limit: 5, cursor })).json).not.toHaveProperty("unreadableSessions");
  expect((await list({ q: undefined })).json).not.toHaveProperty("unreadableSessions");
}, 60_000);
