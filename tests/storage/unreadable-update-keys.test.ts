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

describe("a Session sent again whose row holds a part nobody can read", () => {
  function sent() {
    const { store, root } = worlds.open({ input: () => ({}) });
    const input = {
      projectRoot: root,
      idempotencyKey: "sent again",
      title: "Again",
      summary: "Said.",
      changedFiles: [],
    };
    const send = () => store.finalizeSession(input);
    const first = send();
    if (first.outcome !== "finalized") throw new Error(first.outcome);
    expect(send()).toMatchObject({ outcome: "finalized", duplicate: true });
    const damage = (column: string, text: string) =>
      store.databaseHandle.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(text, first.session.id);
    return { send, damage };
  }

  it.each(["{", '{"wiUpdateLog":2,"fingerprint":7}', "7"])("is no proven repeat without its print: %s", (text) => {
    const { send, damage } = sent();
    damage("request_fingerprint", text);
    expect(send()).toMatchObject({ outcome: "idempotency_conflict", cause: "unconfirmed" });
  });

  it.each([
    ["changedFiles", "changed_files_json", "[7]", "changedFilesFollowUp"],
    ["workSummary", "work_summary_json", '{"scope":7}', "workSummaryFollowUp"],
    ["verification", "verification_json", "{", "verificationFollowUp"],
  ])("is a repeat that names the part, and never says that none was given: %s", (field, column, text, followUp) => {
    const { send, damage } = sent();
    damage(column, text);
    expect(send()).toMatchObject({
      duplicate: true,
      session: { unreadable: [field] },
      [followUp]: { message: expect.stringMatching(/^The stored [\w ]+ cannot be read\. /u) },
    });
  });
});
