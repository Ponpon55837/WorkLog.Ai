// What a context leaves out of its relevant lists is derived from every match and what the answer shows, so no list
// that has matches is empty and the counts say how many more there are.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ContextResult } from "../../packages/core/src/index.js";
import { ContextRecallService, type ContextFocus } from "../../packages/storage/src/context-recall-service.js";
import { buildProjections, indexSearch } from "../helpers/build-projections.js";
import { omissionWorld } from "../helpers/omission-world.js";

const TASK = "kiln glaze crawling";
const BUDGET = 9_800;
/** Raise for a full run (WI_OMISSION_WORLDS=1000); WI_OMISSION_FIRST splits it into shards. */
const WORLDS = Number(process.env.WI_OMISSION_WORLDS ?? 8);
const FIRST = Number(process.env.WI_OMISSION_FIRST ?? 1);
const WORDS = ["kestrel", "sluice", "lantern"];
const readWith = (type: string) =>
  `work_recall types ["${type}"], limit 30; for more, use more specific words or a from/to range`;
const worlds: Array<ReturnType<typeof omissionWorld>> = [];

afterEach(() => {
  for (const world of worlds.splice(0)) world.close();
});

function world() {
  const made = omissionWorld();
  worlds.push(made);
  return made;
}

function seeded(sessions: number, knowledge: number, options: { weakSessions?: boolean; long?: number } = {}) {
  const { weakSessions = false, long = 0 } = options;
  const made = world();
  const { root } = made.addProject("kiln");
  const pad = " and the plain shelf notes".repeat(long);
  for (let index = 0; index < sessions; index += 1) {
    made.session(root, weakSessions ? `Studio day ${index}` : `Kiln glaze crawling ${index}`, {
      summary: weakSessions ? `A kiln vent moved ${index}${pad}.` : `Kiln glaze crawling again ${index}${pad}.`,
      decisions: long ? [`Choice ${index}${pad}`] : [],
    });
  }
  for (let index = 0; index < knowledge; index += 1) {
    made.knowledge(root, weakSessions ? `Kiln glaze crawling rule ${index}` : `Dust rule ${index}`, {
      body: `${weakSessions ? "Kiln glaze crawling" : "Glaze crawls in a kiln"} ${index}${pad}`,
    });
  }
  indexSearch(made.store.databaseHandle);
  return { ...made, root };
}

function contextOf(made: { store: ReturnType<typeof omissionWorld>["store"] }, root?: string, focus?: ContextFocus) {
  const context = made.store.getContext(root, focus ?? { task: TASK });
  if (context.outcome !== "context") throw new Error(context.outcome);
  return context;
}

const omissionOf = (context: ContextResult, section: string) =>
  context.omitted?.find((candidate) => candidate.section === section);

const namedIds = (omission: ReturnType<typeof omissionOf>) => [
  ...(omission?.ids ?? []),
  ...(omission?.entries ?? []).map((entry) => entry.id),
];

function shownIds(context: ContextResult, type: "session" | "knowledge"): Set<string> {
  const supplements = (context.relevant?.supplements ?? []).filter((item) => item.type === type);
  const lists =
    type === "session"
      ? [context.relevant!.sessions, context.recentSessions, supplements]
      : [context.relevant!.knowledge, context.recentKnowledge, supplements, context.conventions?.items ?? []];
  return new Set(lists.flatMap((list) => list.map(({ id }) => id)));
}

