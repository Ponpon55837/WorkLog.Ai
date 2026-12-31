// Who made a decision once a list holds its words fewer times (#659):
// origin = what this write says ?? max(the row's own, the rows of the same words that leave the list now).
import { afterAll, describe, expect, it, vi } from "vitest";
import type { ImportTake, ProjectDataExport, WorkSummaryDecisionInput } from "../../packages/core/src/index.js";
import { withoutLeft } from "../helpers/decision-follow-up-world.js";
import { importChoosing } from "../helpers/import-choices.js";
import { listing } from "./rt-p4-core/ids.js";
import { allVectors, cleanup, fileOf, finalize, first, twin, type Pc } from "./rt-p4-core/world.js";

vi.mock("node:crypto", async (original) => (await import("./rt-p4-core/ids.js")).ordered(await original()));

afterAll(cleanup);

type Sent = string | WorkSummaryDecisionInput;
const TEXT = "Show the true total on every list.";
const STEP = "Give the web list its total.";
const USER = "user_requested";
const AGENT = "agent_autonomous";
const NOBODY = "unspecified";
const by = (origin: typeof USER | typeof AGENT): Sent => ({ text: TEXT, origin });
const LEAVING: Sent = { text: TEXT, origin: USER, places: [{ place: "the web list", nextStep: 0 }], rule: true };
let sent = 0;

const sessionOf = (pc: Pc) => String(pc.db.prepare("SELECT id FROM sessions WHERE title GLOB 'Title*'").get()!.id);
function save(pc: Pc, decisions: Sent[], source: "agent" | "web" = "agent") {
  const input = { sessionId: sessionOf(pc), idempotencyKey: `maker-${(sent += 1)}`, mode: "patch" as const };
  const workSummary = { decisions: decisions as WorkSummaryDecisionInput[], nextSteps: [STEP] };
  const result = listing(pc.name, () => pc.store.updateSessionWorkSummary({ ...input, workSummary }, source));
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
  return result;
}
const rows = (pc: Pc) =>
  pc.db
    .prepare(
      `SELECT origin, review_status AS status FROM session_decisions
       WHERE text = ? AND retired_at IS NULL ORDER BY position`,
    )
    .all(TEXT) as Array<{ origin: string; status: string }>;
const makers = (pc: Pc) => rows(pc).map(({ origin }) => origin);
/** What is left of each decision: the parts nobody spoke for, the items, and whether it is a rule. */
const leftOf = (pc: Pc) =>
  pc.db
    .prepare("SELECT left_json FROM session_decisions WHERE text = ? AND retired_at IS NULL ORDER BY position")
    .all(TEXT)
    .map((row) => {
      const { items, rule = false } = JSON.parse(String(row.left_json)) as { items: Array<string | null>; rule?: true };
      const unsaid = items.filter((item) => item === null).length;
      return [unsaid, items.length - unsaid, rule];
    });
/** The decision as the list of the maker's decisions tells it: with whether it waits for a review. */
function listedUnder(pc: Pc, origin: typeof USER | typeof AGENT): string[] {
  const page = pc.store.listSessionDecisions({ origin, status: "all" });
  if (page.outcome !== "session_decisions") throw new Error(page.outcome);
  return page.items.filter(({ text }) => text === TEXT).map(({ reviewStatus }) => reviewStatus);
}
function take(to: Pc, bundle: ProjectDataExport, side: ImportTake = "undecided"): string[] {
  const { planDigest } = to.store.previewProjectDataImport({ bundle, strategy: "newer-wins" });
  const input = { bundle, strategy: "newer-wins" as const, expectedPlanDigest: planDigest };
  const { asked, conflictDetails } = importChoosing(to.store, input, side);
  to.store.updateProject(to.projectId, { status: "tracked" });
  return [...asked, ...conflictDetails].map(({ table }) => table);
}
const written = (pc: Pc) => [
  allVectors(pc),
  ...["session_decisions", "sessions"].map((table) => pc.db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()),
];
function pair(): [Pc, Pc] {
  const a = first("A");
  return [a, twin(a, "B")];
}
/** The file of a release that kept only the maker of the row that stayed: 1.7.36 and before. */
function ofOldRelease(bundle: ProjectDataExport, origin: string): ProjectDataExport {
  const old = withoutLeft(bundle);
  const decisions = old.tables.session_decisions.map((row) => (row.text === TEXT ? { ...row, origin } : row));
  return { ...old, tables: { ...old.tables, session_decisions: decisions } };
}

