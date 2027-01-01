// A key whose entry nobody can read: the write is not done again, and nobody is told that the request was another one.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stored, WriteWorlds, type WriteWorld } from "../helpers/write-world.js";

let worlds: WriteWorlds;
beforeAll(() => {
  worlds = new WriteWorlds();
});
afterAll(() => worlds.close());

const SUMMARY_LOG = "session_summary_updates SET summary";
const WRITES: Record<string, { log: string; send: (w: WriteWorld, sessionId: string, baseVersion: string) => object }> =
  {
    "a Session's summary": {
      log: SUMMARY_LOG,
      send: ({ store }, sessionId) =>
        store.updateSessionSummary({ sessionId, idempotencyKey: "again", summary: "Seen." }),
    },
    "a Session's work summary": {
      log: "session_work_summary_updates SET work_summary_json",
      send: ({ store }, sessionId) =>
        store.updateSessionWorkSummary(
          { sessionId, idempotencyKey: "again", mode: "patch", workSummary: { outcomes: ["Seen."] } },
          "web",
        ),
    },
    "an editor's save": {
      log: SUMMARY_LOG,
      send: ({ store }, sessionId, baseVersion) =>
        store.saveSessionEdits({ sessionId, idempotencyKey: "again", baseVersion, summary: "Seen." }, "web"),
    },
  };

describe("a request sent again under a key whose entry nobody can read", () => {
  it.each(
    Object.keys(WRITES).flatMap((name) =>
      ["cut off", "{", '{"wiUpdateLog":2,"fingerprint":7}'].map((text) => [name, text]),
    ),
  )("is refused as one nobody can confirm: %s (%s)", (name, text) => {
    const w = worlds.open({ input: () => ({}) });
    const { log, send } = WRITES[name]!;
    const sessionId = w.ids.first!;
    const baseVersion = w.store.getSessionDetail(sessionId)!.session.writeRevision!;
    const first = send(w, sessionId, baseVersion);
    expect(send(w, sessionId, baseVersion)).toMatchObject({ outcome: (first as { outcome: string }).outcome });
    const [table, , column] = log.split(" ");
    const value = text === "cut off" ? `substr(${column}, 1, length(${column}) - 1)` : `'${text}'`;
    const db = w.store.databaseHandle;
    expect(db.prepare(`UPDATE ${table} SET ${column} = ${value} WHERE idempotency_key = 'again'`).run().changes).toBe(
      1,
    );
    const before = stored(w);
    expect(send(w, sessionId, baseVersion)).toMatchObject({
      outcome: expect.stringContaining("idempotency_conflict"),
      cause: "unconfirmed",
    });
    expect(stored(w)).toEqual(before);
  });
});
