// Red team of 64963b115: the first version code across an upgrade, a mask, a return to an earlier text and a pair link. All hold since.
import { afterAll, describe, expect, it } from "vitest";
import type { ProjectDataExport, ProjectDataRow } from "../../../packages/core/src/index.js";
import { firstVersion } from "../../../packages/storage/src/first-versions.js";
import { verdictOf } from "../../../packages/storage/src/project-data-row-verdict.js";
import { readSessionRevision } from "../../../packages/storage/src/session-text-writes.js";
import { importChoosing } from "../../helpers/import-choices.js";
import { undoMigrationsAfter } from "../../helpers/schema-migration-fixture.js";
import { walkFirstCodes, type Rules } from "./first-codes.js";
import { bring, cleanup, conflicts, fileOf, finalize, first, openPc, row, twin, type Pc } from "./world.js";

afterAll(cleanup);

const MAIN = "title <> 'Other'";
const DRY = "text = 'Keep it dry.'";
/** A Session a later finalize may still write. */
const OPEN = {
  startedAt: "2026-03-01T00:00:00.000Z",
  completedAt: "2026-03-01T00:00:00.000Z",
  verification: { status: "in_progress" },
};

/** The computer as 1.7 left it, opened by this version. */
function upgraded(pc: Pc): Pc {
  undoMigrationsAfter(pc.db, 94);
  pc.store.close();
  return openPc(pc.name, pc.path, pc.projectId);
}
/** The file as 1.7 writes it: no row has a count. */
function uncounted(pc: Pc): ProjectDataExport {
  const file = fileOf(pc);
  for (const rows of Object.values(file.tables)) for (const each of rows as ProjectDataRow[]) delete each.vv;
  return file;
}
function empty(like: Pc, name: string): Pc {
  return openPc(name, `${like.path}.${name}`, like.projectId);
}
const codeOf = (pc: Pc, table: string, where = "1") => String(row(pc, table, where).vv);
const idOf = (pc: Pc, title: string) => String(row(pc, "sessions", `title = '${title}'`).id);
const setVoid = (pc: Pc, voided: boolean) =>
  pc.store.setEvidenceVoid({ evidenceId: String(row(pc, "evidence").id), voided, reason: "Synthetic." });
const link = (pc: Pc, linked: boolean) =>
  pc.store.linkSessions(
    {
      sessionId: idOf(pc, "Other"),
      relatedSessionId: String(row(pc, "sessions", MAIN).id),
      relation: "continues",
      linked,
    },
    "web",
  );

describe("the rules of the first code in every short history", () => {
  const NOW: Rules = { alike: "drop", covers: "every code", wentBack: "file later", answerDates: false };
  const TRIED: Rules = { alike: "union", covers: "one of them", wentBack: "either later", answerDates: true };

  it("lose an edit taken back, and ask again what was answered, as 64963b115 has them", () => {
    const untimed = walkFirstCodes(NOW, "untimed", 2, 6);
    expect(untimed["edit lost"].count).toBeGreaterThan(0);
    expect(untimed["edit lost"].shortest).toBe("A 修改，B 升級，A→B，A 改回原文，B 修改，A→B");
    for (const kind of ["timed", "untimed"] as const) {
      expect(walkFirstCodes(NOW, kind, 2, 4)["asked untruly"].shortest).toBe("A 修改，B 升級，A→B，A→B");
    }
  });

  it("ask no answered question again, and lose less, as tried", () => {
    for (const kind of ["timed", "untimed"] as const) {
      expect(walkFirstCodes(TRIED, kind, 2, 4)["asked untruly"].shortest).not.toBe("A 修改，B 升級，A→B，A→B");
      const [now, tried] = [NOW, TRIED].map((rules) => walkFirstCodes(rules, kind, 2, 7));
      expect(tried!["asked untruly"].count).toBeLessThan(now!["asked untruly"].count);
      if (kind === "untimed") expect(tried!["edit lost"].count).toBeLessThan(now!["edit lost"].count);
      else expect([now!["edit lost"].count, tried!["edit lost"].count]).toEqual([0, 0]);
    }
  });
});

