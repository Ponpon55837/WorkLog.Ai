import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import { carry, entryComputer, tick, type Answered, type EntryComputer } from "../helpers/entry-computer.js";

const SLUG = "architecture";
const ROUTES = "src/harbor/routes.ts";
/** Long enough that a review-only read is shorter than the page. */
const PADDING = " The verified rule for this fictional topic stays small and cites its sources.".repeat(6);
let c: EntryComputer;
let routing: string;
let late: string;

const day = (dayOfMonth: number): string => new Date(Date.UTC(2029, 10, dayOfMonth, 10)).toISOString();
const work = (key: string, on: number, changedFiles: string[]): Promise<string> =>
  c.finalize(key, { completedAt: day(on), changedFiles });
const pageOf = (at = c) => ({ projectRoot: at.root, slug: SLUG });
const read = async (more: object = {}, at = c): Promise<Answered> => {
  tick();
  return at.agent("work_get_knowledge_page_context", { ...pageOf(at), ...more });
};
const check = async (reviewToken: string, throughSessionId?: string): Promise<void> => {
  tick();
  const answer = await c.agent("work_mark_knowledge_page_checked", {
    ...pageOf(),
    reviewToken,
    ...(throughSessionId ? { throughSessionId } : {}),
  });
  expect(answer.outcome).toBe("knowledge_page_checked");
};
const addFiles = async (sessionId: string, changedFiles: string[]): Promise<void> => {
  tick();
  await c.agent("work_update_session_metadata", { sessionId, changedFiles });
};
const link = async (sessionId: string, relatedSessionId: string): Promise<void> => {
  tick();
  await c.agent("work_link_sessions", { sessionId, relatedSessionId, relation: "related", linked: true });
};

/** The late Sessions by heading in a review-only read, those of the full read, and the count the page's list shows. */
async function waiting(at = c) {
  const review = await read({ reviewOnly: true }, at);
  const full = await read({}, at);
  const { items } = await at.person("GET", `/knowledge-pages?${at.project}`);
  const sections = (review.sections ?? []) as Answered[];
  return {
    sections: Object.fromEntries(sections.map((section) => [section.heading, section.lateSessionIds ?? []])),
    full: full.sessions.map((session: Answered) => session.id),
    count: items[0].newSessionCount,
  };
}
const NOTHING = { sections: {}, full: [], count: 0 };
const inRouting = (...ids: string[]) => ({ sections: { Routing: ids }, full: ids, count: ids.length });

/** A page checked through 14 November, to which a Session of 9 November told nothing yet. */
beforeEach(async () => {
  c = await entryComputer();
  buildProjections(c.store);
  await work("seed", 1, ["README.md"]);
  routing = await work("routing", 10, [ROUTES]);
  const queueing = await work("queueing", 10, ["src/harbor/queue.ts"]);
  const docs = await work("docs", 10, ["docs/harbor.md"]);
  await work("clock", 12, ["src/harbor/clock.ts"]);
  await c.person("POST", "/knowledge-pages/update-requests", pageOf());
  const { reviewToken } = await read();
  tick();
  const saved = await c.agent("work_save_knowledge_page", {
    ...pageOf(),
    idempotencyKey: "v1",
    reviewToken,
    sections: [
      { heading: "Routing", content: `Routes live in one file.${PADDING}`, sourceSessionIds: [routing] },
      { heading: "Queueing", content: `Jobs queue in order.${PADDING}`, sourceSessionIds: [queueing] },
      { heading: "Docs", content: `Docs mirror the routes.${PADDING}`, sourceSessionIds: [docs] },
    ],
  });
  expect(saved.outcome).toBe("knowledge_page_saved");
  late = await work("late", 9, ["src/other/a.ts"]);
  const newer = await work("newer", 14, ["src/other/b.ts"]);
  await check((await read({ reviewOnly: true })).reviewToken, newer);
  expect(await waiting()).toEqual(NOTHING);
});

const TELLS = [
  ["a file", () => addFiles(late, [ROUTES])],
  ["a link from it", () => link(late, routing)],
  ["a link to it", () => link(routing, late)],
] as const;

describe("a Session that becomes related after the page was checked past it (#620)", () => {
  it.each(TELLS)("is offered once %s tells so, and leaves once a new read is checked", async (_name, tell) => {
    await tell();
    expect(await waiting()).toEqual(inRouting(late));
    expect((await c.person("GET", `/sessions/${late}`)).session.completedAt).toBe(day(9));
    await check((await read({ reviewOnly: true })).reviewToken);
    expect(await waiting()).toEqual(NOTHING);
    await tell();
    expect(await waiting()).toEqual(NOTHING);
  });

  it.each(TELLS)("is not passed by a token read before %s told so", async (_name, tell) => {
    const next = await work("next", 15, [ROUTES]);
    const { reviewToken, checkedThroughCandidate } = await read({ reviewOnly: true });
    await tell();
    expect(checkedThroughCandidate).toBe(next);
    await check(reviewToken, next);
    expect((await waiting()).sections).toEqual({ Routing: [late] });
  });

  it("is offered on another computer that took the checked page before the file was told", async () => {
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    buildProjections(other.store);
    expect(await waiting(other)).toEqual(NOTHING);
    await addFiles(late, [ROUTES]);
    await carry(c, other);
    expect(await waiting(other)).toEqual(inRouting(late));
  });

  it("is not offered for another summary, an unrelated file or link, or another project's Session", async () => {
    tick();
    const { session } = await c.person("PATCH", `/sessions/${late}/summary`, {
      summary: "Other words.",
      idempotencyKey: "edit",
    });
    expect(session.summary).toBe("Other words.");
    await addFiles(late, ["src/other/c.ts"]);
    const stranger = await work("stranger", 8, ["src/other/d.ts"]);
    await check((await read({ reviewOnly: true })).reviewToken);
    await link(late, stranger);
    const rootPath = join(dirname(c.root), "elsewhere");
    mkdirSync(rootPath);
    const project = await c.person("POST", "/projects", { name: "Elsewhere", rootPath });
    await c.person("PATCH", `/projects/${project.id}`, { status: "tracked" });
    const foreign = { projectRoot: rootPath, completedAt: day(8) };
    await addFiles(await c.finalize("foreign", foreign), [ROUTES]);
    expect(await waiting()).toEqual(NOTHING);
  });

  it("follows a void and a restore", async () => {
    await addFiles(late, [ROUTES]);
    for (const [voided, expected] of [
      [true, NOTHING],
      [false, inRouting(late)],
    ] as const) {
      tick();
      await c.agent("work_void_session", { sessionId: late, voided, reason: "Fixture." });
      expect(await waiting()).toEqual(expected);
    }
  });

  it("is listed once over the reads it takes when more are told than one answer holds", async () => {
    const all: string[] = [];
    for (let index = 0; index < 65; index += 1) all.push(await work(`old-${index}`, 8, [`src/other/${index}.ts`]));
    await check((await read({ reviewOnly: true })).reviewToken);
    expect(await waiting()).toEqual(NOTHING);
    for (const id of all) await addFiles(id, [ROUTES]);
    const seen: string[] = [];
    const states: string[] = [];
    while (seen.length < all.length) {
      const answer = await read({ reviewOnly: true });
      expect(answer.sessions.length).toBeGreaterThan(0);
      states.push(answer.completeness?.state ?? "complete");
      seen.push(...answer.sessions.map((session: Answered) => session.id));
      await check(answer.reviewToken);
    }
    expect(states).toEqual(["partial", "complete"]);
    expect(seen.sort()).toEqual(all.sort());
    expect(await waiting()).toEqual(NOTHING);
  });
});