/** Runs of the statements that read a title or a trust state, counted per kind. */
function countNamingReads(made: { store: ReturnType<typeof omissionWorld>["store"] }) {
  const reads = { sessionTitles: 0, knowledgeTitles: 0, trust: 0 };
  const kinds = [
    ["sessionTitles", /^SELECT s\.id, s\.title FROM/],
    ["knowledgeTitles", /^SELECT k\.id, k\.title FROM/],
    ["trust", /k\.convention_withdrawal_json[\s\S]*FROM json_each\(\?\) ids CROSS JOIN knowledge k/],
  ] as const;
  const db = made.store.databaseHandle;
  const prepare = db.prepare.bind(db);
  vi.spyOn(db, "prepare").mockImplementation((sql) => {
    const statement = prepare(sql);
    const kind = kinds.find(([, pattern]) => pattern.test(sql))?.[0];
    if (kind) {
      const all = statement.all.bind(statement);
      vi.spyOn(statement, "all").mockImplementation((...values) => {
        reads[kind] += 1;
        return all(...(values as Parameters<typeof all>));
      });
    }
    return statement;
  });
  return reads;
}

/** The context, and the reads that naming the left-out matches added to it. */
function namingReads(made: ReturnType<typeof seeded>) {
  const reads = countNamingReads(made);
  const context = contextOf(made, made.root);
  const named = { ...reads };
  const service = ContextRecallService.prototype as unknown as { nameMatched: () => void };
  const unnamed = vi.spyOn(service, "nameMatched").mockImplementation(() => {});
  contextOf(made, made.root);
  unnamed.mockRestore();
  const added = {
    sessionTitles: 2 * named.sessionTitles - reads.sessionTitles,
    knowledgeTitles: 2 * named.knowledgeTitles - reads.knowledgeTitles,
    trust: 2 * named.trust - reads.trust,
  };
  vi.restoreAllMocks();
  return { context, added };
}