describe("one content with two first codes", () => {
  /** Three computers with one row; in 1.7 B voided the Evidence and restored it, so only its code is another. */
  function three(): Record<"a" | "b" | "c", Pc> {
    const a = first("A");
    const [b, c] = [twin(a, "B"), twin(a, "C")];
    setVoid(b, true);
    setVoid(b, false);
    return { a: upgraded(a), b: upgraded(b), c: upgraded(c) };
  }

  it("M: a change on B is known to follow A's copy after both took the other's file", () => {
    const { a, b } = three();
    const [ofA, ofB] = [fileOf(a), fileOf(b)];
    expect([bring(a, ofB), bring(b, ofA)].flatMap(conflicts)).toEqual([]);
    setVoid(b, true);
    // Each side dropped its own code for the other's: the codes changed places.
    expect(conflicts(bring(a, fileOf(b)))).toEqual([]);
  });

  it("M: a change on A is known to follow the copy of C, which nobody touched", () => {
    const { a, b, c } = three();
    expect(conflicts(bring(a, fileOf(b)))).toEqual([]);
    setVoid(a, true);
    expect(conflicts(bring(c, fileOf(a)))).toEqual([]);
  });

  it("M: removing a link is known to follow the link both computers made of the pair", () => {
    const one = first("A");
    const other = twin(one, "B");
    link(one, true);
    link(other, true);
    const [a, b] = [upgraded(one), upgraded(other)];
    const [ofA, ofB] = [fileOf(a), fileOf(b)];
    expect([bring(a, ofB), bring(b, ofA)].flatMap(conflicts)).toEqual([]);
    link(b, false);
    expect(conflicts(bring(a, fileOf(b)))).toEqual([]);
  });
});

describe("a masked row keeps no code made from the text it had", () => {
  const token = `ghp_${"D".repeat(36)}`;
  /** The file of a computer whose rules let the token stand, taken by one that masks it. */
  function taken(): { a: Pc; b: Pc } {
    const a = upgraded(first("A"));
    const file = structuredClone(fileOf(a));
    file.tables.knowledge!.find(({ title }) => title === "K 0")!.body = `Dry ${token}`;
    file.tables.session_diagrams![0]!.title = `Valve ${token}`;
    const b = empty(a, "B");
    b.store.importProjectData({ bundle: file, strategy: "newer-wins" });
    expect(row(b, "knowledge", "title = 'K 0'").body).not.toContain(token);
    return { a, b };
  }

  it.each([
    ["a record", "knowledge", "title = 'K 0'"],
    ["a diagram", "session_diagrams", "1"],
    ["the Session of the diagram", "sessions", MAIN],
  ])("M: %s masked as it is taken in", (_what, table, where) => {
    const { a, b } = taken();
    // One made from the masked text may stand there: it tells nothing of what was masked.
    const [ofFile] = Object.keys(JSON.parse(codeOf(a, table, where)) as object);
    expect(ofFile).toMatch(/^~/);
    expect(codeOf(b, table, where)).not.toContain(ofFile);
  });

  it.each(["local", "file"] as const)("M: a record both changed, once a person chose the %s copy", (side) => {
    const { a, b } = taken();
    const file = structuredClone(fileOf(a));
    file.tables.session_diagrams![0]!.title = `Valve ${token}`;
    const theirs = file.tables.knowledge!.find(({ title }) => title === "K 0")!;
    const [ofFile] = Object.keys(JSON.parse(String(theirs.vv)) as object);
    Object.assign(theirs, { body: `Drier ${token}`, vv: JSON.stringify({ [ofFile!]: 1, AAAAAAAAAAA: 1 }) });
    b.db.prepare("UPDATE knowledge SET body = 'Wet.' WHERE title = 'K 0'").run();
    const input = { bundle: file, strategy: "newer-wins" } as const;
    expect(importChoosing(b.store, input, side).asked).toMatchObject([{ table: "knowledge", origin: "order_unknown" }]);
    const { body, vv } = row(b, "knowledge", "title = 'K 0'");
    expect(body).toBe(side === "local" ? "Wet." : `Drier ${String(body).split(" ")[1]}`);
    expect(body).not.toContain(token);
    expect(vv).toContain("AAAAAAAAAAA");
    expect(vv).not.toContain(ofFile);
    const { asked, changed } = importChoosing(b.store, input);
    expect({ asked, changed }).toEqual({ asked: [], changed: false });
  });

  it("M: a Session whose own words a person hid", () => {
    const a = upgraded(first("A"));
    const { id } = row(a, "sessions", MAIN);
    const summary = "A <private>fictional</private> summary.";
    const block = { field: "summary", start: 2, end: summary.indexOf(" summary") };
    const baseVersion = readSessionRevision(a.db, String(id));
    const result = a.store.updateSessionSummary({
      sessionId: String(id),
      idempotencyKey: "hide",
      mode: "replace",
      summary,
      privateSelection: { baseVersion, blocks: [block] },
    } as never);
    expect(result.outcome).toBe("summary_updated");
    expect(row(a, "sessions", MAIN).summary).not.toContain("fictional");
    expect(codeOf(a, "sessions", MAIN)).not.toContain("~");
  });
});

