// The write bounds over real HTTP: a depth the schema refuses, and a value only the stored row shows to be too large.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { createApiHandler } from "../../apps/server/src/server.js";
import { finalizeInput, textOf, V } from "../helpers/write-bounds.js";
import { fixture } from "../helpers/repro-fixture.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function world() {
  const f = fixture();
  const { root } = f.project("orchard");
  const server = createServer(createApiHandler(f.store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise((resolve) => server.close(resolve)));
  const send = async (method: string, path: string, body: string) => {
    const response = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
      method,
      headers: { "content-type": "application/json" },
      body,
    });
    return { status: response.status, body: (await response.json()) as Record<string, unknown> };
  };
  return { f, root, send, db: (f.store as unknown as { db: DatabaseSync }).db };
}

describe("write bounds over HTTP", () => {
  it("answers 400, not a server error, to details of any depth", async () => {
    const { root, send, db } = await world();
    for (const depth of [101, 5_000, 600_000]) {
      const body = JSON.stringify(
        finalizeInput(root, "deep", { events: [{ type: "note", summary: "E", details: { n: "@@" } }] }),
      ).replace('"@@"', `${"[".repeat(depth - 1)}${"]".repeat(depth - 1)}`);
      const answer = await send("POST", "/api/work/finalize", body);
      expect(answer.status).toBe(400);
      expect(JSON.stringify(answer.body)).toContain("nest deeper than 100 levels");
    }
    expect(db.prepare("SELECT count(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("answers 413 stored_value_too_large in the request's language and stores nothing", async () => {
    const { root, send, db } = await world();
    const finalized = await send("POST", "/api/work/finalize", JSON.stringify(finalizeInput(root, "grown")));
    const { id } = finalized.body.session as { id: string };
    db.prepare("UPDATE sessions SET summary = ?").run(textOf("w", V - 3));
    const before = db.prepare("SELECT * FROM sessions").all();
    const append = (language: string) =>
      send(
        "PATCH",
        `/api/sessions/${id}/summary?locale=${language}`,
        JSON.stringify({ idempotencyKey: "a", mode: "append", summary: "more" }),
      );
    const english = await append("en-US");
    expect(english).toMatchObject({ status: 413, body: { code: "stored_value_too_large" } });
    expect(english.body.error).toMatch(/^summary would be 2,000,\d{3} characters; the limit is 2,000,000/);
    const chinese = await append("zh-TW");
    expect(chinese.body.error).toMatch(/^summary 會變成 2,000,\d{3} 字元，上限是 2,000,000，目前是 1,999,997。/);
    expect(db.prepare("SELECT * FROM sessions").all()).toEqual(before);
  });
});
