import { EventEmitter } from "node:events";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CHANGE_POSITION_HEADER,
  changedSince,
  EVENT_STREAM_RETRY_SECONDS,
  type ChangePosition,
} from "../../packages/core/src/index.js";
import { PROJECTIONS, WorkIntelligenceStore, type ProjectionDefinition } from "../../packages/storage/src/index.js";
import { projectionReadState } from "../../packages/storage/src/projector/read-gate.js";
import { runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { createApiHandler, type ApiHandler } from "../../apps/server/src/server.js";
import { buildProjections } from "../helpers/build-projections.js";
import { observeReads } from "../helpers/observe-reads.js";

const POLL_MS = 10;
const HEARTBEAT_MS = 15_000;
const [A, B] = PROJECTIONS as readonly [ProjectionDefinition, ProjectionDefinition];

let store: WorkIntelligenceStore;
let db: DatabaseSync;
let handler: ApiHandler;

beforeEach(() => {
  vi.useFakeTimers();
  store = new WorkIntelligenceStore(":memory:");
  db = store.databaseHandle;
  buildProjections(store);
  handler = createApiHandler(store, { eventPollIntervalMs: POLL_MS, maxEventClients: 3 });
});

afterEach(() => {
  handler.closeEventStreams();
  store.close();
  vi.useRealTimers();
});

/** What the stream was sent since the last `take`. */
async function connect() {
  let sent: string[] = [];
  const headers = new Map<string, string>();
  const response = Object.assign(new EventEmitter(), {
    destroyed: false,
    writableEnded: false,
    writeHead: () => undefined,
    setHeader: (name: string, value: string) => headers.set(name, value),
    write: (chunk: string) => sent.push(chunk),
    end: () => undefined,
  });
  const request = { url: "/api/events", method: "GET", headers: { host: "127.0.0.1" } };
  await handler(request as unknown as IncomingMessage, response as unknown as ServerResponse);
  sent = [];
  const take = () => {
    const taken = sent.map((chunk) => /^(?:event)?: (\S+)/.exec(chunk)![1]!);
    sent = [];
    return taken;
  };
  return { take, headers, close: () => response.emit("close") };
}

function poll(times = 1): void {
  vi.advanceTimersByTime(times * POLL_MS);
}

/** An answer of each projection, as a reader in this process gives it. */
function answer(...projections: ProjectionDefinition[]) {
  return runReadTransaction(db, () =>
    projectionReadState(
      db,
      projections.map((projection) => ({ projection })),
      "tracked",
    ),
  );
}

const pendingWalk = (projection: ProjectionDefinition) =>
  db.prepare("INSERT INTO projection_walks (name, entity_type, entity_id) VALUES (?, 'x', '')").run(projection.name);
const catchUp = (projection: ProjectionDefinition) =>
  db.prepare("DELETE FROM projection_walks WHERE name = ?").run(projection.name);
const bump = (column: "data_revision" | "audit_revision") =>
  db.exec(`UPDATE change_revisions SET ${column} = ${column} + 1`);

const reads = (times: number) => observeReads(db, () => poll(times)).reads.length;

describe("an answer that was behind is told of once its projection has caught up", () => {
  it("tells of the one that caught up while another never does, and then stays quiet", async () => {
    const client = await connect();
    pendingWalk(A);
    pendingWalk(B);
    answer(A, B);
    poll(3);
    expect(client.take()).toEqual([]);
    catchUp(A);
    poll();
    expect(client.take()).toEqual(["changed"]);
    answer(A, B);
    poll(10);
    expect(client.take()).toEqual([]);
  });

  it("tells each client, also one that connects after the first was told", async () => {
    const first = await connect();
    pendingWalk(A);
    answer(A);
    catchUp(A);
    poll();
    expect(first.take()).toEqual(["changed"]);
    const second = await connect();
    poll();
    expect([first.take(), second.take()]).toEqual([[], ["changed"]]);
    poll(10);
    expect([first.take(), second.take()]).toEqual([[], []]);
  });

  it("tells of an answer given before any client connected, and again after a reconnect", async () => {
    pendingWalk(A);
    answer(A);
    catchUp(A);
    const client = await connect();
    poll();
    expect(client.take()).toEqual(["changed"]);
    client.close();
    const back = await connect();
    poll();
    expect(back.take()).toEqual(["changed"]);
  });

  it("tells once when a newer build took the projection over, and then runs no further statement", async () => {
    const client = await connect();
    pendingWalk(A);
    answer(A);
    db.prepare("UPDATE projection_state SET version = version + 1 WHERE name = ?").run(A.name);
    poll();
    expect(client.take()).toEqual(["changed"]);
    expect(answer(A).completeness).toMatchObject({ reason: "newer_version" });
    expect(reads(10)).toBe(10);
    expect(client.take()).toEqual([]);
  });

  it("tells nothing while the projection stays behind, and looks at it once per poll for all clients", async () => {
    const clients = [await connect(), await connect()];
    pendingWalk(A);
    answer(A);
    answer(A);
    expect(reads(10)).toBe(20);
    expect(clients.map((client) => client.take())).toEqual([[], []]);
  });

  it("tells although every poll also sees an Agent read", async () => {
    const client = await connect();
    pendingWalk(A);
    answer(A);
    bump("audit_revision");
    poll();
    expect(client.take()).toEqual(["agent-reads-changed"]);
    catchUp(A);
    bump("audit_revision");
    poll();
    expect(client.take()).toEqual(["changed", "agent-reads-changed"]);
  });

  it("sends one event when the data changed too", async () => {
    const client = await connect();
    pendingWalk(A);
    answer(A);
    catchUp(A);
    bump("data_revision");
    poll(5);
    expect(client.take()).toEqual(["changed"]);
  });

  it("still sends changed and the heartbeat when the look at the projection fails", async () => {
    const client = await connect();
    pendingWalk(A);
    answer(A);
    const look = vi.spyOn(store, "hasCaughtUp").mockImplementation(() => {
      throw new Error("synthetic failure");
    });
    bump("data_revision");
    poll();
    expect(client.take()).toEqual(["changed"]);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(client.take()).toEqual(["keep-alive"]);
    look.mockRestore();
    catchUp(A);
    poll();
    expect(client.take()).toEqual(["changed"]);
  });

  it("still tells and beats when the change token cannot be read", async () => {
    const client = await connect();
    pendingWalk(A);
    answer(A);
    catchUp(A);
    vi.spyOn(store, "getChangeToken").mockImplementation(() => {
      throw new Error("synthetic failure");
    });
    poll();
    expect(client.take()).toEqual(["changed"]);
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(client.take()).toEqual(["keep-alive"]);
  });

  it("does not put off the heartbeat of the clients it tells nothing", async () => {
    const first = await connect();
    pendingWalk(A);
    answer(A);
    catchUp(A);
    poll();
    first.take();
    vi.advanceTimersByTime(HEARTBEAT_MS - 3 * POLL_MS);
    const second = await connect();
    poll();
    expect([first.take(), second.take()]).toEqual([[], ["changed"]]);
    poll();
    expect(first.take()).toEqual(["keep-alive"]);
  });

  it("runs only the change token's statement when no answer was behind", async () => {
    await connect();
    answer(...PROJECTIONS);
    expect(reads(1_000)).toBe(1_000);
  });
});

it("asks a refused stream to wait as long as the web app does", async () => {
  await Promise.all([connect(), connect(), connect()]);
  expect((await connect()).headers.get("Retry-After")).toBe(String(EVENT_STREAM_RETRY_SECONDS));
});

describe("the position a stream opens at", () => {
  /** What an answer of the API says it holds, and what a stream opened now announces changes after. */
  async function positions(url: string): Promise<string[]> {
    const told: string[] = [];
    const response = Object.assign(new EventEmitter(), {
      destroyed: false,
      writableEnded: false,
      writeHead: () => undefined,
      setHeader: (name: string, value: string) => void (name === CHANGE_POSITION_HEADER && told.push(value)),
      write: (chunk: string) => void told.push(...(/^event: position\ndata: (.+)\n\n$/.exec(chunk)?.slice(1) ?? [])),
      end: () => undefined,
    });
    const request = { url, method: "GET", headers: { host: "127.0.0.1" } };
    await handler(request as unknown as IncomingMessage, response as unknown as ServerResponse);
    return told;
  }
  const answered = async () => (await positions("/api/projects")).at(-1) as ChangePosition;
  const opened = async () => (await positions("/api/events")).at(-1) as ChangePosition;

  it("is the one of the answers while nothing changes, and later after any change", async () => {
    const before = await answered();
    expect(changedSince(before, await opened())).toBe(false);
    handler.closeEventStreams();
    for (const column of ["data_revision", "audit_revision"] as const) {
      const read = await answered();
      bump(column);
      expect(changedSince(read, await opened())).toBe(true);
      handler.closeEventStreams();
    }
  });

  it("holds across a restart of the server, which remembers nothing of the change", async () => {
    const read = await answered();
    bump("data_revision");
    handler = createApiHandler(store, { eventPollIntervalMs: POLL_MS });
    expect(changedSince(read, await opened())).toBe(true);
  });

  it("leaves to the next poll what another process wrote since the last one, so it is told once", async () => {
    await connect();
    const read = await answered();
    bump("data_revision");
    const second = await connect();
    expect(changedSince(read, await opened())).toBe(false);
    poll(3);
    expect(second.take()).toEqual(["changed"]);
  });
});
