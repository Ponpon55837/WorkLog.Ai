// A Session both computers changed, its drawings among the changes: what a person answers is what every computer ends
// with, and nothing of the other side comes back (#659, #614). What is expected is written out here, not asked of the
// functions that plan an import.
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type {
  ImportChoices,
  ImportSide,
  ImportTake,
  WorkSummaryDecisionOrigin,
} from "../../packages/core/src/index.js";
import { newVersionAuthor } from "../../packages/storage/src/row-versions.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { choicesOf, importChoosing, previewWithDifferences } from "../helpers/import-choices.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";

const START = Date.parse("2026-03-02T09:00:00.000Z");
const DECISIONS = ["Keep the valve dry.", "Keep the valve cold."];
const undo: Array<() => void> = [];
const emptyDirectory = mkdtempSync(join(tmpdir(), "wi-answered-empty-"));
const EMPTY = join(emptyDirectory, "work.sqlite");

// Each test opens three databases, and making one takes longer than all that is done with it.
beforeAll(() => new WorkIntelligenceStore(EMPTY).close());
afterAll(() => rmSync(emptyDirectory, { recursive: true, force: true }));

afterEach(() => {
  vi.useRealTimers();
  for (const step of undo.splice(0).reverse()) step();
});

/** Every write a second later than the last. */
const tick = () => vi.advanceTimersByTime(1000);

class Computer {
  public store: WorkIntelligenceStore;
  public projectId = "";
  private readonly directory = mkdtempSync(join(tmpdir(), "wi-answered-drawings-"));
  private readonly root = join(this.directory, "root");

  public constructor() {
    mkdirSync(this.root);
    copyFileSync(EMPTY, join(this.directory, "work.sqlite"));
    this.store = this.open();
    // A copied database counts as the computer it was copied from until it has an author of its own.
    this.store.databaseHandle.prepare("UPDATE change_revisions SET author = ?").run(newVersionAuthor());
    undo.push(() => {
      this.store.close();
      rmSync(this.directory, { recursive: true, force: true });
    });
  }

  /** The program ended and started again on the same database. */
  public restart(): void {
    this.store.close();
    this.store = this.open();
  }

  public start(drawings: readonly string[]): void {
    this.projectId = this.store.addProject("Fictional", this.root).id;
    this.track();
    this.draw(...drawings);
  }

  /** The finalize of the one Session, sent again with these drawings, also where another computer made it. */
  public draw(...titles: string[]): void {
    tick();
    const [session] = this.sessions();
    const result = this.store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: session ? `record:${String(session.id)}` : "one",
      title: session ? String(session.title) : "Valve",
      summary: "A fictional summary.",
      changedFiles: [],
      startedAt: new Date(START).toISOString(),
      completedAt: new Date(START).toISOString(),
      verification: { status: "in_progress" },
      workSummary: { outcomes: [], scope: [], decisions: DECISIONS, verification: [], nextSteps: [] },
      diagrams: titles.map((title) => ({
        kind: "architecture",
        formatVersion: 1,
        title,
        source: JSON.stringify({ version: 1, nodes: [{ id: "valve", label: title }], edges: [] }),
      })),
    });
    expect(result.outcome).toBe("finalized");
  }

  public setVoid(voided: boolean): void {
    tick();
    const { id } = this.store.databaseHandle.prepare("SELECT id FROM session_diagrams").get()!;
    this.store.setDiagramVoid({ diagramId: String(id), voided, reason: "A fictional reason." });
  }

  public rename(title: string): void {
    tick();
    this.store.updateSessionTitle({ sessionId: String(this.sessions()[0]!.id), title });
  }

  /** Names who made each decision, which changes nothing else of the Session. */
  public correctOrigins(origin: WorkSummaryDecisionOrigin): void {
    tick();
    const result = this.store.updateSessionWorkSummary({
      sessionId: String(this.sessions()[0]!.id),
      idempotencyKey: `origin-${Date.now()}`,
      mode: "patch",
      workSummary: { decisions: DECISIONS.map((text) => ({ text, origin })) },
    });
    expect(result.outcome).toBe("work_summary_updated");
  }

  public file(to: Computer, path: ImportPath) {
    const bundle = this.store.exportProjectData({ projectIds: [this.projectId] });
    const options = { remap: [{ from: this.root, to: to.root }], strategy: "newer-wins" as const };
    return (choices?: ImportChoices) => importInputThrough(path, bundle, { ...options, ...(choices && { choices }) });
  }

  public take(input: ReturnType<ReturnType<Computer["file"]>>, take?: ImportTake, picks?: ImportChoices["picks"]) {
    tick();
    const result = importChoosing(this.store, input, take, picks);
    this.projectId = String(this.store.databaseHandle.prepare("SELECT id FROM projects").get()!.id);
    this.track();
    return result;
  }

  /** What a reader sees of the Session: its title, and its drawings with whether each is voided. */
  public shown(): string[] {
    const drawings = this.store.databaseHandle
      .prepare("SELECT title, voided_at FROM session_diagrams ORDER BY idempotency_key")
      .all()
      .map(({ title, voided_at: at }) => (at ? `${String(title)} (void)` : String(title)));
    return [String(this.sessions()[0]!.title), ...drawings];
  }

  /** The Session, its drawings and decisions as stored, their counts included. */
  public stored(): unknown {
    const { databaseHandle: db } = this.store;
    return ["sessions", "session_diagrams", "session_decisions"].map((table) =>
      db.prepare(`SELECT * FROM ${table} ORDER BY id`).all(),
    );
  }

  public origins(): unknown[] {
    return this.store.databaseHandle
      .prepare("SELECT origin FROM session_decisions WHERE retired_at IS NULL ORDER BY position")
      .all()
      .map(({ origin }) => origin);
  }

  /** How often each computer changed the Session, by its code. */
  public counts(): Record<string, number> {
    return JSON.parse(String(this.store.databaseHandle.prepare("SELECT vv FROM sessions").get()!.vv));
  }

  public author(): string {
    return String(this.store.databaseHandle.prepare("SELECT author FROM change_revisions").get()!.author);
  }

  private open(): WorkIntelligenceStore {
    return new WorkIntelligenceStore(join(this.directory, "work.sqlite"));
  }

  private sessions() {
    return this.store.databaseHandle.prepare("SELECT id, title FROM sessions").all();
  }

  private track(): void {
    this.store.updateProject(this.projectId, { status: "tracked" });
  }
}

