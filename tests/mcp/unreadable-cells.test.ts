// What an Agent's context and the history of a Session say beside a cell nobody can read.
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

it("counts a verification nobody can read apart from those that are missing", async () => {
  const { c, sessionId } = await oneSession();
  const followUps = async () => (await c.agent("work_get_context", { projectRoot: c.root })).metadataFollowUps ?? {};
  expect(await followUps()).not.toHaveProperty("verificationUnreadable");
  damage(c, sessionId, "verification_json");
  expect(await followUps()).toMatchObject({ verificationMissing: 0, verificationUnreadable: 1 });
});

it("counts a file list nobody can read apart from those that are missing", async () => {
  const { c, sessionId } = await oneSession();
  const followUps = async () => (await c.agent("work_get_context", { projectRoot: c.root })).metadataFollowUps ?? {};
  await c.agent("work_finalize_session", {
    projectRoot: c.root,
    idempotencyKey: "other",
    title: "Other",
    summary: "Synthetic.",
    ...workSummary({}),
    changedFiles: ["a.ts"],
    verification: { status: "passed" },
  });
  const before = await followUps();
  expect(before).not.toHaveProperty("changedFilesUnreadable");
  damage(c, sessionId, "changed_files_json");
  expect(await followUps()).toMatchObject({
    changedFilesMissing: before.changedFilesMissing,
    changedFilesUnreadable: 1,
  });
});

it("names in a receipt what it cannot say of a Session, instead of no files and no check", async () => {
  const { c, sessionId } = await oneSession();
  damage(c, sessionId, "changed_files_json");
  damage(c, sessionId, "verification_json");
  const { session } = await c.agent("work_update_session_title", { sessionId, title: "Pruned" });
  expect(session).toMatchObject({ unreadable: ["verification", "changedFiles"] });
  expect(session).not.toHaveProperty("changedFilesCount");
  expect(session).not.toHaveProperty("verificationStatus");
});

it("says of sections nobody can read that they are damaged, and only of no sections that none came", async () => {
  const c = await entryComputer();
  const sent = {
    projectRoot: c.root,
    idempotencyKey: "sent again",
    title: "Pruned",
    summary: "Synthetic.",
    ...workSummary({ outcomes: ["Pruned"] }),
    changedFiles: ["a.ts"],
    verification: { status: "passed" },
  };
  const { session, next = [] } = await c.agent("work_finalize_session", sent);
  const codesWith = async (stored: string) => {
    c.store.databaseHandle.prepare("UPDATE sessions SET work_summary_json = ? WHERE id = ?").run(stored, session.id);
    const again = await c.agent("work_finalize_session", sent);
    expect(again.duplicate).toBe(true);
    return again.next.filter((code: string) => !next.includes(code));
  };
  expect(await codesWith("{")).toEqual(["summary_sections_unreadable"]);
  expect(await codesWith("{}")).toEqual(["summary_sections_missing"]);
});

it("does not complete a record that may be finished already, and writes nothing of the call", async () => {
  const c = await entryComputer();
  const sessionId = await c.finalize("work", { title: "Begun", verification: { status: "in_progress" } });
  damage(c, sessionId, "verification_json");
  const read = () => c.store.databaseHandle.prepare("SELECT * FROM sessions WHERE id = ?").get(sessionId);
  const before = read();
  const answer = await c.agent("work_finalize_session", {
    projectRoot: c.root,
    idempotencyKey: "work",
    title: "Done",
    summary: "All of it.",
    changedFiles: [],
    workSummary: { outcomes: ["Done"], scope: [], decisions: [], verification: [], nextSteps: [] },
    verification: { status: "passed" },
  });
  expect(answer).toMatchObject({ outcome: "idempotency_conflict", cause: "unconfirmed", sessionId });
  expect(read()).toEqual(before);
});

it("keeps the text of an unreadable summary that a newer copy replaces", async () => {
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
  expect(await importNewer(true)).toEqual({ outcomes: ["Pruned twice"], isKept: true });
});
