// Who made a decision is its Session's to say, of the ones it lists and of the ones that left its list alike: once a
// side of the Session is taken, no decision of it asks for its maker by itself.
import { afterAll, describe, expect, it, vi } from "vitest";
import { standingOf } from "../../packages/core/src/index.js";
import {
  NO_DIFFERENCE_CHOICES,
  sentChoices,
  takenCounts,
  waitingRows,
  withPick,
  type DifferenceChoices,
} from "../../apps/web/src/utils/import-differences.js";
import { previewWithDifferences } from "../helpers/import-choices.js";
import { importAnswered } from "./rt-p4-core/chosen.js";
import { both, inBothOrders, listing } from "./rt-p4-core/ids.js";
import { cleanup, fileOf, first, twin, type Pc } from "./rt-p4-core/world.js";

vi.mock("node:crypto", async (original) => (await import("./rt-p4-core/ids.js")).ordered(await original()));

afterAll(cleanup);
type Side = "file" | "local";
const AGENT = "agent_autonomous";
const USER = "user_requested";
let sent = 0;
const sessionOf = (pc: Pc) => String(pc.db.prepare("SELECT id FROM sessions WHERE title GLOB 'Title*'").get()!.id);
function list(pc: Pc, ...decisions: Array<{ text: string; origin: string }>): void {
  const input = { sessionId: sessionOf(pc), idempotencyKey: `makers-${(sent += 1)}`, mode: "patch" };
  const result = listing(pc.name, () =>
    pc.store.updateSessionWorkSummary({ ...input, workSummary: { decisions } } as never, "web"),
  );
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
}
const retitle = (pc: Pc) => void pc.store.updateSessionTitle({ sessionId: sessionOf(pc), title: `Title ${pc.name}` });
const rowsOf = (pc: Pc, text: string) =>
  pc.db
    .prepare(
      `SELECT id, origin, review_status, retired_at IS NULL AS listed FROM session_decisions
       WHERE session_id = ? AND text = ? ORDER BY id`,
    )
    .all(sessionOf(pc), text) as Array<{ id: string; origin: string; review_status: string; listed: number }>;
const said = (pc: Pc, text: string) =>
  rowsOf(pc, text).map((row) => `${row.origin} ${row.review_status} ${row.listed ? "listed" : "left"}`);
const isListed = (line: string) => line.endsWith("listed");
const review = (pc: Pc, text: string, reviewStatus: "confirmed" | "rejected") => {
  const { id } = rowsOf(pc, text).find((row) => row.listed)!;
  pc.store.reviewSessionDecision({ decisionId: id, projectRoot: pc.root, reviewStatus } as never);
};
const whole = (pc: Pc) => JSON.stringify({ ...fileOf(pc).tables, projects: [] });
const take = (to: Pc, file: ReturnType<typeof fileOf>, side: Side) =>
  importAnswered(to, file, "newer-wins", () => side).rows.map(({ table }) => table);
/** What the first import of a file asks, and whether the same file again asks or writes anything. */
function twice(to: Pc, from: Pc, side: Side) {
  const file = fileOf(from);
  const asked = take(to, file, side);
  const held = whole(to);
  return { asked, again: take(to, file, side), same: whole(to) === held };
}
const settled = (asked: string[]) => ({ asked, again: [], same: true });

const DRY = "Keep it dry.";
/** Two reject a decision all three share; B then writes that the user made it and takes it off the list. */
function rejectedByBoth(): [Pc, Pc, Pc] {
  const a = first("A");
  const [b, c] = [twin(a, "B"), twin(a, "C")];
  for (const pc of [a, b]) review(pc, DRY, "rejected");
  list(b, { text: DRY, origin: USER });
  list(b);
  return [a, b, c];
}