type Change = (on: Computer) => void;
const redraw: Change = (on) => on.draw("Drawn anew");
const redrawOtherwise: Change = (on) => on.draw("Drawn otherwise");
const takeOut: Change = (on) => on.draw();
const voidIt: Change = (on) => on.setVoid(true);
const restore: Change = (on) => on.setVoid(false);
const untouched: Change = () => undefined;

/** What each computer does to the one drawing, what it then shows, and whether the drawing starts voided. */
const HISTORIES: Array<{ name: string; voided?: true; changes: [Change, Change]; shown: [string[], string[]] }> = [
  { name: "drawn anew / voided", changes: [redraw, voidIt], shown: [["Drawn anew"], ["First (void)"]] },
  { name: "taken out / voided", changes: [takeOut, voidIt], shown: [[], ["First (void)"]] },
  { name: "taken out / restored", voided: true, changes: [takeOut, restore], shown: [[], ["First"]] },
  { name: "drawn anew / restored", voided: true, changes: [redraw, restore], shown: [["Drawn anew"], ["First"]] },
  {
    name: "drawn anew / drawn anew otherwise",
    changes: [redraw, redrawOtherwise],
    shown: [["Drawn anew"], ["Drawn otherwise"]],
  },
  { name: "voided / untouched", changes: [voidIt, untouched], shown: [["First (void)"], ["First"]] },
  { name: "taken out / drawn anew", changes: [takeOut, redraw], shown: [[], ["Drawn anew"]] },
];

/** Three computers with one Session and its drawing; two of them then changed the drawing, and its title if `renamed`. */
function apart(
  { voided, changes }: (typeof HISTORIES)[number],
  path: ImportPath,
  renamed = true,
): [Computer, Computer, Computer] {
  vi.useFakeTimers({ now: START, toFake: ["Date"] });
  const [a, b, c] = [new Computer(), new Computer(), new Computer()];
  a.start(["First"]);
  if (voided) a.setVoid(true);
  for (const other of [b, c]) other.take(a.file(other, path)());
  for (const [on, change, title] of [
    [a, changes[0], "Title of a"],
    [b, changes[1], "Title of b"],
  ] as const) {
    change(on);
    if (renamed) on.rename(title);
  }
  return [a, b, c];
}

const total = (counts: Readonly<Record<string, number>>) =>
  Object.values(counts).reduce((sum, count) => sum + count, 0);

function expectNothingWritten(result: ReturnType<Computer["take"]>): void {
  expect({
    asked: result.asked,
    changed: result.changed,
    additions: total(result.additions),
    updates: total(result.updates),
    conflicts: total(result.conflicts),
  }).toEqual({ asked: [], changed: false, additions: 0, updates: 0, conflicts: 0 });
}

