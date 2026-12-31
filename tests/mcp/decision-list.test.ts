import { describe, expect, it } from "vitest";
import { agentSessionDecision } from "../../apps/mcp/src/decision-list.js";
import {
  AGENT_ANSWER_CHARACTERS,
  KEYSET_CURSOR_SHAPES,
  itemWeight,
  listFrameLength,
} from "../../packages/core/src/index.js";
import { AGENT_DECISIONS_PAGE_LIMIT, LIGHTEST_SESSION_DECISION } from "../../packages/schema/src/index.js";
import {
  entryComputer,
  idsOf,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
} from "../helpers/entry-computer.js";

const OPERATION = "work_list_decisions";
const USER = "user_requested";

/** Every page of one list, from an entry that takes a cursor. */
async function walk(page: (cursor?: string) => Promise<Answered>): Promise<Answered[]> {
  const pages: Answered[] = [];
  for (let cursor: string | undefined; ;) {
    const answer = await page(cursor);
    expect(answer.outcome).toBe("session_decisions");
    pages.push(answer);
    cursor = answer.completeness?.nextCursor as string | undefined;
    if (!cursor) return pages;
  }
}

const agentWalk = (c: EntryComputer, input: object) =>
  walk((cursor) => c.agent(OPERATION, { ...input, ...(cursor && { cursor }) }));
const personWalk = (c: EntryComputer, query: string) =>
  walk((cursor) =>
    c.person("GET", `/session-decisions?${query}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`),
  );
const idsIn = (pages: Answered[]) => pages.flatMap((page) => idsOf(page as { items: Answered[] }));

/** Three Sessions: each with a user's, an Agent's and an unmarked decision, and the last with nothing left open. */
async function setup() {
  const c = await entryComputer();
  const sessions = [];
  for (const [index, nextSteps] of [["Prune.", "Water."], ["Label."], []].entries()) {
    tick();
    const decisions = [
      { text: `Plant fictional pears ${index}.`, origin: USER },
      { text: `Paint the shed ${index}.`, origin: "agent_autonomous" },
      `Order pears ${index}.`,
    ];
    sessions.push(await c.finalize(`k${index}`, workSummary({ decisions, nextSteps })));
  }
  return { c, sessions };
}

describe("work_list_decisions", () => {
  it("derives limit's bound from the lightest decision the answer can carry", () => {
    const { sessionTitle, completedAt, ...rest } = LIGHTEST_SESSION_DECISION;
    const stored = {
      ...rest,
      sessionTitle,
      sessionCompletedAt: completedAt,
      projectId: "",
      projectName: "",
      position: 0,
    };
    expect(itemWeight(agentSessionDecision(stored, true))).toBe(itemWeight(LIGHTEST_SESSION_DECISION));
    const frame = listFrameLength("session_decisions", KEYSET_CURSOR_SHAPES.decisionsByCompleted);
    expect(AGENT_DECISIONS_PAGE_LIMIT).toBe(
      Math.floor((AGENT_ANSWER_CHARACTERS - frame) / itemWeight(LIGHTEST_SESSION_DECISION)),
    );
  });

  it("lists the decisions a person decided beside their Session, and says how many have no origin", async () => {
    const { c, sessions } = await setup();
    const [page, ...more] = await agentWalk(c, { projectRoot: c.root, origin: USER });
    expect(more).toEqual([]);
    expect(page).toMatchObject({ total: 3, unspecifiedOriginCount: 3, project: { name: "Orchard" } });
    expect(page!.items).toEqual(
      [2, 1, 0].map((index) => ({
        id: expect.any(String),
        text: `Plant fictional pears ${index}.`,
        origin: USER,
        reviewStatus: "confirmed",
        sessionId: sessions[index],
        sessionTitle: `Work k${index}`,
        completedAt: expect.any(String),
        sessionOpenItemCount: 2 - index,
        followUp: { state: "unknown", left: [{ state: "unknown", reason: "unsaid" }] },
      })),
    );
    // Without a project at the top, each decision names its own.
    const [everywhere] = await agentWalk(c, { origin: USER });
    expect(everywhere).not.toHaveProperty("project");
    expect(everywhere!.items[0]).toMatchObject({ projectName: "Orchard" });
  });

  it("gives an Agent and a person the same list and the same counts for the same filters", async () => {
    const { c } = await setup();
    const projectId = await c.projectId();
    const filters: Array<Record<string, string>> = [
      {},
      { origin: "unspecified" },
      { status: "pending" },
      { q: "PEARS order" },
      { projectId, origin: USER, q: "pears" },
      { from: "2030-01-01", to: "2030-01-02" },
      { from: "2030-02-01" },
    ];
    for (const filter of filters) {
      const label = JSON.stringify(filter);
      const agent = await agentWalk(c, { ...filter, limit: 2 });
      const person = await personWalk(c, new URLSearchParams({ status: "all", limit: "2", ...filter }).toString());
      expect(idsIn(agent), label).toEqual(idsIn(person));
      expect(agent[0]!.total, label).toBe(idsIn(agent).length);
      for (const count of ["total", "unspecifiedOriginCount"]) {
        expect(agent[0]![count], label).toBe(person[0]![count]);
        for (const page of [...agent.slice(1), ...person.slice(1)]) expect(page).not.toHaveProperty(count);
      }
    }
  });

  it("refuses a cursor after a filter changed, at both entries", async () => {
    const { c } = await setup();
    const { nextCursor: cursor } = (await c.agent(OPERATION, { limit: 2 })).completeness;
    expect(await c.agent(OPERATION, { origin: USER, cursor })).toMatchObject({ outcome: "invalid_cursor" });
    const same = await c.person("GET", `/session-decisions?status=all&cursor=${encodeURIComponent(cursor)}`);
    expect(same).toMatchObject({ outcome: "session_decisions" });
    const changed = await c.person("GET", `/session-decisions?status=all&q=pears&cursor=${encodeURIComponent(cursor)}`);
    expect(JSON.stringify(changed)).toContain("invalid_cursor");
  });

  it("fills pages up to the answer's size, says the list goes on, and gives each decision once", async () => {
    const c = await entryComputer();
    for (let index = 0; index < 4; index += 1) {
      const decisions = Array.from({ length: 15 }, (_, at) => ({
        text: `${index}-${at} ${"字".repeat(900)}`,
        origin: USER,
      }));
      await c.finalize(`k${index}`, workSummary({ decisions }));
    }
    const pages = await agentWalk(c, {});
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) expect(JSON.stringify(page).length).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    for (const page of pages.slice(0, -1))
      expect(page.completeness).toMatchObject({ state: "partial", reason: "response_budget" });
    expect(new Set(idsIn(pages)).size).toBe(60);
    expect(idsIn(pages)).toHaveLength(60);
    expect(pages[0]!.total).toBe(60);
  });

  it("tells an untracked project from an empty list, and names the words it did not use", async () => {
    const { c } = await setup();
    await c.person("PATCH", `/projects/${await c.projectId()}`, { status: "paused" });
    expect(await c.agent(OPERATION, { projectRoot: c.root })).toMatchObject({ outcome: "skipped" });
    await c.person("PATCH", `/projects/${await c.projectId()}`, { status: "tracked" });
    const none = await c.agent(OPERATION, { projectRoot: c.root, q: "a b c d e f g h ignored" });
    expect(none).toMatchObject({ outcome: "session_decisions", items: [], total: 0, warnings: [expect.any(String)] });
  });
});