describe("the maker of a decision that left the list of its Session", () => {
  it("is not asked for where the Session here is the newer one", () => {
    const [a, b] = rejectedByBoth();
    expect(twice(b, a, "file")).toEqual(settled([]));
    expect(said(b, DRY)).toEqual([`${USER} rejected left`]);
    expect(twice(a, b, "local")).toEqual(settled([]));
    expect(said(a, DRY)).toEqual([`${USER} rejected left`]);
  });

  it.each([
    ["file", USER, "left"],
    ["local", AGENT, "listed"],
  ] as const)("comes with the side taken of a Session both changed: %s", (side, origin, stands) => {
    const [a, b] = rejectedByBoth();
    retitle(a);
    expect(twice(a, b, side)).toEqual(settled(["sessions"]));
    expect(said(a, DRY)).toEqual([`${origin} rejected ${stands}`]);
  });

  it.each([
    ["file", AGENT, "listed"],
    ["local", USER, "left"],
  ] as const)("goes by the side taken where the other one still lists it: %s", (side, origin, stands) => {
    const [a, b] = rejectedByBoth();
    retitle(a);
    expect(twice(b, a, side)).toEqual(settled(["sessions"]));
    expect(said(b, DRY)).toEqual([`${origin} rejected ${stands}`]);
  });

  // Held before the makers of rows off the list were read too; it keeps them from passing over the listed ones.
  it("gives way to the maker of the listed row whose place it takes, whichever ID is lower", () => {
    const STEEL = "Use steel.";
    const seen = inBothOrders(() => {
      const a = first("A");
      const b = twin(a, "B");
      for (const pc of [a, b]) list(pc, { text: STEEL, origin: AGENT });
      review(a, STEEL, "confirmed");
      review(b, STEEL, "rejected");
      // B keeps its own row on the list and holds the other one off it, as an Agent's.
      take(b, fileOf(a), "local");
      list(b, { text: STEEL, origin: USER });
      review(a, STEEL, "rejected");
      return { held: said(b, STEEL).sort(), end: twice(a, b, "file"), listed: said(a, STEEL).filter(isListed) };
    });
    const held = [`${AGENT} confirmed left`, `${USER} rejected listed`];
    expect(seen).toEqual(both({ held, end: settled([]), listed: [`${USER} rejected listed`] }));
  });

  it("waits with the question about its Session, and comes once that is answered", () => {
    const [a, b] = rejectedByBoth();
    retitle(a);
    const file = fileOf(b);
    const asked = importAnswered(a, file, "newer-wins", () => "undecided").rows.map(({ table }) => table);
    expect([asked, said(a, DRY)]).toEqual([["sessions"], [`${AGENT} rejected listed`]]);
    expect(twice(a, b, "file")).toEqual(settled(["sessions"]));
    expect(said(a, DRY)).toEqual([`${USER} rejected left`]);
  });

  it("is asked for where nobody can read the version of the decision here", () => {
    const [a, b] = rejectedByBoth();
    list(a);
    a.db.exec("UPDATE session_decisions SET vv = '{broken'");
    const { rows } = importAnswered(a, fileOf(b), "newer-wins", () => "undecided");
    expect([rows.map(({ table }) => table), said(a, DRY)]).toEqual([["session_decisions"], [`${AGENT} rejected left`]]);
  });

  it.each(["here", "there"] as const)(
    "is asked for where both let it go and no side is taken: the user's %s",
    (where) => {
      const [a, b] = rejectedByBoth();
      list(a);
      const [to, from] = where === "here" ? [b, a] : [a, b];
      expect(twice(to, from, where === "here" ? "local" : "file")).toEqual(settled(["session_decisions"]));
      expect(twice(from, to, "file")).toEqual(settled([]));
      for (const pc of [a, b]) expect(said(pc, DRY)).toEqual([`${USER} rejected left`]);
    },
  );

  it.each(["here", "there"] as const)(
    "comes with the newer copy of the decision, unasked, where the Sessions are alike and have no order: written %s",
    (where) => {
      const a = first("A");
      review(a, DRY, "rejected");
      const b = twin(a, "B");
      list(b, { text: DRY, origin: USER });
      for (const pc of [a, b]) list(pc);
      const versions = (table: string, text = "") =>
        [a, b].map((pc) =>
          String(pc.db.prepare(`SELECT vv FROM ${table} WHERE id = ?`).get(text || sessionOf(pc))!.vv),
        ) as [string, string];
      expect(standingOf(...versions("sessions"))).toBe("diverged");
      expect(standingOf(...versions("session_decisions", rowsOf(a, DRY)[0]!.id))).toBe("older");
      const [to, from] = where === "here" ? [b, a] : [a, b];
      for (const side of ["file", "local"] as const) expect(twice(to, from, side)).toEqual(settled([]));
      expect(twice(from, to, "file")).toEqual(settled([]));
      for (const pc of [a, b]) expect(said(pc, DRY)).toEqual([`${USER} rejected left`]);
    },
  );

  it.each(["ABC", "ACB", "BAC", "BCA", "CAB", "CBA"])(
    "ends as the user's on three computers, importing as %s",
    (order) => {
      const [a, b, c] = rejectedByBoth();
      list(a);
      const by: Record<string, Pc> = { A: a, B: b, C: c };
      const pcs = [...order].map((name) => by[name]!);
      const makerIn = (rows: Array<{ id?: unknown; origin?: unknown }>, id: string) =>
        rows.find((row) => row.id === id)?.origin;
      for (let round = 0; round < 3; round += 1)
        for (const to of pcs)
          for (const from of pcs.filter((pc) => pc !== to)) {
            const file = fileOf(from);
            importAnswered(to, file, "newer-wins", ({ id }) =>
              makerIn(file.tables.session_decisions, id) === USER ? "file" : "local",
            );
            if (round === 2) expect(take(to, file, "file")).toEqual([]);
          }
      for (const pc of pcs) expect(said(pc, DRY)).toEqual([`${USER} rejected left`]);
    },
  );
});