const SIDES = ["local", "file"] as const;
/** Where one computer changed nothing, its copy is the earlier one and nobody is asked. */
const bothChanged = ({ changes }: (typeof HISTORIES)[number]) => !changes.includes(untouched);
const CASES = IMPORT_PATHS.flatMap((path) =>
  [true, false].flatMap((renamed) =>
    HISTORIES.filter((history) => renamed || bothChanged(history)).flatMap((history) =>
      SIDES.flatMap((side) =>
        (["to b", "to a"] as const).map((direction) => ({
          what: `${history.name}, ${renamed ? "the title too" : "nothing else"}`,
          history,
          renamed,
          path,
          side,
          direction,
        })),
      ),
    ),
  ),
);

describe("a Session and its drawings changed on two computers", () => {
  it.each(CASES)("$what: $side, $direction ($path)", ({ history, renamed, path, side, direction }) => {
    const [a, b, c] = apart(history, path, renamed);
    const [titleOfA, titleOfB] = renamed ? ["Title of a", "Title of b"] : ["Valve", "Valve"];
    const says = { a: [titleOfA, ...history.shown[0]], b: [titleOfB, ...history.shown[1]] };
    expect([a.shown(), b.shown()]).toEqual([says.a, says.b]);
    const [here, there] = direction === "to b" ? [b, a] : [a, b];
    const [ofHere, ofThere] = direction === "to b" ? [says.b, says.a] : [says.a, says.b];
    const file = there.file(here, path);

    const { asked } = here.take(file(), side);
    // One question for the Session and its drawings, which shows what differs.
    expect(asked.map(({ table }) => table)).toEqual(["sessions"]);
    const told = (shown: string[]) =>
      shown.length === 1 ? null : shown[1]!.replace(" (void)", "\tvoided\nA fictional reason.");
    expect(asked[0]!.fields).toEqual([
      ...(renamed ? [{ field: "title", local: ofHere[0], file: ofThere[0] }] : []),
      { field: "diagrams", local: told(ofHere), file: told(ofThere) },
    ]);
    const chosen = side === "local" ? ofHere : ofThere;
    expect(here.shown()).toEqual(chosen);
    expectNothingWritten(here.take(file(), "undecided"));

    for (const other of [there, c]) {
      const answered = here.file(other, path);
      expect(other.take(answered()).asked).toEqual([]);
      expect(other.shown()).toEqual(chosen);
      expectNothingWritten(other.take(answered()));
      // Its first file may bring a history record nobody else had; the answer stays, and sent again it adds nothing.
      const back = other.file(here, path);
      const { asked: again, updates } = here.take(back());
      expect([again, total(updates), here.shown()]).toEqual([[], 0, chosen]);
      expectNothingWritten(here.take(back()));
    }
  });

  it.each(IMPORT_PATHS)(
    "asks again after a restart, and a removed drawing stays removed when the file comes again (%s)",
    (path) => {
      const [a, b] = apart(HISTORIES[1]!, path);
      const file = a.file(b, path);
      const before = b.stored();
      const asked = previewWithDifferences(b.store, file()).rows;
      expect(asked.map(({ table }) => table)).toContain("sessions");
      expect(b.stored()).toEqual(before);
      expect(b.take(file(), "undecided").taken).toMatchObject({ file: 0, local: 0 });
      b.restart();
      expect(b.shown()).toEqual(["Title of b", "First (void)"]);
      // Neither the text nor the counts moved: with the file's counts alone the question would be gone.
      expect(b.stored()).toEqual(before);

      const answer = b.take(file(), "file");
      expect(answer.asked).toEqual(asked);
      expect(b.shown()).toEqual(["Title of a"]);
      b.restart();
      expectNothingWritten(b.take(file()));
      expect(b.shown()).toEqual(["Title of a"]);
    },
  );

  it.each(IMPORT_PATHS)("refuses an answer to other content under the same number of questions (%s)", (path) => {
    const [a, b] = apart(HISTORIES[0]!, path);
    const file = a.file(b, path);
    const { preview, rows } = previewWithDifferences(b.store, file());
    b.rename("Another title of b");
    const now = previewWithDifferences(b.store, file());
    expect([now.rows.length, now.preview.conflicts]).toEqual([rows.length, preview.conflicts]);
    const before = b.stored();
    expect(() => b.take(file(choicesOf(preview, "file")))).toThrow(
      expect.objectContaining({ code: "import_plan_changed" }),
    );
    expect(b.stored()).toEqual(before);
  });
});