describe("a list that holds a decision fewer times than before", () => {
  it.each<[string, Sent[], string]>([
    ["the plain one stands first", [TEXT, by(USER)], USER],
    ["the plain one stands last", [by(USER), TEXT], USER],
    ["an Agent and the user", [by(AGENT), by(USER)], USER],
    ["the user and an Agent", [by(USER), by(AGENT)], USER],
    ["nobody and an Agent", [TEXT, by(AGENT)], AGENT],
    ["three of them", [TEXT, by(AGENT), by(USER)], USER],
    ["nobody at all", [TEXT, TEXT], NOBODY],
  ])("keeps the maker that says the most: %s", (_what, before, origin) => {
    for (const source of ["agent", "web"] as const) {
      const pc = first("A");
      save(pc, before);
      const result = save(pc, [TEXT], source);
      expect(makers(pc)).toEqual([origin]);
      expect(listedUnder(pc, USER)).toEqual(origin === USER ? ["confirmed"] : []);
      expect(listedUnder(pc, AGENT)).toEqual(origin === AGENT ? ["pending"] : []);
      expect(result.originUnsaid ?? []).toEqual(origin === NOBODY ? [0] : []);
    }
  });

  it("does so where a start record is completed", () => {
    const pc = first("A");
    const record = (decisions: Sent[], status: "in_progress" | "passed") =>
      finalize(pc, {
        idempotencyKey: "started",
        title: "Title started",
        diagrams: [],
        verification: { status },
        workSummary: { outcomes: ["Done."], scope: [], decisions, verification: [], nextSteps: [] },
      });
    record([TEXT, by(USER)], "in_progress");
    record([TEXT], "passed");
    expect(makers(pc)).toEqual([USER]);
  });

  it("takes the maker this write says, whoever left", () => {
    const pc = first("A");
    save(pc, [by(USER), by(USER)]);
    save(pc, [by(AGENT)]);
    expect(makers(pc)).toEqual([AGENT]);
    expect(listedUnder(pc, AGENT)).toEqual(["pending"]);
  });

  it("keeps the maker of each where none leaves", () => {
    const pc = first("A");
    save(pc, [TEXT, by(USER)]);
    save(pc, [TEXT, TEXT]);
    expect(makers(pc)).toEqual([NOBODY, USER]);
  });

  it("takes nothing from other words that leave", () => {
    const pc = first("A");
    save(pc, [TEXT, { text: "Another decision.", origin: USER }]);
    save(pc, [TEXT]);
    expect(makers(pc)).toEqual([NOBODY]);
  });

  // What a person wrote keeps its row where it leaves the list (#747).
  it.each<[string, Sent, string]>([
    ["joined", TEXT, USER],
    ["corrected", by(AGENT), AGENT],
  ])("is the same maker where the decision left and came back: %s", (_what, once, origin) => {
    const pc = first("A");
    save(pc, [TEXT, by(USER)], "web");
    save(pc, [once]);
    save(pc, ["Another decision."]);
    save(pc, [TEXT]);
    expect(makers(pc)).toEqual([origin]);
  });

  it.each<[string, Sent[], Sent, string]>([
    ["the plain one stood first", [TEXT, LEAVING], TEXT, USER],
    ["the plain one stood last", [LEAVING, TEXT], TEXT, USER],
    ["the write says who", [TEXT, LEAVING], by(AGENT), AGENT],
  ])("is told of both rows where they left at once and one came back: %s", (_what, before, once, origin) => {
    const [a, b] = pair();
    save(a, before, "web");
    save(a, ["Another decision."]);
    // The other computer, which only took the file, tells the same.
    expect(take(b, fileOf(a))).toEqual([]);
    for (const pc of [a, b]) {
      save(pc, [once]);
      expect(makers(pc)).toEqual([origin]);
      // One part nobody spoke for, the step of the other row, and a rule.
      expect(leftOf(pc)).toEqual([[1, 1, true]]);
      // Away and back once more it says the same, and after a correction what that said.
      for (const said of [origin, AGENT]) {
        if (said !== origin) save(pc, [by(AGENT)]);
        save(pc, ["Another decision."]);
        save(pc, [TEXT]);
        expect([makers(pc), leftOf(pc)]).toEqual([[said], [[1, 1, true]]]);
      }
    }
  });

  it("keeps no more rows of a decision than its list ever held at once, however often it leaves and comes back", () => {
    const pc = first("A");
    save(pc, [TEXT, by(USER)], "web");
    const held = pc.db.prepare("SELECT COUNT(*) AS rows FROM session_decisions WHERE text GLOB ?");
    const counts: number[] = [];
    for (let round = 0; round < 20; round += 1) {
      save(pc, ["Another decision."], round % 3 === 0 ? "web" : "agent");
      // In other marks it is the same decision (`normalizeDecisionText`).
      save(pc, round % 2 === 0 ? [TEXT] : [by(AGENT), TEXT.slice(0, -1)], round % 5 === 0 ? "web" : "agent");
      counts.push(Number(held.get(`${TEXT.slice(0, -1)}*`)!.rows));
    }
    expect(Math.max(...counts)).toBe(2);
  });
});

