import { describe, expect, it } from "vitest";
import {
  AGENT_ANSWER_CHARACTERS,
  KEYSET_CURSOR_SHAPES,
  LIGHTEST_OUTSTANDING_ITEM,
  LIGHTEST_OUTSTANDING_SESSIONS,
  addedLength,
  OUTSTANDING_ITEMS_PAGE_LIMIT,
  PROJECT_NAME_MAX_LENGTH,
  answerId,
  answerLabel,
  answerRecordId,
  countedSources,
  cursorLength,
  itemWeight,
  listFrameLength,
  maxMinShares,
  serializedLength,
  shownProject,
  widestCompleteness,
  withShownProjectName,
} from "../../packages/core/src/index.js";

const shape = KEYSET_CURSOR_SHAPES.outstandingIds;

/** The answer the MCP serializes, at the longest cursor of the list. */
function answer(items: unknown[], frame: { project?: { id: string; name: string }; total?: number }) {
  return {
    outcome: "outstanding_items",
    ...(frame.project ? { project: frame.project } : {}),
    items,
    completeness: { state: "partial", reason: "response_budget", nextCursor: "x".repeat(cursorLength(shape)) },
    ...(frame.total === undefined ? {} : { total: frame.total }),
  };
}

describe("an Agent answer's size (F + w1 + ... + wk)", () => {
  it.each([
    ["no frame", {}],
    ["a project", { project: { id: "p", name: "Billing" } }],
    ["a total", { total: 121 }],
    ["a project and a total", { project: { id: "p", name: "Billing" }, total: 0 }],
  ])("adds up to the serialized answer exactly with %s", (_name, frame) => {
    for (const items of [[{ id: "a" }], [{ id: "a" }, { id: "bb", text: "x" }], [1, 2, 3]]) {
      const sum = items.reduce<number>(
        (total, item) => total + itemWeight(item),
        listFrameLength("outstanding_items", shape, frame),
      );
      expect(sum).toBe(serializedLength(answer(items, frame)));
    }
  });

  it("bounds limit by the lightest item: L items fit one answer, L + 1 do not", () => {
    // The smallest frame of the list: the status said once and the dictionary of the one Session a page names at least.
    const frame =
      listFrameLength("outstanding_items", shape) +
      addedLength({ status: "pending" }) +
      addedLength({ sessions: LIGHTEST_OUTSTANDING_SESSIONS });
    const lightest = itemWeight(LIGHTEST_OUTSTANDING_ITEM);
    expect(frame + OUTSTANDING_ITEMS_PAGE_LIMIT * lightest).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    expect(frame + (OUTSTANDING_ITEMS_PAGE_LIMIT + 1) * lightest).toBeGreaterThan(AGENT_ANSWER_CHARACTERS);
  });
});

describe("a project's name in an answer", () => {
  // A control character is the widest a name can hold: its JSON escape takes six characters.
  const longest = "\u0001".repeat(PROJECT_NAME_MAX_LENGTH);

  it("is whole for every name a write takes, in a row and in the project itself", () => {
    for (const name of ["Orchard", longest]) {
      expect(withShownProjectName({ id: "s", projectName: name })).toEqual({ id: "s", projectName: name });
      expect(shownProject({ id: "p", name })).toEqual({ id: "p", name });
    }
  });

  it("is cut to that width and marked when an import brought a longer one", () => {
    const imported = `${longest}${longest}`;
    const row = withShownProjectName({ id: "s", projectName: imported });
    expect(row).toMatchObject({ id: "s", projectNameTruncated: true });
    const project = shownProject({ id: "p", name: imported });
    expect(project).toMatchObject({ id: "p", nameTruncated: true });
    for (const shown of [row.projectName, project.name]) {
      expect(serializedLength(shown)).toBeLessThanOrEqual(serializedLength(longest));
      expect(shown!.length).toBeGreaterThan(PROJECT_NAME_MAX_LENGTH - 6);
    }
  });

  it("is not added to a row that names no project", () => {
    const row: { id: string; projectName?: string } = { id: "s" };
    expect(withShownProjectName(row)).toEqual({ id: "s" });
  });
});

