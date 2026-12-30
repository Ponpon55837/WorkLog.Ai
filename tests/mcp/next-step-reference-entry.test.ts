import { describe, expect, it } from "vitest";
import {
  carry,
  entryComputer,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
  type Page,
} from "../helpers/entry-computer.js";

const FIRST = "等 GitHub PR #123 合併後再驗證上線流程";
const OTHER = "等 GitHub PR #124 合併後再驗證上線流程";

const items = async (c: EntryComputer, status: string) =>
  ((await c.person("GET", `/outstanding-items?status=${status}`)) as Page).items.map((item) => [item.id, item.text]);

const rewrite = (c: EntryComputer, sessionId: string, text: string): Promise<Answered> => {
  tick();
  return c.agent("work_update_session_work_summary", {
    sessionId,
    idempotencyKey: `to ${text}`,
    mode: "patch",
    workSummary: { nextSteps: [text] },
  });
};

const resolve = (c: EntryComputer, sessionId: string, id: string) =>
  c.agent("work_resolve_outstanding_items", { sessionId, resolvedOutstandingItemIds: [id] });

/** A Session that waits for pull request 123, and a later one that finished it. */
async function setup() {
  const c = await entryComputer();
  const source = await c.finalize("source", workSummary({ nextSteps: [FIRST] }));
  tick();
  const actor = await c.finalize("actor");
  const [[id]] = (await items(c, "pending")) as [[string, string]];
  return { c, source, actor, id };
}

/** Closes 123 by the ID read before the rewrite, then 124 by its own. */
async function closeBoth(c: EntryComputer, actor: string, id: string) {
  const [[next, text]] = (await items(c, "pending")) as [[string, string]];
  expect(text).toBe(OTHER);
  expect(next).not.toBe(id);
  await resolve(c, actor, id);
  expect(await items(c, "pending")).toEqual([[next, OTHER]]);
  expect(await resolve(c, actor, next)).toMatchObject({ outcome: "outstanding_items_resolved", resolved: 1 });
  expect(await items(c, "pending")).toEqual([]);
  expect(await items(c, "completed")).toContainEqual([next, OTHER]);
}

describe("a next step rewritten to wait for another pull request", () => {
  it("is another item, and the old one leaves the list with its history", async () => {
    const { c, source, id } = await setup();
    await rewrite(c, source, OTHER);
    const pending = await items(c, "pending");
    expect(pending).toEqual([[expect.not.stringContaining(id), OTHER]]);
    expect(await items(c, "not_needed")).toEqual([[id, FIRST]]);
    const events = (await c.file()).tables.outstanding_item_events as Answered[];
    expect(events.filter((event) => event.item_id === id).map((event) => event.to_status)).toEqual([
      "pending",
      "not_needed",
    ]);
  });

  it("stays open when the old ID is resolved late, and is resolved by its own", async () => {
    const { c, source, actor, id } = await setup();
    await rewrite(c, source, OTHER);
    await closeBoth(c, actor, id);
  });

  it("keeps the ID while the pull request is the same", async () => {
    const { c, source, id } = await setup();
    for (const text of ["等 GitHub PR #123 合併後，確認上線流程", "等 GitHub PR #123 合併後，確認上線流程。"]) {
      await rewrite(c, source, text);
      expect(await items(c, "pending")).toEqual([[id, text]]);
    }
  });

  it("is another item on the computer that takes in the rewrite, or rewrites what it took in", async () => {
    const { c, source, actor, id } = await setup();
    const [reader, writer] = [await entryComputer({ tracked: false }), await entryComputer({ tracked: false })];
    await carry(c, reader);
    await carry(c, writer);
    await rewrite(writer, source, OTHER);
    await carry(writer, reader);
    await closeBoth(reader, actor, id);
    await closeBoth(writer, actor, id);
  });
});