describe("the maker of a decision, in a file", () => {
  it.each([
    ["of this release", (bundle: ProjectDataExport) => bundle],
    ["of a release before", withoutLeft],
  ])("is the one of the newer copy where that one was corrected: %s", (_what, form) => {
    const [a, b] = pair();
    save(a, [by(USER)]);
    const before = fileOf(a);
    take(b, before);
    save(b, [by(AGENT)]);
    expect(take(a, form(fileOf(b)))).toEqual([]);
    expect(makers(a)).toEqual([AGENT]);
    // Nothing was made here, so the version stays the one of the file.
    expect(allVectors(a).sessions).toEqual(allVectors(b).sessions);
    // The file from before the correction brings nothing back.
    for (const pc of [a, b]) expect(take(pc, form(before))).toEqual([]);
    expect([makers(a), makers(b)]).toEqual([[AGENT], [AGENT]]);
  });

  it("is a corrected one also where the words stood twice here", () => {
    const [a, b] = pair();
    save(a, [by(USER), by(USER)]);
    take(b, fileOf(a));
    save(b, [by(AGENT)]);
    expect(take(a, withoutLeft(fileOf(b)))).toEqual([]);
    expect(makers(a)).toEqual([AGENT]);
  });

  it("is not lost to a file of a release that took the maker of the row that stayed", () => {
    const [a, b] = pair();
    save(a, [TEXT, by(USER)]);
    take(b, fileOf(a));
    save(b, [TEXT]);
    const file = ofOldRelease(fileOf(b), NOBODY);
    expect(take(a, file)).toEqual([]);
    expect(makers(a)).toEqual([USER]);
    const once = written(a);
    expect(take(a, file)).toEqual([]);
    expect(written(a)).toEqual(once);
    // It is a change made here, so the other computer takes it and is asked nothing.
    expect(take(b, fileOf(a))).toEqual([]);
    expect(makers(b)).toEqual([USER]);
  });

  it("is one answer after two computers took each other's files three times", () => {
    const [a, b] = pair();
    save(a, [TEXT, by(USER)]);
    for (const [from, to, decisions] of [
      [a, b, [TEXT]],
      [b, a, [TEXT, by(AGENT)]],
      [a, b, [TEXT]],
      [b, a, [by(AGENT), TEXT]],
      [a, b, [by(AGENT)]],
      [b, a, [TEXT]],
    ] as Array<[Pc, Pc, Sent[]]>) {
      expect(take(to, fileOf(from))).toEqual([]);
      expect(rows(to)).toEqual(rows(from));
      save(to, decisions);
    }
    expect(makers(a)).toEqual([AGENT]);
    expect(take(b, fileOf(a))).toEqual([]);
    expect(take(a, fileOf(b))).toEqual([]);
    expect([rows(b), written(b)[1]]).toEqual([rows(a), written(a)[1]]);
  });
});