describe("the relevant lists of a context", () => {
  it.each([
    ["15 Sessions and 12 Knowledge", 15, 12, {}],
    ["30 Sessions and 12 Knowledge", 30, 12, {}],
    ["30 long Sessions and 12 long Knowledge", 30, 12, { long: 12 }],
    ["12 Sessions under 30 stronger Knowledge", 12, 30, { weakSessions: true }],
  ])("show some of both and count the rest: %s", (_, sessions, knowledge, options) => {
    const made = seeded(sessions, knowledge, options);
    const context = contextOf(made, made.root);

    for (const [type, section, total] of [
      ["session", "relevant.sessions", sessions],
      ["knowledge", "relevant.knowledge", knowledge],
    ] as const) {
      const omission = omissionOf(context, section);
      expect(shownIds(context, type).size + (omission?.count ?? 0)).toBe(total);
      if (!omission) continue;
      expect(omission.readWith).toBe(readWith(type));
      expect(namedIds(omission).length + (omission.moreIds ?? 0)).toBe(omission.count);
      expect(omission.high).toBe(omission.count);
      expect(omission).not.toHaveProperty("approximate");
    }
    expect(context.relevant!.sessions.length).toBeGreaterThan(0);
    expect(context.relevant!.knowledge.length).toBeGreaterThan(0);
    expect(context.relevant).not.toHaveProperty("knowledgeHint");
    expect(JSON.stringify(context).length).toBeLessThanOrEqual(BUDGET);
  });

  it("names titles of the best matches left out while there is room, at most one a list", () => {
    const made = seeded(30, 30, { weakSessions: true });
    const context = contextOf(made, made.root);

    for (const section of ["relevant.sessions", "relevant.knowledge"]) {
      const entries = omissionOf(context, section)?.entries ?? [];
      expect(entries).toHaveLength(1);
      for (const entry of entries) expect(entry.title!.length).toBeLessThanOrEqual(60);
    }
  });

  it("gives up a record that is there only for the floor before a pending item", () => {
    const made = seeded(30, 30, { long: 12 });
    for (let index = 0; index < 5; index += 1) {
      made.session(made.root, `Pending ${index}`, { nextSteps: [`Sweep shelf ${index} ${"plainly ".repeat(40)}`] });
    }
    indexSearch(made.store.databaseHandle);
    const context = contextOf(made, made.root);

    expect(context.relevant!.sessions.length).toBeGreaterThanOrEqual(1);
    expect(context.relevant!.knowledge.length).toBeGreaterThanOrEqual(1);
    if (context.pendingOutstandingItems.length < 5) {
      expect(context.relevant!.knowledge.length).toBeLessThanOrEqual(3);
    }
  });

  it("keeps a floor record behind the page records of its type, though its source Session is on the page", () => {
    const made = world();
    const { root } = made.addProject("source");
    const source = made.session(root, "Kiln glaze crawling");
    for (let index = 0; index < 18; index += 1) made.session(root, `Kiln glaze crawling ${index}`);
    const onPage = made.knowledge(root, "Kiln glaze rule", { body: "A note." });
    const floorOnly = made.knowledge(root, "Shelf rule", { body: "kiln", sessionId: source });
    indexSearch(made.store.databaseHandle);
    const context = contextOf(made, root);

    expect(context.relevant!.knowledge.map(({ id }) => id)).toEqual([onPage, floorOnly]);
  });

  it("names the best match not shown of each list, however much room is left, reading each once", () => {
    const made = seeded(40, 40);
    const { context, added } = namingReads(made);

    for (const [type, section] of [
      ["session", "relevant.sessions"],
      ["knowledge", "relevant.knowledge"],
    ] as const) {
      const recall = made.store.recall({ q: TASK, projectRoot: made.root, types: [type], limit: 30 });
      if (recall.outcome !== "recall") throw new Error(recall.outcome);
      const shown = shownIds(context, type);
      const best = recall.hits.map((hit) => hit.id).filter((id) => !shown.has(id));
      expect(best.length).toBeGreaterThan(1);
      expect(omissionOf(context, section)?.entries?.map(({ id }) => id)).toEqual(best.slice(0, 1));
    }
    expect(JSON.stringify(context).length).toBeLessThan(BUDGET - 500);
    expect(added).toEqual({ sessionTitles: 1, knowledgeTitles: 0, trust: 1 });
  });

  it("names the next left-out Knowledge when the best one is shown as a convention", () => {
    const made = seeded(0, 40);
    const before = contextOf(made, made.root);
    const [best] = omissionOf(before, "relevant.knowledge")!.entries!;
    made.store.setKnowledgeConvention({ projectRoot: made.root, knowledgeId: best!.id, confirmed: true });
    const context = contextOf(made, made.root);

    expect(context.conventions?.items.map(({ id }) => id)).toEqual([best!.id]);
    const entries = omissionOf(context, "relevant.knowledge")!.entries!;
    expect(entries).toHaveLength(1);
    expect(entries[0]!.id).not.toBe(best!.id);
  });

  it("reads no title and no trust state when no entry fits in what is left", () => {
    const made = seeded(30, 30, { weakSessions: false, long: 12 });
    for (let index = 0; index < 5; index += 1) {
      made.session(made.root, `Pending ${index}`, { nextSteps: [`Sweep shelf ${index} ${"p".repeat(237)}`] });
    }
    buildProjections(made.store);
    const { context, added } = namingReads(made);

    const shortestEntry = `,"entries":${JSON.stringify([{ id: context.relevant!.sessions[0]!.id, title: "" }])}`;
    expect(BUDGET - JSON.stringify(context).length).toBeLessThan(shortestEntry.length);
    expect(omissionOf(context, "relevant.sessions")?.count).toBeGreaterThan(0);
    expect(omissionOf(context, "relevant.sessions")).not.toHaveProperty("entries");
    expect(added).toEqual({ sessionTitles: 0, knowledgeTitles: 0, trust: 0 });
  });

  it("flags a named record that was reported wrong", () => {
    const made = world();
    const { root } = made.addProject("flags");
    const doubted = made.knowledge(root, "Kiln glaze crawling doubted rule", { appliesTo: ["src/vent.ts"] });
    made.session(root, "Unrelated firing", { contradictedKnowledgeIds: [doubted] });
    made.session(root, "Unrelated repair", {
      changedFiles: ["src/vent.ts"],
      completedAt: `${new Date().getUTCFullYear() + 4}-01-01T00:00:00.000Z`,
    });
    // Five rank above it (the report lowers its score), the rest below, and newer records fill the recent list.
    for (let index = 0; index < 5; index += 1) made.knowledge(root, `Kiln glaze crawling rule ${index}`);
    for (let index = 0; index < 4; index += 1) made.knowledge(root, `Kiln bench note ${index}`, { body: "glaze" });
    for (let index = 0; index < 20; index += 1) made.knowledge(root, `Unrelated shelf rule ${index}`);
    indexSearch(made.store.databaseHandle);
    const context = contextOf(made, root);

    expect(context.recentKnowledge.map(({ id }) => id)).not.toContain(doubted);
    const entry = omissionOf(context, "relevant.knowledge")?.entries?.find(({ id }) => id === doubted);
    expect(entry).toMatchObject({ possiblyStale: true, needsReview: true });
  });

  it("does not count a match the answer only points to in a supplement", () => {
    const made = world();
    const { root } = made.addProject("pointed");
    const parent = made.session(root, "Kiln shelf", { summary: "kiln" });
    for (let index = 0; index < 14; index += 1) made.session(root, `Unrelated ${index}`);
    for (let index = 0; index < 20; index += 1) {
      made.session(root, `Kiln glaze crawling ${index}`, index === 9 ? { parentSessionId: parent } : {});
    }
    indexSearch(made.store.databaseHandle);
    const context = contextOf(made, root);

    expect(context.relevant!.supplements?.map(({ id }) => id)).toEqual([parent]);
    expect(context.recentSessions.map(({ id }) => id)).not.toContain(parent);
    expect(shownIds(context, "session").size + omissionOf(context, "relevant.sessions")!.count).toBe(21);
  });

  it("shows five of a type that is there only for the floor, and never gives up its last", () => {
    const roomy = seeded(12, 30, { weakSessions: true });
    expect(contextOf(roomy, roomy.root).relevant!.sessions).toHaveLength(5);

    const tight = seeded(12, 30, { weakSessions: true, long: 12 });
    for (let index = 0; index < 5; index += 1) {
      tight.session(tight.root, `Pending ${index}`, {
        nextSteps: [`Sweep shelf ${index} ${"plainly ".repeat(60)}`],
      });
    }
    indexSearch(tight.store.databaseHandle);
    expect(contextOf(tight, tight.root).relevant!.sessions).toHaveLength(1);
  });

  it("does not count a record that holds too little of the query to match", () => {
    const made = world();
    const { root } = made.addProject("weak");
    for (let index = 0; index < 40; index += 1) {
      made.session(root, `common note ${index}`, { summary: `common ${index}` });
    }
    made.session(root, "alder birch cedar dogwood elm fir");
    indexSearch(made.store.databaseHandle);
    const context = contextOf(made, root, { task: "common alder birch cedar dogwood elm fir" });

    expect(context.relevant!.sessions).toHaveLength(1);
    expect(omissionOf(context, "relevant.sessions")).toBeUndefined();
  });

  it("says the count is approximate, and gives no hint, when query words were cut", () => {
    const made = world();
    const { root } = made.addProject("terms");
    made.knowledge(root, "zebra");
    for (let index = 0; index < 30; index += 1) {
      made.session(root, Array.from({ length: 20 }, (_, word) => `word${word}`).join(" "));
    }
    indexSearch(made.store.databaseHandle);
    const words = Array.from({ length: 34 }, (_, index) => `word${index}`).join(" ");
    const context = contextOf(made, root, { task: `${words} zebra` });

    expect(context.relevant!.termHitsTruncated).toBe(true);
    expect(omissionOf(context, "relevant.sessions")?.approximate).toBe(true);
    expect(context.relevant).not.toHaveProperty("knowledgeHint");
  });

  it("says the count is approximate, and gives no hint, when the index passed over a record", () => {
    const made = world();
    const { root } = made.addProject("skip");
    for (let index = 0; index < 30; index += 1) made.session(root, `Kiln glaze crawling ${index}`);
    const handoff = Array.from({ length: 4_100 }, (_, index) => `## h${index}\nword${index}`).join("\n");
    made.session(root, "Kiln overflow", { handoffContent: handoff });
    indexSearch(made.store.databaseHandle);
    const context = contextOf(made, root);

    expect(context.completeness).toMatchObject({ state: "pending", reason: "skipped" });
    expect(omissionOf(context, "relevant.sessions")?.approximate).toBe(true);
    expect(context.relevant).not.toHaveProperty("knowledgeHint");
  });
});

