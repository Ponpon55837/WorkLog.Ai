import { describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import {
  carry,
  entryComputer,
  idsOf,
  tick,
  workSummary,
  type EntryComputer,
  type Page,
} from "../helpers/entry-computer.js";

const AUTO = "agent_autonomous";
const USER = "user_requested";
const OLD = "Prune the fictional trees in winter.";
const OWN = "Water the fictional trees at noon.";
const NEW = "Label the fictional trees.";

const decisions = async (c: EntryComputer, status: "all" | "pending") =>
  (await c.person("GET", `/session-decisions?${c.project}&status=${status}`)) as Page;

async function states(c: EntryComputer) {
  const { items } = await decisions(c, "all");
  return Object.fromEntries(items.map((item) => [item.text, item]));
}

async function correct(c: EntryComputer, sessionId: string, key: string, list: unknown[]) {
  tick();
  return c.agent("work_update_session_work_summary", {
    sessionId,
    idempotencyKey: key,
    mode: "patch",
    workSummary: { decisions: list },
  });
}

/** What the next Agent review would judge. */
async function review(c: EntryComputer, key: string) {
  buildProjections(c.store);
  const { request } = await c.agent("work_request_agent_review", { projectRoot: c.root, idempotencyKey: key });
  const context = (await c.agent("work_get_agent_review_context", { requestId: request.id })) as Page;
  return { requestId: request.id as string, items: context.items };
}

/** A Session with a decision stored as a plain string and one an Agent took on its own, both unreviewed. */
async function setup() {
  const c = await entryComputer();
  const sessionId = await c.finalize("old", workSummary({ decisions: [OLD, { text: OWN, origin: AUTO }] }));
  return { c, sessionId, before: await states(c) };
}

describe("correcting where a decision came from over MCP", () => {
  it("gives an unreviewed decision the state a new one of that origin starts with, under its ID", async () => {
    const { c, sessionId, before } = await setup();
    expect(before[OLD]).toMatchObject({ reviewStatus: "confirmed" });
    const list = [
      { text: OLD, origin: AUTO },
      { text: OWN, origin: USER },
      { text: NEW, origin: AUTO },
      { text: "As asked.", origin: USER },
    ];
    await correct(c, sessionId, "fix", list);
    const after = await states(c);
    expect(after[OLD]).toMatchObject({ id: before[OLD]!.id, origin: AUTO, reviewStatus: "pending" });
    expect(after[OWN]).toMatchObject({ id: before[OWN]!.id, origin: USER, reviewStatus: "confirmed" });
    expect(after[NEW]!.reviewStatus).toBe(after[OLD]!.reviewStatus);
    expect(after["As asked."]!.reviewStatus).toBe(after[OWN]!.reviewStatus);

    const waiting = [after[OLD]!.id, after[NEW]!.id].sort();
    expect(idsOf(await decisions(c, "pending")).sort()).toEqual(waiting);
    expect(idsOf(await review(c, "next")).sort()).toEqual(waiting);

    await correct(c, sessionId, "fix", list);
    expect(await states(c)).toEqual(after);
    await correct(c, sessionId, "no origins", [OLD, OWN, NEW, "As asked."]);
    expect(await states(c)).toMatchObject({
      [OLD]: { id: before[OLD]!.id, origin: AUTO, reviewStatus: "pending" },
      [OWN]: { id: before[OWN]!.id, origin: USER, reviewStatus: "confirmed" },
    });
  });

  it("keeps what a person decided and what an Agent decided, with who and when", async () => {
    const { c, sessionId, before } = await setup();
    await correct(c, sessionId, "fix", [
      { text: OLD, origin: AUTO },
      { text: OWN, origin: AUTO },
    ]);
    const judged = { projectRoot: c.root, reviewStatus: "rejected" };
    await c.person("PATCH", `/session-decisions/${before[OLD]!.id}/review`, judged);
    const { requestId, items } = await review(c, "next");
    const { results } = await c.agent("work_submit_agent_review_verdicts", {
      requestId,
      idempotencyKey: "verdict",
      verdicts: items.map(({ id, seen }) => ({
        itemKind: "decision",
        itemId: id,
        seen,
        verdict: "reject",
        reason: "No.",
      })),
    });
    expect(results).toEqual({ applied: [0] });
    const reviewed = await states(c);
    const verdictOf = ({ id, reviewStatus, reviewedAt, reviewSource }: Record<string, unknown>) => ({
      id,
      reviewStatus,
      reviewedAt,
      reviewSource,
    });
    expect([reviewed[OLD]!.reviewStatus, reviewed[OWN]!.reviewStatus]).toEqual(["rejected", "rejected"]);
    for (const origin of [USER, AUTO]) {
      await correct(c, sessionId, `to ${origin}`, [
        { text: OLD, origin },
        { text: OWN, origin },
      ]);
      const now = await states(c);
      for (const text of [OLD, OWN]) {
        expect(now[text]!.origin).toBe(origin);
        expect(verdictOf(now[text]!)).toEqual(verdictOf(reviewed[text]!));
      }
    }
  });

  it("holds for a decision another computer's file brought, and travels back", async () => {
    const { c, sessionId, before } = await setup();
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    await correct(other, sessionId, "fix", [
      { text: OLD, origin: AUTO },
      { text: OWN, origin: USER },
    ]);
    const expected = {
      [OLD]: { id: before[OLD]!.id, origin: AUTO, reviewStatus: "pending" },
      [OWN]: { id: before[OWN]!.id, origin: USER, reviewStatus: "confirmed" },
    };
    expect(await states(other)).toMatchObject(expected);
    await carry(other, c);
    expect(await states(c)).toMatchObject(expected);
    expect(idsOf(await decisions(c, "pending"))).toEqual([before[OLD]!.id]);
    expect(idsOf(await review(c, "next"))).toEqual([before[OLD]!.id]);
  });
});