/** What an import that took nothing leaves uncounted, so the other computer is asked where both then changed it. */
describe("a file that was looked at and not taken", () => {
  const titled = (pc: Pc, title: string) => void pc.store.updateSessionTitle({ sessionId: sessionOf(pc), title });
  const asUser = [`${USER} rejected left`];
  const open = (to: Pc, from: Pc) =>
    importAnswered(to, fileOf(from), "newer-wins", () => "undecided").rows.map(({ table }) => table);

  describe.each(["merge", "newer-wins"] as const)("with %s", (strategy) => {
    it.each(["A", "B"] as const)("writes nothing the second time, and then asks the other one: %s looks", (looks) => {
      const [a, b] = rejectedByBoth();
      titled(a, "Title 1");
      const [to, from] = looks === "A" ? [a, b] : [b, a];
      const file = fileOf(from);
      importAnswered(to, file, strategy, () => "undecided");
      const held = whole(to);
      importAnswered(to, file, strategy, () => "undecided");
      expect(whole(to)).toBe(held);
      titled(a, "Title 0");
      list(a);
      const side = looks === "A" ? "local" : "file";
      expect(take(from, fileOf(to), side)).toEqual(["session_decisions"]);
      expect(said(from, DRY)).toEqual(asUser);
    });
  });

  it("is not counted where who made a decision was the question left open", () => {
    const [a, b] = rejectedByBoth();
    list(a);
    expect(open(a, b)).toEqual(["session_decisions"]);
    expect([take(b, fileOf(a), "local"), said(b, DRY)]).toEqual([["session_decisions"], asUser]);
  });

  it("is not counted where the review was answered and the Session left open", () => {
    const [a, b] = rejectedByBoth();
    titled(a, "Title 1");
    review(a, DRY, "confirmed");
    const { rows } = importAnswered(a, fileOf(b), "newer-wins", ({ table }) =>
      table === "sessions" ? "undecided" : "local",
    );
    expect(rows.map(({ table }) => table)).toEqual(["sessions", "session_decisions"]);
    titled(a, "Title 0");
    list(a);
    expect([take(b, fileOf(a), "local"), said(b, DRY)]).toEqual([["session_decisions"], asUser]);
  });

  it("is not counted where the decision here is the older one and the Session was left open", () => {
    const a = first("A");
    review(a, DRY, "rejected");
    const b = twin(a, "B");
    list(b, { text: DRY, origin: USER });
    list(b);
    titled(a, "Title 1");
    expect(open(a, b)).toEqual(["sessions"]);
    review(a, DRY, "confirmed");
    titled(a, "Title 0");
    list(a);
    expect([take(b, fileOf(a), "local"), said(b, DRY)]).toEqual([["session_decisions"], asUser]);
  });

  describe("that names another maker of two decisions", () => {
    const OIL = "Oil the valve.";
    const versions = (pc: Pc) =>
      pc.db.prepare("SELECT id, vv FROM sessions UNION ALL SELECT id, vv FROM session_decisions ORDER BY id").all();
    /** Both reject two decisions all share, and take them off; B wrote that the user made them. */
    function twoRejected(): [Pc, Pc] {
      const a = first("A");
      list(a, { text: DRY, origin: AGENT }, { text: OIL, origin: AGENT });
      const b = twin(a, "B");
      for (const pc of [a, b]) for (const text of [DRY, OIL]) review(pc, text, "rejected");
      list(b, { text: DRY, origin: USER }, { text: OIL, origin: USER });
      return [a, b];
    }
    const makersOf = (pc: Pc) => [DRY, OIL].map((text) => rowsOf(pc, text)[0]!.origin);

    it.each(["file", "local"] as const)("takes no answer for one of them alone, answered %s", (side) => {
      const [a, b] = twoRejected();
      for (const pc of [a, b]) list(pc);
      const held = versions(a);
      const file = fileOf(b);
      const answer = (each: (place: number) => Side | "undecided") => {
        const { rows, result } = importAnswered(a, file, "newer-wins", (_, place) => each(place));
        return [rows.length, "taken" in result && result.taken];
      };
      expect(answer((place) => (place === 0 ? side : "undecided"))).toEqual([2, { file: 0, local: 0, undecided: 2 }]);
      expect([versions(a), makersOf(a)]).toEqual([held, [AGENT, AGENT]]);
      expect(answer(() => side)).toEqual([2, { file: 0, local: 0, undecided: 0, [side]: 2 }]);
      expect(makersOf(a)).toEqual(side === "file" ? [USER, USER] : [AGENT, AGENT]);
      expect(answer(() => side)[0]).toBe(0);
    });

    it.each(["newer-wins", "merge"] as const)(
      "asks of none where the file's copy of one cannot come: %s",
      (strategy) => {
        const [a, b] = twoRejected();
        const input = { projectRoot: b.root, idempotencyKey: "kept-dry", sessionId: sessionOf(b), kind: "decision" };
        const item = b.store.recordKnowledge({ ...input, title: "Dry", body: "It rusts." } as never, "agent");
        if (item.outcome !== "knowledge_recorded") throw new Error(item.outcome);
        for (const pc of [a, b]) list(pc);
        const bundle = structuredClone(fileOf(b));
        const promoted = { review_status: "promoted", knowledge_id: item.knowledge.id };
        Object.assign(
          bundle.tables.session_decisions.find(({ text }) => text === DRY)!,
          promoted,
        );
        expect(previewWithDifferences(a.store, { bundle, strategy }).rows).toHaveLength(2);
        // The item is of another project in the file, so the decision that names it is refused.
        const [project] = bundle.tables.projects;
        bundle.tables.projects.push({ ...project!, id: "other", root_path: "/nowhere/other" });
        (bundle.scope as { projectIds: string[] }).projectIds.push("other");
        for (const row of bundle.tables.knowledge) if (row.id === item.knowledge.id) row.project_id = "other";
        const held = versions(a);
        const { preview, rows, result } = importAnswered(a, bundle, strategy, () => "file");
        expect([rows, preview.differences]).toEqual([[], undefined]);
        const told = result.conflictDetails.map(({ table, category }) => `${table} ${category}`);
        expect(told.filter((each) => /^session(s|_decisions) /.test(each)).sort()).toEqual([
          "session_decisions dependency",
          "session_decisions dependency",
          "sessions dependency",
        ]);
        expect([versions(a), makersOf(a)]).toEqual([held, [AGENT, AGENT]]);
      },
    );

    describe.each(["newer-wins", "merge"] as const)(
      "is counted on the page as the import takes it (%s)",
      (strategy) => {
        it.each([
          ["the Session is a question", (a: Pc) => titled(a, "Title 1"), ["sessions", "sessions", "-"]],
          ["the Session is alike", () => {}, ["session_decisions", "session_decisions", "-"]],
        ] as const)("where %s", (_, change, waits) => {
          const sides = ["undecided", "file", "local"] as const;
          const [a, b] = twoRejected();
          for (const pc of [a, b]) list(pc);
          // A review that differs makes each of the two a question beside the Session's.
          for (const text of [DRY, OIL])
            a.db.prepare("UPDATE session_decisions SET review_reason = 'Too wet.' WHERE text = ?").run(text);
          change(a);
          const [bundle, start] = [fileOf(b), fileOf(a)];
          const seen = new Set<string>();
          const questions = previewWithDifferences(a.store, { bundle, strategy }).rows.length;
          for (let each = 0; each < sides.length ** questions; each += 1) {
            const pc = twin(a, `A${each}`);
            expect(fileOf(pc).tables.session_decisions).toEqual(start.tables.session_decisions);
            const { preview, rows } = previewWithDifferences(pc.store, { bundle, strategy });
            const differences = { ...preview.differences!, preselected: "undecided" as const };
            const nameOf = new Map(rows.map(({ id, name }) => [id, name]));
            for (const { id, name } of (differences.ties ?? []).flatMap(({ on }) => on))
              expect(name).toBe(nameOf.get(id));
            const choices = rows.reduce<DifferenceChoices>((made, row, place) => {
              const side = sides[Math.floor(each / sides.length ** place) % sides.length]!;
              return side === "undecided" ? made : withPick(made, row, side);
            }, NO_DIFFERENCE_CHOICES);
            const waiting = [...waitingRows(differences, choices).values()].map(({ table }) => table);
            for (const wait of waiting.length > 0 ? waiting : ["-"]) seen.add(wait);
            const result = pc.store.importProjectData({
              bundle,
              strategy,
              expectedPlanDigest: preview.planDigest,
              choices: sentChoices(differences, choices),
            });
            const { waiting: _, ...counts } = takenCounts(differences, choices);
            expect("taken" in result && result.taken).toEqual(counts);
          }
          expect(seen).toEqual(new Set(waits));
        });
      },
    );

    it("takes the newer Session, and leaves only the decision whose review is a question", () => {
      const [a, b] = twoRejected();
      review(a, DRY, "confirmed");
      review(b, DRY, "rejected");
      const mine = rowsOf(a, DRY)[0]!.id;
      const version = (pc: Pc, table: string, id: string) =>
        pc.db.prepare(`SELECT vv FROM ${table} WHERE id = ?`).get(id)!.vv;
      expect(open(a, b)).toEqual(["session_decisions"]);
      expect(version(a, "sessions", sessionOf(a))).toBe(version(b, "sessions", sessionOf(b)));
      const [here, there] = [a, b].map((pc) => String(version(pc, "session_decisions", mine)));
      expect(standingOf(there!, here!)).toBe("diverged");
      expect(makersOf(a)).toEqual([USER, USER]);
      expect(open(a, b)).toEqual(["session_decisions"]);
    });
  });

  it("is not counted where a merge leaves out that a person confirmed a link", () => {
    const a = first("A");
    const [one, other] = a.db
      .prepare("SELECT id FROM sessions ORDER BY id")
      .all()
      .map(({ id }) => String(id));
    const link = (pc: Pc, linked: boolean) =>
      void pc.store.linkSessions(
        { sessionId: one!, relatedSessionId: other!, relation: "related", linked } as never,
        "web",
      );
    link(a, true);
    a.db.prepare("UPDATE session_links SET changed_at = NULL, source = 'agent'").run();
    const b = twin(a, "B");
    link(b, true);
    importAnswered(a, fileOf(b), "merge", () => "undecided");
    link(a, false);
    expect(take(b, fileOf(a), "local")).toEqual(["session_links"]);
    expect(b.db.prepare("SELECT removed_at FROM session_links").get()).toEqual({ removed_at: null });
  });
});