describe("a context of paths under a budget", () => {
  /** 14 Sessions and 9 Knowledge about one folder, in a project whose folder path has the given length. */
  function pathContext(rootLength: number, words: number) {
    const made = world();
    const { root } = made.addProject("kiln", `/${"k".repeat(rootLength - 1)}`);
    const pad = " and the plain shelf notes".repeat(words);
    for (let index = 0; index < 14; index += 1)
      made.session(root, `Studio day ${index}${pad}`, { changedFiles: [`kiln/glaze/${index}.ts`] });
    for (let index = 0; index < 9; index += 1)
      made.knowledge(root, `Shelf rule ${index}${pad}`, { appliesTo: ["kiln/glaze/**"] });
    buildProjections(made.store);
    return contextOf(made, root, { paths: ["kiln/glaze/3.ts", "kiln/glaze"] });
  }

  // With titles of these many added phrases, one of the longer folders leaves no room for the last record of a list.
  it.each([
    ["Session", 20, "sessions"],
    ["Knowledge", 50, "knowledge"],
  ] as const)("counts the %s a longer project folder pushes out", (_, words, pushed) => {
    const answers = [20, 48, 128, 300].map((length) => {
      const context = pathContext(length, words);
      const left = (section: string) => omissionOf(context, section)?.count ?? 0;
      expect(shownIds(context, "session").size + left("relevant.sessions")).toBe(14);
      expect(shownIds(context, "knowledge").size + left("relevant.knowledge")).toBe(9);
      return { listed: context.relevant![pushed].length, left: left(`relevant.${pushed}`) };
    });
    const [first, last] = [answers[0]!, answers.at(-1)!];
    expect(last).toEqual({ listed: first.listed - 1, left: first.left + 1 });
  });
});