describe("widestCompleteness", () => {
  it("bounds every completeness a page can carry, one widest entry per window it may hit", () => {
    expect(widestCompleteness(shape)).not.toHaveProperty("unresumable");
    const one = widestCompleteness(shape, ["a.window"]);
    expect(one).toMatchObject({ unresumable: { window: "a.window" } });
    expect(one).not.toHaveProperty("alsoUnresumable");
    const two = widestCompleteness(shape, ["a.window", "b.window"]);
    expect(two).toMatchObject({ unresumable: { window: "a.window" }, alsoUnresumable: [{ window: "b.window" }] });
    // Any real count is no wider than the widest integer the bound writes.
    const real = { window: "a.window", examined: 9_007_199_254_740_991, limit: 1 };
    expect(serializedLength({ ...one, unresumable: real })).toBeLessThanOrEqual(serializedLength(one));
  });

  it("takes the pending form when the read is pending, at the same widest cursor and windows", () => {
    const partial = widestCompleteness(shape, ["a.window"]);
    const pending = widestCompleteness(shape, ["a.window"], { projection: "session_paths", reason: "newer_version" });
    expect(pending).toMatchObject({ state: "pending", projection: "session_paths", reason: "newer_version" });
    expect(serializedLength(pending)).toBeGreaterThan(serializedLength(partial));
    const real = { ...pending, unresumable: { window: "a.window", examined: 1, limit: 1 } };
    expect(serializedLength(real)).toBeLessThanOrEqual(serializedLength(pending));
  });
});

describe("countedSources", () => {
  it("answers a request's Session count in place of its IDs and keeps every other field", () => {
    const request = { id: "r1", status: "pending", sourceSessionIds: ["s1", "s2", "s3"] };
    expect(countedSources(request)).toEqual({ id: "r1", status: "pending", sourceSessionCount: 3 });
    expect(countedSources({ id: "r2", sourceSessionIds: [] })).toEqual({ id: "r2", sourceSessionCount: 0 });
  });

  it("gives no count of a list nobody can read", () => {
    const request = { id: "r1", sourceSessionIds: [], unreadable: ["sourceSessionIds"] };
    expect(countedSources(request)).toEqual({ id: "r1", unreadable: ["sourceSessionIds"] });
    expect(countedSources({ ...request, unreadable: ["title"] })).toMatchObject({ sourceSessionCount: 0 });
  });
});

describe("maxMinShares", () => {
  it("gives the long demands what the short ones leave", () => {
    expect(maxMinShares([], 100)).toEqual([]);
    expect(maxMinShares([90, 10, 20], 100)).toEqual([70, 10, 20]);
    expect(maxMinShares([90, 10, 80], 100)).toEqual([45, 10, 45]);
    expect(maxMinShares([5, 5], 100)).toEqual([5, 5]);
  });

  it("stays within the room, under each demand, and at or over min(demand, floor(room / n))", () => {
    for (let a = 0; a <= 12; a += 1)
      for (let b = 0; b <= 12; b += 1)
        for (let c = 0; c <= 12; c += 1)
          for (let room = 0; room <= 24; room += 1) {
            const demands = [a, b, c];
            const shares = maxMinShares(demands, room);
            const sum = shares.reduce((total, share) => total + share, 0);
            const fair = shares.every((share, index) => {
              const demand = demands[index]!;
              return share <= demand && share >= Math.min(demand, Math.floor(room / 3));
            });
            if (sum > room || !fair)
              throw new Error(`${JSON.stringify(demands)} in ${room}: ${JSON.stringify(shares)}`);
          }
  });
});

describe("answerId and answerLabel", () => {
  it("gives an id whole or says that it is too wide, measured as JSON", () => {
    expect(answerId("id", "x".repeat(64))).toEqual({ id: "x".repeat(64) });
    expect(answerId("id", "x".repeat(65))).toEqual({ idOmitted: "too_wide" });
    expect(answerId("projectId", '"'.repeat(33))).toEqual({ projectIdOmitted: "too_wide" });
  });

  it("gives any id an operation takes, however wide", () => {
    expect(answerRecordId("id", '"'.repeat(200))).toEqual({ id: '"'.repeat(200) });
    expect(answerRecordId("id", "x".repeat(201))).toEqual({ idOmitted: "too_wide" });
  });

  it("cuts a label to its width and marks it", () => {
    expect(answerLabel("title", undefined)).toEqual({});
    expect(answerLabel("title", "t".repeat(200))).toEqual({ title: "t".repeat(200) });
    expect(answerLabel("title", "t".repeat(201))).toEqual({ title: `${"t".repeat(199)}…`, titleTruncated: true });
    expect(answerLabel("title", "title", 5)).toEqual({ title: "ti…", titleTruncated: true });
  });
});
