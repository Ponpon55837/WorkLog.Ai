import type { DatabaseSync } from "node:sqlite";
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT_ANSWER_CHARACTERS, PROJECT_NAME_MAX_LENGTH } from "../../packages/core/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { connect, openWorld } from "./write-receipt-bounds/harness.js";

const FILLERS = [
  ["plain", "x"],
  ["quotes", '"'],
  ["control characters", "\u0001"],
  ["two-unit characters", "\u{1F333}"],
] as const;

type World = Awaited<ReturnType<typeof openWorld>>;

let world: World;
let client: Client;
let requestId: string;
let legalContext: string;

function rename(name: string): void {
  (world.store as unknown as { db: DatabaseSync }).db.prepare("UPDATE projects SET name = ?").run(name);
}

async function read(operation: string, args: object): Promise<string> {
  const review = operation === "work_get_agent_review_context";
  const result = await client.callTool({
    name: review ? "work_write_idempotent" : "work_read",
    arguments: { operation, arguments: args },
  });
  expect(result.isError, operation).not.toBe(true);
  return (result.content as Array<{ text: string }>)[0]!.text;
}

function reads(): Array<[string, object]> {
  const { root: projectRoot } = world;
  return [
    ["work_get_context", {}],
    ["work_get_context", { task: "body" }],
    ["work_get_context", { projectRoot }],
    ["work_get_context", { projectRoot, task: "body" }],
    ["work_recall", { q: "synthetic body" }],
    ["work_recall", { projectRoot, q: "synthetic body" }],
    ["work_search", { q: "s1" }],
    ["work_get_file_history", { projectRoot, paths: ["src/a.ts"] }],
    ["work_get_agent_review_context", { requestId }],
  ];
}

beforeAll(async () => {
  world = await openWorld("Synthetic");
  const { store, root: projectRoot, projectId } = world;
  world.seedSession("s1", {
    workSummary: {
      outcomes: ["o"],
      scope: [],
      decisions: [{ text: "x".repeat(300), origin: "agent_autonomous" }],
      verification: [],
      nextSteps: ["n"],
    },
  });
  store.recordKnowledge({ projectRoot, idempotencyKey: "k", kind: "decision", title: "t", body: "body" }, "agent");
  store.requestMetadataBackfill({ projectId, idempotencyKey: "b" });
  store.requestReportSynthesis({ period: "day", date: "2026-01-01", projectRoot });
  store.requestKnowledgeCandidates(projectRoot);
  store.requestOutstandingCleanup({ projectRoot });
  const review = store.requestAgentReview({ projectRoot });
  if (!("request" in review)) throw new Error("no review request");
  requestId = review.request.id;
  buildProjections(store);
  client = await connect(store);
  legalContext = await read("work_get_context", {});
});

afterAll(async () => {
  await client.close();
  await world.close();
});

describe("a project name longer than any write takes", () => {
  it.each(FILLERS)("leaves every bounded answer under the limit: %s", async (_label, filler) => {
    rename(filler.repeat(30_000));
    for (const [operation, args] of reads()) {
      const text = await read(operation, args);
      const label = `${operation} ${JSON.stringify(Object.keys(args))}`;
      expect(text.length, label).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(text, label).toMatch(/"(?:nameTruncated|projectNameTruncated)":true/);
    }
  });

  it.each(FILLERS)("is cut before the review context counts its rows: %s", (_label, filler) => {
    for (const length of [121, 1_950, 4_000, 12_000, 200_000]) {
      rename(filler.repeat(length));
      const context = world.store.getAgentReviewContext({ requestId });
      expect(JSON.stringify(context).length, String(length)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(context).toMatchObject({ outcome: "agent_review_context", items: [expect.anything()] });
    }
  });
});

describe("the longest project name a write takes", () => {
  it.each(FILLERS)("is answered whole and unmarked: %s", async (_label, filler) => {
    const name = filler.repeat(PROJECT_NAME_MAX_LENGTH / filler.length);
    rename(name);
    for (const [operation, args] of reads()) {
      const text = await read(operation, args);
      expect(text, operation).toContain(JSON.stringify(name));
      expect(text, operation).not.toMatch(/ameTruncated"/);
    }
  });

  it("adds no key to an answer with a short name", () => {
    expect(legalContext).not.toContain("ameTruncated");
  });
});