describe("a decision of which only the origin was corrected", () => {
  function two(path: ImportPath): [Computer, Computer] {
    vi.useFakeTimers({ now: START, toFake: ["Date"] });
    const [a, b] = [new Computer(), new Computer()];
    a.start([]);
    b.take(a.file(b, path)());
    expect(b.origins()).toEqual(["unspecified", "unspecified"]);
    return [a, b];
  }

  it.each(IMPORT_PATHS)("reaches the other computer, once (%s)", (path) => {
    const [a, b] = two(path);
    a.correctOrigins("user_requested");
    const file = a.file(b, path);
    expect(b.take(file()).asked).toEqual([]);
    expect(b.origins()).toEqual(["user_requested", "user_requested"]);
    expectNothingWritten(b.take(file()));
  });

  it.each(IMPORT_PATHS.flatMap((path) => (["local", "file"] as const).map((side) => ({ path, side }))))(
    "is shown with both origins and answered: $side ($path)",
    ({ path, side }: { path: ImportPath; side: ImportSide }) => {
      const [a, b] = two(path);
      a.correctOrigins("user_requested");
      b.correctOrigins("agent_autonomous");
      const { asked } = b.take(a.file(b, path)(), side);
      const decision = asked.find(({ table }) => table === "session_decisions");
      expect(decision?.fields).toContainEqual({ field: "kind", local: "agent_autonomous", file: "user_requested" });
      const chosen = side === "file" ? "user_requested" : "agent_autonomous";
      expect(b.origins()).toEqual([chosen, chosen]);
      expect(a.take(b.file(a, path)()).asked).toEqual([]);
      expect(a.origins()).toEqual(b.origins());
      expectNothingWritten(b.take(a.file(b, path)()));
    },
  );

  /** The larger count of each computer, and one more of `on`, which chose. */
  const answeredOn = (on: Computer, ...copies: Array<Record<string, number>>) => {
    const joined: Record<string, number> = {};
    for (const [author, count] of copies.flatMap((copy) => Object.entries(copy)))
      joined[author] = Math.max(joined[author] ?? 0, count);
    return { ...joined, [on.author()]: joined[on.author()]! + 1 };
  };

  it.each(IMPORT_PATHS.flatMap((path) => SIDES.flatMap((one) => SIDES.map((two) => ({ path, one, two })))))(
    "counts one change of the Session once both decisions are answered: $one, then $two ($path)",
    ({ path, one, two: other }) => {
      const [a, b] = two(path);
      a.correctOrigins("user_requested");
      b.correctOrigins("agent_autonomous");
      const file = a.file(b, path);
      const [ofA, before] = [a.counts(), b.counts()];
      const { rows } = previewWithDifferences(b.store, file());
      expect(rows.map(({ table }) => table)).toEqual(["session_decisions", "session_decisions"]);

      b.take(file(), "undecided", [{ table: "session_decisions", id: rows[0]!.id, side: one }]);
      // One is still asked, so the Session counts nothing yet.
      expect(b.counts()).toEqual(before);
      expect(b.take(file(), other).asked.map(({ id }) => id)).toEqual([rows[1]!.id]);
      expect(b.counts()).toEqual(answeredOn(b, ofA, before));
      const makers = [one, other].map((side) => (side === "file" ? "user_requested" : "agent_autonomous"));
      expect(b.origins().sort()).toEqual(makers.sort());
      expectNothingWritten(b.take(file()));

      expect(a.take(b.file(a, path)()).asked).toEqual([]);
      expect([a.origins(), a.counts()]).toEqual([b.origins(), b.counts()]);
      expectNothingWritten(b.take(a.file(b, path)()));
    },
  );

  it.each(IMPORT_PATHS.flatMap((path) => SIDES.map((side) => ({ path, side }))))(
    "counts it once where the Session was chosen before its decisions: $side ($path)",
    ({ path, side }) => {
      const [a, b] = two(path);
      for (const [on, origin, title] of [
        [a, "user_requested", "Title of a"],
        [b, "agent_autonomous", "Title of b"],
      ] as const) {
        on.correctOrigins(origin);
        on.rename(title);
      }
      const file = a.file(b, path);
      const [ofA, before] = [a.counts(), b.counts()];
      const { rows } = previewWithDifferences(b.store, file());
      const session = rows.find(({ table }) => table === "sessions")!;
      b.take(file(), "undecided", [{ table: "sessions", id: session.id, side }]);
      const chosen = answeredOn(b, ofA, before);
      expect(b.counts()).toEqual(chosen);

      expect(b.take(file(), side).asked.map(({ table }) => table)).toEqual(["session_decisions", "session_decisions"]);
      expect(b.counts()).toEqual(answeredOn(b, chosen));
      expectNothingWritten(b.take(file()));
      expect(a.take(b.file(a, path)()).asked).toEqual([]);
      expect([a.shown(), a.origins(), a.counts()]).toEqual([b.shown(), b.origins(), b.counts()]);
    },
  );
});