describe("the omissions of a recall and a search", () => {
  it.each([
    ["15 Sessions and 12 Knowledge", 15, 12, {}],
    ["30 Sessions and 12 Knowledge", 30, 12, {}],
    ["12 Sessions under 30 stronger Knowledge", 12, 30, { weakSessions: true }],
  ])("count the rest and the types read reaches it: %s", (_, sessions, knowledge, options) => {
    const made = seeded(sessions, knowledge, options);
    const recall = made.store.recall({ q: TASK, projectRoot: made.root });
    if (recall.outcome !== "recall") throw new Error(recall.outcome);
    for (const [type, section, total] of [
      ["session", "sessions", sessions],
      ["knowledge", "knowledge", knowledge],
    ] as const) {
      const shown = recall.hits.filter((hit) => hit.type === type).map((hit) => hit.id);
      const omission = recall.omitted?.find((candidate) => candidate.section === section);
      expect(shown.length + (omission?.count ?? 0)).toBe(total);
      if (omission) expect(omission.readWith).toBe(readWith(type));

      const typed = made.store.recall({ q: TASK, projectRoot: made.root, types: [type], limit: 30 });
      if (typed.outcome !== "recall") throw new Error(typed.outcome);
      expect(typed.hits.every((hit) => hit.type === type)).toBe(true);
      expect(typed.hits).toHaveLength(total);
      expect(typed.omitted).toBeUndefined();
    }

    const search = made.store.searchForAgent(TASK, made.root);
    if (search.outcome !== "search") throw new Error(search.outcome);
    expect(search.hits.length + (search.omitted?.[0]?.count ?? 0)).toBe(sessions);
    expect(search.omitted?.map(({ section }) => section) ?? []).toEqual(sessions > 20 ? ["sessions"] : []);
  });

  it("counts as high only the left-out matches that hold half of the query or more", () => {
    const made = world();
    const { root } = made.addProject("high");
    for (let index = 0; index < 8; index += 1) made.session(root, `Kiln glaze crawling ${index}`);
    for (let index = 0; index < 5; index += 1) made.session(root, `Kiln bench ${index}`);
    indexSearch(made.store.databaseHandle);
    const recall = made.store.recall({ q: TASK, projectRoot: root, limit: 1 });

    expect(recall.outcome === "recall" && recall.omitted?.[0]).toMatchObject({ count: 12, high: 7 });
  });

  it("says the count is approximate when query words were cut", () => {
    const made = world();
    const { root } = made.addProject("terms");
    for (let index = 0; index < 9; index += 1) {
      made.session(root, Array.from({ length: 20 }, (_, word) => `word${word}`).join(" "));
    }
    indexSearch(made.store.databaseHandle);
    const q = Array.from({ length: 34 }, (_, index) => `word${index}`).join(" ");
    const recall = made.store.recall({ q, projectRoot: root, limit: 1 });

    expect(recall.outcome === "recall" && recall.omitted?.[0]).toMatchObject({ count: 8, approximate: true });
  });
});

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