describe("two copies with one first code in common, and each with one of its own", () => {
  const [COMMON, THEIRS, OURS] = ["~AAAAAAAAAAA", "~BBBBBBBBBBB", "~CCCCCCCCCCC"];
  /** A change of 1.8 on their side, which had not met ours: it alone would say that theirs is the later one. */
  const CHANGE = "AAAAAAAAAAA";
  const K = "title = 'K 0'";
  const token = `ghp_${"D".repeat(36)}`;
  const put = (pc: Pc, body: string, codes: readonly string[]) => {
    const vv = JSON.stringify(Object.fromEntries(codes.map((code) => [code, 1])));
    // The counts are written alone.
    pc.db.prepare(`UPDATE knowledge SET body = ? WHERE ${K}`).run(body);
    pc.db.prepare(`UPDATE knowledge SET vv = ? WHERE ${K}`).run(vv);
  };
  const counts = (pc: Pc) => JSON.parse(codeOf(pc, "knowledge", K)) as Record<string, number>;
  const said = (pc: Pc) => [row(pc, "knowledge", K).body, codeOf(pc, "knowledge", K)];

  it.each(["local", "file"] as const)("asks, and the %s copy chosen settles it on every computer", (side) => {
    const a = upgraded(first("A"));
    const b = twin(a, "B");
    put(a, "Theirs.", [CHANGE, COMMON, THEIRS]);
    const c = twin(a, "C");
    put(b, "Ours.", [COMMON, OURS]);
    const input = { bundle: fileOf(a), strategy: "newer-wins" } as const;
    expect(importChoosing(b.store, input, side).asked).toMatchObject([{ table: "knowledge", origin: "both_changed" }]);
    expect(row(b, "knowledge", K).body).toBe(side === "local" ? "Ours." : "Theirs.");
    // The codes of both, and one change made here.
    const { [CHANGE]: change, [COMMON]: common, [THEIRS]: theirs, [OURS]: ours, ...made } = counts(b);
    expect([change, common, theirs, ours, Object.values(made)]).toEqual([1, 1, 1, 1, [1]]);
    expect(Object.keys(made)[0]).not.toContain("~");

    const { asked, changed } = importChoosing(b.store, input);
    expect({ asked, changed }).toEqual({ asked: [], changed: false });
    // The one asked about, and a third that holds the same copy.
    for (const other of [a, c]) {
      expect(conflicts(bring(other, fileOf(b)))).toEqual([]);
      expect(said(other)).toEqual(said(b));
      const again = importChoosing(b.store, { bundle: fileOf(other), strategy: "newer-wins" });
      expect([again.asked, again.changed]).toEqual([[], false]);
    }
  });

  it.each(["local", "file"] as const)("brings no code of a text masked here, the %s copy chosen", (side) => {
    const a = upgraded(first("A"));
    const b = twin(a, "B");
    put(b, "Ours.", [COMMON, OURS]);
    const file = structuredClone(fileOf(a));
    const theirs = file.tables.knowledge!.find(({ title }) => title === "K 0")!;
    const vv = JSON.stringify({ [CHANGE]: 1, [COMMON]: 1, [THEIRS]: 1 });
    Object.assign(theirs, { body: `Theirs ${token}`, vv });
    const input = { bundle: file, strategy: "newer-wins" } as const;
    expect(importChoosing(b.store, input, side).asked).toMatchObject([{ table: "knowledge", origin: "order_unknown" }]);
    expect(row(b, "knowledge", K).body).toMatch(side === "local" ? /^Ours\.$/ : /^Theirs \[REDACTED/);
    expect(counts(b)).toMatchObject({ [CHANGE]: 1, [COMMON]: 1, [OURS]: 1 });
    expect(counts(b)).not.toHaveProperty([THEIRS]);
    const { asked, changed } = importChoosing(b.store, input);
    expect({ asked, changed }).toEqual({ asked: [], changed: false });
  });
});

describe("a row changed back in 1.7 to what it said", () => {
  /** What an answer leaves by the adopted formula: the codes of both, and one more change of the one who answered. */
  const answered = (pc: Pc, table: string, where: string, codes: readonly string[]) =>
    pc.db
      .prepare(`UPDATE ${table} SET vv = ? WHERE ${where}`)
      .run(JSON.stringify(Object.fromEntries([...codes, "CCCCCCCCCCC"].sort().map((code) => [code, 1]))));
  const firstCode = (pc: Pc, table: string, where: string) => Object.keys(JSON.parse(codeOf(pc, table, where)))[0]!;

  it("H: is told on its own computer before the other's earlier choice replaces it", () => {
    const maker = first("B");
    const sessionId = String(row(maker, "sessions", MAIN).id);
    const start = uncounted(maker);
    maker.store.updateSessionTitle({ sessionId, title: "Between" });
    // A had the first text and a person there took "Between": the row says it, and counts both and the answer.
    const a = empty(maker, "A");
    a.store.importProjectData({ bundle: start, strategy: "newer-wins" });
    const had = firstCode(a, "sessions", MAIN);
    const taker = empty(maker, "T");
    taker.store.importProjectData({ bundle: uncounted(maker), strategy: "newer-wins" });
    answered(taker, "sessions", MAIN, [had, firstCode(taker, "sessions", MAIN)]);
    // Later, still in 1.7, B says the first text again, and upgrades.
    maker.store.updateSessionTitle({ sessionId, title: "Title 0" });
    const b = upgraded(maker);
    const told = conflicts(bring(b, fileOf(taker)));
    expect(told.length > 0 || row(b, "sessions", MAIN).title === "Title 0").toBe(true);
  });

  const dated = (day: number, title: string, codes: readonly string[]): ProjectDataRow => ({
    id: "1",
    title,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: `2026-01-0${day}T00:00:00.000Z`,
    state_changed_at: `2026-01-0${day}T00:00:00.000Z`,
    vv: JSON.stringify(Object.fromEntries(codes.map((code) => [code, 1]))),
  });
  const [ONE, TWO, OWN] = ["~AAAAAAAAAAA", "~BBBBBBBBBBB", "CCCCCCCCCCC"];
  const rules = { masked: false, strategy: "newer-wins" } as const;

  it("H: is told where the row here was changed once more after it", () => {
    const codeAt = (day: number, title: string) =>
      Object.keys(JSON.parse(firstVersion("sessions", dated(day, title, []))) as object)[0]!;
    const back = dated(3, "First", [codeAt(3, "First")]);
    const here = dated(5, "Between, longer", [OWN, codeAt(1, "First"), codeAt(2, "Between")]);
    expect(verdictOf(back, here, rules)).toEqual({ ask: "order_unknown" });
  });

  it.each(["evidence", "knowledge"] as const)(
    "M: a kept row is not asked about again by the file it was kept against (%s, whose code has the time)",
    (_table) => {
      const [file, here] = [dated(3, "Theirs", [TWO]), dated(2, "Kept", [OWN, ONE, TWO])];
      expect(verdictOf(file, here, rules)).toEqual({ take: false });
    },
  );
});

describe("a decision whose origin differed before the upgrade", () => {
  it("H: is told, or stays, where the other computer then leaves the decision out", () => {
    const decide = (pc: Pc, decisions: ReadonlyArray<{ text: string; origin: string }>) =>
      finalize(pc, {
        ...OPEN,
        idempotencyKey: String(row(pc, "sessions", MAIN).idempotency_key),
        title: "Decided",
        workSummary: {
          outcomes: ["The valve holds."],
          scope: ["src"],
          decisions,
          verification: ["Checked."],
          nextSteps: ["Measure the valve."],
        },
      });
    const [dry, cold] = ["Keep it dry.", "Keep it cold."].map((text) => ({ text, origin: "agent_autonomous" }));
    const one = first("A", OPEN);
    const other = twin(one, "B");
    decide(one, [{ ...dry!, origin: "user_requested" }, cold!]);
    decide(other, [dry!, cold!]);
    const [a, b] = [upgraded(one), upgraded(other)];
    decide(b, [cold!]);
    const told = conflicts(bring(a, fileOf(b)));
    expect(told.length > 0 || row(a, "session_decisions", DRY)?.origin === "user_requested").toBe(true);
  });
});
