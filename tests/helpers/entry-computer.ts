// A computer reached only as its users reach it: an Agent over MCP, a person over REST, another computer by its file.
import { mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createApiHandler } from "../../apps/server/src/server.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { connect, send } from "./mcp-write-entries.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

/** An answer as it was sent; a test states the shape it expects. */
export type Answered = Record<string, any>;
export type Page = { items: Answered[] };
export type EntryComputer = Awaited<ReturnType<typeof entryComputer>>;

const START = Date.UTC(2030, 0, 1, 12);
const cleanups: Array<() => unknown> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START);
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  vi.useRealTimers();
});

export const tick = (ms = 60_000): void => void vi.setSystemTime(Date.now() + ms);

export const idsOf = (page: Page): string[] => page.items.map((item) => item.id as string);

/** The empty work summary with `lists` in it. */
export const workSummary = (lists: object) => ({
  workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [], ...lists },
});

/** `tracked`: false for a computer that gets the project from another one's file. */
export async function entryComputer({ tracked = true } = {}) {
  const directory = makeTemporaryDirectory("wi-entry-computer-");
  const root = join(directory, "orchard");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(join(directory, "data.sqlite"));
  const client = await connect(store);
  const server = createServer(createApiHandler(store));
  // A test's own work can outlast the idle time after which a kept connection is closed under the next request.
  server.keepAliveTimeout = 0;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
    () => new Promise((resolve) => server.close(resolve)),
  );

  const agent = async (operation: string, input: object): Promise<Answered> => {
    const { failed, body } = await send(client, operation, input);
    expect(failed, `${operation}: ${JSON.stringify(body)}`).toBe(false);
    return body as Answered;
  };
  const answer = async (method: string, path: string, body?: object): Promise<{ status: number; body: Answered }> => {
    const response = await fetch(`http://127.0.0.1:${port}/api${path}`, {
      method,
      ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: (await response.json()) as Answered };
  };
  /** The body, whatever the status: a refusal of a rule is an answer too. */
  const person = async (method: string, path: string, body?: object): Promise<Answered> =>
    (await answer(method, path, body)).body;
  const finalize = async (key: string, more: object = {}): Promise<string> => {
    const answer = await agent("work_finalize_session", {
      projectRoot: root,
      idempotencyKey: key,
      title: `Work ${key}`,
      summary: `Synthetic work ${key}.`,
      changedFiles: [],
      verification: { status: "passed" },
      ...workSummary({}),
      ...more,
    });
    expect(answer.outcome).toBe("finalized");
    return answer.session.id as string;
  };
  const projectId = async (): Promise<string> => (await person("GET", "/projects"))[0].id as string;
  if (tracked) {
    await person("POST", "/projects", { name: "Orchard", rootPath: root });
    await person("PATCH", `/projects/${await projectId()}`, { status: "tracked" });
  }
  const project = `projectRoot=${encodeURIComponent(root)}`;
  const knowledge = async (status: "active" | "archived"): Promise<Answered[]> =>
    (await person("GET", `/knowledge?${project}&status=${status}&pageSize=100`)).items;
  /** Settles the reports against it that the page shows, then marks it: one in doubt takes no mark. */
  const setConvention = async (id: string): Promise<void> => {
    const { review } = (await knowledge("active")).find((item) => item.id === id)!;
    const seenContradictions = review ? (review.sessionIds ?? [review.sessionId]) : [];
    await person("PATCH", `/knowledge/${id}`, { projectRoot: root, confirm: true, seenContradictions });
    await person("PUT", `/knowledge/${id}/convention`, { projectRoot: root, confirmed: true });
  };
  const knowledgeHistory = async (id: string): Promise<Answered[]> => {
    const { history } = await person("GET", `/knowledge/${id}/history?${project}`);
    return history.items;
  };
  const file = async (): Promise<Answered> => person("POST", "/export", { projectIds: [await projectId()] });
  return {
    root,
    project,
    store,
    client,
    agent,
    answer,
    person,
    finalize,
    projectId,
    knowledge,
    setConvention,
    knowledgeHistory,
    file,
  };
}

let edits = 0;
/** A person saves `fields` in the web editor, over the version it shows. */
export async function editSession(c: EntryComputer, sessionId: string, fields: object): Promise<void> {
  tick();
  const { session } = await c.person("GET", `/sessions/${sessionId}`);
  const saved = await c.person("PUT", `/sessions/${sessionId}/edits`, {
    idempotencyKey: `edit-${(edits += 1)}`,
    baseVersion: session.writeRevision,
    ...fields,
  });
  expect(saved.outcome, JSON.stringify(saved)).toBe("session_edits_saved");
}

/** The file `from` exports, taken in by `to` as the import page does with "newer wins". */
export async function carry(from: EntryComputer, to: EntryComputer): Promise<Answered> {
  tick();
  const bundle = await from.file();
  const remap = [{ from: from.root, to: to.root }];
  const answer = await to.person("POST", "/import", { bundle, remap, strategy: "newer-wins" });
  expect(answer.outcome, JSON.stringify(answer)).toBe("project_data_imported");
  await to.person("PATCH", `/projects/${await to.projectId()}`, { status: "tracked" });
  tick();
  return answer;
}