interface Truth {
  words: boolean;
  covers: boolean;
  main: boolean;
}

/** A random history, with its own record of which records hold a task word or cover a path. */
function randomWorld(seed: number) {
  const next = random(seed * 7919);
  const chance = (share: number) => next() < share;
  const int = (max: number) => Math.floor(next() * max);
  const made = world();
  const main = made.addProject("weir");
  const other = made.addProject("other");
  const paused = made.addProject("paused");
  const truth = { session: new Map<string, Truth>(), knowledge: new Map<string, Truth>() };
  const heavy = chance(0.5);
  const phrase = () => {
    const words = WORDS.filter(() => chance(0.35));
    const plain = Array.from({ length: 5 + int(heavy ? 60 : 8) }, () => `plain${int(400)}`);
    return { words, text: [...words, ...plain].join(" ") };
  };
  const linked: string[] = [];
  const sessions = int(45);
  const order = [...Array(sessions).fill("s"), ...Array(int(30)).fill("k")].sort(() => next() - 0.5) as string[];
  order.forEach((kind, position) => {
    const project = chance(0.12) ? other : chance(0.1) ? paused : main;
    const title = phrase();
    const body = phrase();
    if (position < 3) {
      title.text = `${WORDS[position]} ${title.text}`;
      title.words.push(WORDS[position]!);
    }
    const covers = chance(0.15);
    const entry = { words: title.words.length + body.words.length > 0, covers, main: project === main };
    const secret = chance(0.05);
    if (kind === "s") {
      const id = made.session(project.root, title.text.slice(0, 180), {
        summary: `${body.text}${secret ? " <private>kestrel sluice lantern</private>" : ""}`,
        changedFiles: covers ? ["src/gate/open.ts"] : ["src/none/x.ts"],
        decisions: chance(0.4) ? [`Choice ${position} ${"because of plain reasons ".repeat(heavy ? 8 : 1)}`] : [],
        nextSteps: chance(0.3) ? [`Check ${position} ${"the plain gauge again ".repeat(heavy ? 10 : 1)}`] : [],
      });
      if (chance(0.08)) {
        made.store.setSessionVoid({ sessionId: id, voided: true, reason: "fictional" });
      } else {
        if (project !== paused) truth.session.set(id, entry);
        if (project === main && chance(0.1)) linked.push(id);
      }
    } else {
      const id = made.knowledge(project.root, title.text.slice(0, 180), {
        body: body.text,
        appliesTo: covers ? ["src/gate/**"] : [],
      });
      if (chance(0.08)) {
        made.store.updateKnowledge({ knowledgeId: id, projectRoot: project.root, status: "archived" }, "agent");
      } else {
        if (project !== paused) truth.knowledge.set(id, entry);
        if (project === main && chance(0.06)) {
          made.store.setKnowledgeConvention({ projectRoot: main.root, knowledgeId: id, confirmed: true });
        }
      }
    }
  });
  made.store.updateProject(paused.id, { status: "paused" });
  indexSearch(made.store.databaseHandle);
  return { made, main, truth, linked };
}

