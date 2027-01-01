// adv-675 part 7 (H-2): two editors of one Session over REST. Synthetic data only.
import { createServer, type Server } from "node:http";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const { createApiHandler } = await import("../../apps/server/src/server.js");
const { privateBlocksOf } = await import("../../packages/core/src/index.js");
const { WorkIntelligenceStore } = await import("../../packages/storage/src/index.js");

type Any = Record<string, any>;
const PB = "[REDACTED:private_block]";
const SECRET = "synthetic vault phrase tango-7741";
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function served() {
  const directory = makeTemporaryDirectory("adv675-p7-");
  const root = join(directory, "project");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Tabs", root);
  store.updateProject(project.id, { status: "tracked" });
  const made = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "tabs",
    title: "Tabs",
    summary: `Tabs <private>${SECRET}</private> end.`,
    workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
  } as never) as Any;
  const sessionId = made.session.id as string;
  // The stored field holds the block as text, as a record of an older version may.
  store.updateSessionSummary({
    sessionId,
    idempotencyKey: "tabs-0",
    mode: "replace",
    summary: `Tabs <private>${SECRET}</private> end.`,
    // Rule b: the field keeps the block as text, so the write names the revision it read (and selects nothing).
    privateSelection: { baseVersion: (store.getSessionById(sessionId) as Any).writeRevision, blocks: [] },
  });
  const server: Server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  );
  const port = (server.address() as { port: number }).port;
  const call = async (method: string, path: string, body?: unknown) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: (await response.json()) as Any };
  };
  /** A browser tab: it reads the Session over REST and keeps what it read. */
  const tab = async () => {
    const read = await call("GET", `/api/sessions/${sessionId}`);
    const session = (read.body.session ?? read.body) as Any;
    return { summary: session.summary as string, writeRevision: session.writeRevision as string };
  };
  return { store, sessionId, call, tab };
}

describe("H-2: two tabs, one Session", () => {
  it("the tab that saves second is refused with 409 and the text the first one hid is not written back", async () => {
    const s = await served();
    const [first, second] = [await s.tab(), await s.tab()];
    expect(first.summary).toContain(SECRET);
    expect(first.writeRevision).toBe(second.writeRevision);
    expect(first.writeRevision).toBeTruthy();

    // Tab one ticks the block its editor lists (the same function the editor calls) and saves.
    const [block] = privateBlocksOf(first.summary);
    const saved = await s.call("PUT", `/api/sessions/${s.sessionId}/edits`, {
      idempotencyKey: "tab-1",
      baseVersion: first.writeRevision,
      summary: first.summary,
      privateBlocks: [{ field: "summary", ...block }],
    });
    expect(saved.status).toBe(200);
    expect((await s.tab()).summary).toBe(`Tabs ${PB} end.`);

    // Tab two still shows the clear text; it edits the title and its summary field goes along.
    for (const body of [
      { title: "From tab two", summary: second.summary },
      { title: "From tab two", summary: second.summary, privateBlocks: [{ field: "summary", ...block }] },
      { title: "From tab two" },
    ]) {
      const refused = await s.call("PUT", `/api/sessions/${s.sessionId}/edits`, {
        idempotencyKey: "tab-2",
        baseVersion: second.writeRevision,
        ...body,
      });
      expect(refused.status).toBe(409);
      expect(refused.body.details.outcome).toBe("session_edits_stale");
    }
    const now = await s.tab();
    expect(now.summary).toBe(`Tabs ${PB} end.`);
    expect(JSON.stringify(s.store.getSessionById(s.sessionId))).not.toContain(SECRET);
    expect((s.store.getSessionById(s.sessionId) as Any).title).toBe("Tabs");

    // It reads again and saves its title against what is held now, under the same key.
    const again = await s.call("PUT", `/api/sessions/${s.sessionId}/edits`, {
      idempotencyKey: "tab-2",
      baseVersion: now.writeRevision,
      title: "From tab two",
    });
    expect(again.status).toBe(200);
    expect((await s.tab()).summary).toBe(`Tabs ${PB} end.`);
  });

  it("a save without baseVersion is not a valid request", async () => {
    const s = await served();
    const answer = await s.call("PUT", `/api/sessions/${s.sessionId}/edits`, { idempotencyKey: "nb", title: "X" });
    expect(answer.status).toBe(400);
    expect((s.store.getSessionById(s.sessionId) as Any).title).toBe("Tabs");
  });

  it("an Agent's summary replace that keeps a tag as text without a selection is 409 version_required, with no currentVersion", async () => {
    const s = await served();
    const before = (s.store.getSessionById(s.sessionId) as Any).summary as string;
    const answer = await s.call("PATCH", `/api/sessions/${s.sessionId}/summary`, {
      idempotencyKey: "rule-b",
      mode: "replace",
      summary: `Agent <private>${SECRET}</private> text`,
    });
    expect(answer.status).toBe(409);
    expect(answer.body.code).toBe("conflict");
    expect(answer.body.details).toMatchObject({ outcome: "private_selection_rejected", reason: "version_required" });
    expect(answer.body.details).not.toHaveProperty("currentVersion");
    expect((s.store.getSessionById(s.sessionId) as Any).summary).toBe(before);
  });

  it("the answer carries the tags the save stored as text", async () => {
    const s = await served();
    const t = await s.tab();
    const answer = await s.call("PUT", `/api/sessions/${s.sessionId}/edits`, {
      idempotencyKey: "w",
      baseVersion: t.writeRevision,
      summary: `${t.summary} more`,
    });
    expect(answer.status).toBe(200);
    expect(answer.body.privateTagWarnings.fields).toEqual(["summary"]);
  });
});
