// Two wrong results of a bad text that `damaged-cell-known.jsonl` has no entry for. As there, a result that is another
// now is red, and the test of a fault that was mended goes.
import { expect, it } from "vitest";
import { carry, editSession, entryComputer, tick, workSummary, type EntryComputer } from "../helpers/entry-computer.js";

async function oneSession() {
  const c = await entryComputer();
  const sessionId = await c.finalize("work", {
    ...workSummary({ outcomes: ["Pruned"], decisions: ["Use blue"], nextSteps: ["Paint"] }),
    verification: { status: "passed", summary: "Looked at it" },
  });
  return { c, sessionId };
}

/** Damages the text as nobody's edit: the count of the record stays. */
function damage(c: EntryComputer, sessionId: string, column: string): void {
  const db = c.store.databaseHandle;
  const { vv } = db.prepare("SELECT vv FROM sessions WHERE id = ?").get(sessionId)!;
  db.prepare(`UPDATE sessions SET ${column} = '{damaged' WHERE id = ?`).run(sessionId);
  db.prepare("UPDATE sessions SET vv = ? WHERE id = ?").run(vv!, sessionId);
}

it("counts a verification nobody can read as one that is missing", async () => {
  const { c, sessionId } = await oneSession();
  const missing = async () =>
    (await c.agent("work_get_context", { projectRoot: c.root })).metadataFollowUps?.verificationMissing ?? 0;
  expect(await missing()).toBe(0);
  damage(c, sessionId, "verification_json");
  expect(await missing()).toBe(1);
});

it("keeps no text of an unreadable summary that a newer copy replaces", async () => {
  const importNewer = async (isDamaged: boolean) => {
    const { c, sessionId } = await oneSession();
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    await editSession(other, sessionId, workSummary({ outcomes: ["Pruned twice"] }));
    tick();
    if (isDamaged) damage(c, sessionId, "work_summary_json");
    const file = { bundle: await other.file(), remap: [{ from: other.root, to: c.root }], strategy: "newer-wins" };
    await c.person("POST", "/import", file);
    const { session, events } = await c.person("GET", `/sessions/${sessionId}`);
    const isKept = /damaged|"previous":\["Pruned"\]/u.test(JSON.stringify(events));
    return { outcomes: session.workSummary?.outcomes, isKept };
  };
  expect(await importNewer(false)).toEqual({ outcomes: ["Pruned twice"], isKept: true });
  expect(await importNewer(true)).toEqual({ outcomes: ["Pruned twice"], isKept: false });
});