describe("the omissions of a context over random histories", () => {
  it(
    `agree with the records written, over ${WORLDS} histories from ${FIRST}`,
    () => {
      for (let seed = FIRST; seed < FIRST + WORLDS; seed += 1) {
        const { made, main, truth, linked } = randomWorld(seed);
        for (const [root, focus] of [
          [main.root, { task: WORDS.join(" ") }],
          [main.root, { task: WORDS.join(" "), paths: ["src/gate/open.ts"], linkedSessionIds: linked.slice(0, 20) }],
          [undefined, { task: WORDS.join(" ") }],
        ] as Array<[string | undefined, ContextFocus]>) {
          const label = `seed ${seed} ${root ? "project" : "all"} ${focus.paths ? "paths" : "task"}`;
          const context = contextOf(made, root, focus);
          const matching = (type: "session" | "knowledge") =>
            [...truth[type]]
              .filter(([, record]) => root === undefined || record.main)
              .filter(([, record]) => record.words || (focus.paths !== undefined && record.covers))
              .map(([id]) => id);
          for (const [type, section] of [
            ["session", "relevant.sessions"],
            ["knowledge", "relevant.knowledge"],
          ] as const) {
            const all = matching(type);
            const shown = shownIds(context, type);
            const left = all.filter((id) => !shown.has(id));
            const omission = omissionOf(context, section);
            const list = type === "session" ? context.relevant!.sessions : context.relevant!.knowledge;
            expect(omission?.count ?? 0, `${label} ${type} count`).toBe(left.length);
            expect(namedIds(omission).length + (omission?.moreIds ?? 0), `${label} ${type} named`).toBe(left.length);
            expect(
              namedIds(omission).filter((id) => !left.includes(id)),
              `${label} ${type} named is left out`,
            ).toEqual([]);
            expect(
              list.filter(({ id }) => !all.includes(id)),
              `${label} ${type} shown matches`,
            ).toEqual([]);
            expect(list.length > 0, `${label} ${type} not empty`).toBe(all.length > 0);
          }
          expect(context.relevant!.knowledgeHint !== undefined, `${label} hint`).toBe(
            matching("knowledge").length === 0,
          );
          if (!focus.linkedSessionIds) {
            const recall = made.store.recall({ q: focus.task!, ...(root ? { projectRoot: root } : {}), limit: 6 });
            const search = made.store.searchForAgent(focus.task!, root);
            if (recall.outcome !== "recall" || search.outcome !== "search") throw new Error("Expected reads.");
            for (const [type, section] of [
              ["session", "sessions"],
              ["knowledge", "knowledge"],
            ] as const) {
              const shown = recall.hits.filter((hit) => hit.type === type).length;
              const count = recall.omitted?.find((entry) => entry.section === section)?.count ?? 0;
              expect(shown + count, `${label} recall ${type}`).toBe(matching(type).length);
            }
            expect(search.hits.length + (search.omitted?.[0]?.count ?? 0), `${label} search`).toBe(
              matching("session").length,
            );
          }
          const block = context.conventions ? `,"conventions":${JSON.stringify(context.conventions)}`.length : 0;
          if (JSON.stringify(context).length > BUDGET + block) {
            expect(
              context.omitted?.some((entry) => entry.section === "budget"),
              `${label} over`,
            ).toBe(true);
          }
        }
        for (const done of worlds.splice(0)) done.close();
      }
    },
    Math.max(60_000, WORLDS * 3_000),
  );
});
