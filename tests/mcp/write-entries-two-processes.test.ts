/*
 *   { the answers of two processes that send the same call at once, what is stored }
 *     = { the answers of the same call sent twice in turn, what is stored }
 *
 * Ids and times are each run's own, so both sides are compared without them.
 */
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  connectProcess,
  KNOWLEDGE_WRITES,
  REQUEST_WRITES,
  send,
  SESSION_WRITES,
} from "../helpers/mcp-write-entries.js";
import { BarrierSandbox } from "../helpers/old-writer-barrier.js";
import { DERIVED, WriteWorlds, type Answer, type WriteEntry } from "../helpers/write-world.js";

const ENTRIES: Readonly<Record<string, WriteEntry>> = { ...SESSION_WRITES, ...KNOWLEDGE_WRITES, ...REQUEST_WRITES };
/** Long enough for both calls to have asked everything they ask before the lock. */
const HELD_MS = 400;

let worlds: WriteWorlds;
let sandbox: BarrierSandbox;
beforeAll(() => {
  worlds = new WriteWorlds();
  sandbox = new BarrierSandbox();
});
afterAll(async () => {
  worlds.close();
  await sandbox.stopAll();
});

const plain = (value: unknown): string =>
  JSON.stringify(value)
    .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gu, "id")
    .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/gu, "time")
    .replace(/\b\d{13}\b/gu, "time")
    .replace(/[0-9a-f]{64}/gu, "hash");

function stored(path: string): string[] {
  // A client's close does not wait past a few seconds for its server, and the last one to end locks out readers.
  const db = new DatabaseSync(path, { readOnly: true, timeout: 5_000 });
  try {
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((row) => String(row.name))
      .filter((name) => !DERIVED.test(name));
    return tables.flatMap((name) =>
      db
        .prepare(`SELECT * FROM "${name}"`)
        .all()
        .map((row) => `${name} ${plain(row)}`)
        .sort(),
    );
  } finally {
    db.close();
  }
}

const answers = (all: readonly Answer[], { supplements = [] }: WriteEntry): string[] =>
  all
    .map(({ failed, body }) => {
      const kept = Object.entries(body as object).filter(([key]) => !supplements.includes(key));
      return plain([failed, kept]);
    })
    .sort();

/** Holds the write lock until each server has the call, so that neither has seen the other's commit when it asks. */
async function atOnce(path: string, name: string, input: object): Promise<Answer[]> {
  const clients = await Promise.all([connectProcess(sandbox, path), connectProcess(sandbox, path)]);
  // The copy is no WAL database until a server opens it, so its commit waits for the readers the servers are.
  const holder = new DatabaseSync(path, { timeout: 5_000 });
  try {
    await Promise.all(clients.map((client) => client.listTools()));
    holder.exec("BEGIN IMMEDIATE");
    const sent = clients.map((client) => send(client, name, input));
    await delay(HELD_MS);
    holder.exec("COMMIT");
    return await Promise.all(sent);
  } finally {
    holder.close();
    await Promise.all(clients.map((client) => client.close()));
  }
}

async function inTurn(path: string, name: string, input: object): Promise<Answer[]> {
  const client = await connectProcess(sandbox, path);
  try {
    return [await send(client, name, input), await send(client, name, input)];
  } finally {
    await client.close();
  }
}

describe("the same call from two processes at once", () => {
  it.each(Object.keys(ENTRIES))("%s: answers and stores what two calls in turn do", async (name) => {
    const entry = ENTRIES[name]!;
    const w = worlds.open(entry);
    const input = entry.input(w);
    const [once, together] = ["turn", "once"].map((run) => {
      const path = join(sandbox.root, `${name.replaceAll(" ", "-")}-${run}.sqlite`);
      w.store.databaseHandle.prepare("VACUUM INTO ?").run(path);
      return path;
    }) as [string, string];
    const [turns, twins] = await Promise.all([inTurn(once, name, input), atOnce(together, name, input)]);
    expect(answers(twins, entry)).toEqual(answers(turns, entry));
    expect(stored(together)).toEqual(stored(once));
  });
});
