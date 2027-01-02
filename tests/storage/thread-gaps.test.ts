// What a thread says is still not verified: the gaps of its latest Session, each by its own words, against the stored
// rows read in memory.
import { describe, expect, it } from "vitest";
import type { ThreadMember, ThreadOwedThing } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

interface Spec {
  verification: string | null;
  voided?: boolean;
  items?: number;
  paused?: boolean;
}

const idOf = (index: number) => `c-${String(index).padStart(5, "0")}`;
const PASSED = '{"status":"passed"}';
const gapsOf = (status: string, ...gaps: string[]) => JSON.stringify({ status, gaps });

/** A chain of Sessions, the first the oldest, each continuing the one before. */
function chain(specs: readonly Spec[]) {
  const f = fixture();
  const project = f.project("a");
  const paused = f.project("paused");
  const seed = f.finalize(project, "seed", { completedAt: at(0), files: ["src/seed.ts"] });
  const template = f.db.prepare("SELECT * FROM sessions WHERE id = ?").get(seed) as Record<string, unknown>;
  f.store.setSessionVoid({ sessionId: seed, voided: true, reason: "Template only." });
  const addSession = copyRows(f.db, "sessions", template);
  const addLink = copyRows(f.db, "session_links", {
    id: "",
    session_id: "",
    related_session_id: "",
    relation: "continues",
    source: "agent",
    created_at: at(0),
    removed_at: null,
    changed_at: null,
  });
  const addItem = copyRows(f.db, "outstanding_items", {
    id: "",
    source_session_id: "",
    project_id: project.id,
    position: 0,
    text: "",
    status: "pending",
    created_at: at(0),
    updated_at: at(0),
  });
  f.db.exec("BEGIN");
  specs.forEach((spec, index) => {
    const id = idOf(index);
    addSession({
      id,
      idempotency_key: id,
      project_id: spec.paused ? paused.id : project.id,
      title: `Title ${id}`,
      completed_at: at(1, index),
      voided_at: spec.voided ? at(2) : null,
      verification_json: spec.verification,
    });
    for (let item = 0; item < (spec.items ?? 0); item += 1) {
      addItem({ id: `${id}-i${item}`, source_session_id: id, position: item, text: `Item ${id}` });
    }
    if (index > 0) addLink({ id: `l-${index}`, session_id: id, related_session_id: idOf(index - 1) });
  });
  f.db.exec("COMMIT");
  f.store.updateProject(paused.id, { status: "paused" });
  return f;
}

function read(f: Fixture, sessionId: string) {
  const result = f.store.getThread(sessionId);
  if (result.outcome !== "thread") throw new Error(result.outcome);
  return result;
}

/** Every page, one thing at a time. */
function owed(f: Fixture, sessionId: string): ThreadOwedThing[] {
  const things: ThreadOwedThing[] = [];
  let cursor: string | undefined;
  do {
    const page = f.store.listThreadOwed({ sessionId, limit: 1, ...(cursor ? { cursor } : {}) });
    if (page.outcome !== "thread_owed_page") throw new Error(page.outcome);
    things.push(...page.items);
    cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
  } while (cursor);
  return things;
}

const brief = (things: readonly ThreadOwedThing[]) => things.map((thing) => [thing.sessionId, thing.kind, thing.text]);

describe("what a thread's latest Session left unverified", () => {
  it("is listed one by one, after a failure and before the items, page by page and in the counts", () => {
    const f = chain([
      { verification: gapsOf("passed", "Older gap.") },
      { verification: gapsOf("failed", "Another older gap.") },
      { verification: gapsOf("failed", "Not run on Windows.", "No large history."), items: 1 },
    ]);
    const expected = [
      [idOf(2), "verification", "failed"],
      [idOf(2), "gap", "Not run on Windows."],
      [idOf(2), "gap", "No large history."],
      [idOf(2), "outstanding", `Item ${idOf(2)}`],
      [idOf(1), "verification", "failed"],
    ];
    const got = read(f, idOf(0));
    expect(brief(got.owed.items)).toEqual(expected);
    expect(brief(owed(f, idOf(1)))).toEqual(expected);
    expect(got.thread.owedCount).toBe(expected.length);
    const list = f.store.listThreads();
    expect(list.outcome === "threads_page" && list.items.map((item) => item.owedCount)).toEqual([expected.length]);
  });

  it("is of the latest that shows: not one voided, nor one of a paused project", () => {
    const f = chain([
      { verification: PASSED },
      { verification: gapsOf("passed", "Mine.") },
      { verification: gapsOf("passed", "Voided."), voided: true },
      { verification: gapsOf("passed", "Paused."), paused: true },
    ]);
    expect(brief(owed(f, idOf(0)))).toEqual([[idOf(1), "gap", "Mine."]]);
  });

  it("shows a pass with gaps on its row and leaves its layer as it was; one nobody can read may owe", () => {
    const f = chain([
      { verification: PASSED },
      { verification: gapsOf("passed", "Older gap.") },
      { verification: "{" },
      { verification: null },
      { verification: gapsOf("passed") },
    ]);
    const rows = read(f, idOf(0)).thread.rows as ThreadMember[];
    expect(rows.map((row) => [row.verificationStatus, row.layer])).toEqual([
      ["passed", 0],
      ["partial", 9],
      ["unreadable", 1],
      ["not_supplied", 9],
      ["passed", 0],
    ]);
    expect(brief(owed(f, idOf(0)))).toEqual([[idOf(2), "verification", "unreadable"]]);
  });

  it("says beside each count of a thread how many of its Sessions nobody can read", () => {
    const bad = new Set([1, 12, 13]);
    const f = chain(
      Array.from({ length: 40 }, (_, index) => ({
        verification: bad.has(index) ? "{" : PASSED,
        items: index > 24 && index < 36 ? 1 : 0,
      })),
    );
    const { thread } = read(f, idOf(0));
    const folds = thread.rows.filter((row) => row.kind === "fold");
    const inFolds = folds.reduce((sum, fold) => sum + (fold.unreadableSessions ?? 0), 0);
    const inRows = thread.rows.filter(
      (row) => row.kind === "session" && row.verificationStatus === "unreadable",
    ).length;
    expect([inFolds + inRows, folds.length > 0 && inFolds > 0]).toEqual([bad.size, true]);
    const list = f.store.listThreads();
    const page = f.store.listThreadOwed({ sessionId: idOf(0), limit: 1 });
    expect([thread, ...(list.outcome === "threads_page" ? list.items : []), page]).toMatchObject(
      Array.from({ length: 3 }, () => ({ unreadableSessions: bad.size })),
    );
  });

  it("has no such word where every Session can be read", () => {
    const f = chain([{ verification: PASSED }, { verification: gapsOf("failed", "A gap.") }]);
    const list = f.store.listThreads();
    expect(JSON.stringify([read(f, idOf(0)), list, f.store.listThreadOwed({ sessionId: idOf(0) })])).not.toContain(
      "unreadableSessions",
    );
  });

  it("equals the stored rows in random chains", () => {
    let state = 97;
    const next = (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
    let gaps = 0;
    for (let round = 0; round < 12; round += 1) {
      const specs = Array.from({ length: 2 + next(9) }, (_, index): Spec => {
        const status = ["passed", "passed", "failed", "in_progress", "not_run"][next(5)]!;
        const listed = Array.from({ length: next(4) }, (_, gap) => `Gap ${index}-${gap}`);
        return {
          verification: next(8) ? gapsOf(status, ...listed) : null,
          voided: index > 1 && next(4) === 0,
          items: next(3) ? 0 : 1,
        };
      });
      const visible = specs.map((spec, index) => ({ ...spec, id: idOf(index) })).filter((spec) => !spec.voided);
      const expected = visible.reverse().flatMap(({ id, verification, items }, place) => {
        const value = JSON.parse(verification ?? "{}") as { status?: string; gaps?: string[] };
        const open = value.status !== undefined && value.status !== "passed";
        const left = place === 0 ? (value.gaps ?? []) : [];
        gaps += left.length;
        return [
          ...(open ? [[id, "verification", value.status]] : []),
          ...left.map((gap) => [id, "gap", gap]),
          ...(items ? [[id, "outstanding", `Item ${id}`]] : []),
        ];
      });
      const f = chain(specs);
      expect(brief(owed(f, idOf(next(specs.length)))), `round ${round}`).toEqual(expected);
      expect(read(f, idOf(0)).thread.owedCount).toBe(expected.length);
    }
    expect(gaps).toBeGreaterThan(5);
  });

  it("is of the latest alone in a thread of any length", () => {
    const f = chain(Array.from({ length: 2_100 }, () => ({ verification: gapsOf("passed", "Maybe seen to later.") })));
    const got = read(f, idOf(0));
    expect(got.thread).toMatchObject({ sessionCount: 2_100, owedCount: 1 });
  }, 60_000);

  it("costs the text of one Session however many have gaps", () => {
    const gap = "x".repeat(300);
    const cost = (length: number) => {
      const f = chain(Array.from({ length }, () => ({ verification: gapsOf("passed", gap) })));
      const { totals } = withReadProbe(f.db, () => f.store.getThread(idOf(0)));
      const [facts] = [...totals.bySql].filter(([sql]) => sql.includes("AS gaps")).map(([, each]) => each);
      return facts!.bytes;
    };
    expect(cost(40) - cost(20)).toBeLessThan(20 * 100);
  });
});

// An import refuses most of these; a row written before it did can still hold them.
describe("gaps of every stored shape", () => {
  const SHAPES: Array<[string, unknown, string[]]> = [
    ["a number", { status: "passed", gaps: 5 }, []],
    ["a boolean", { status: "failed", gaps: true }, []],
    ["a string", { status: "passed", gaps: "Not an array." }, []],
    ["an array with other elements", { status: "passed", gaps: [1, "Read me.", null, "  ", { a: 1 }] }, []],
    ["gaps without a status", { gaps: ["Nobody said."] }, []],
    ["gaps of a status no one records", { status: "unheard_of", gaps: ["Of what?"] }, []],
    ["gaps of a run not started", { status: "not_run", gaps: ["Kept."] }, ["Kept."]],
    ["gaps of work in progress", { status: "in_progress", gaps: ["Kept."] }, ["Kept."]],
    ["a failure with gaps", { status: "failed", gaps: ["Kept."] }, ["Kept."]],
  ];

  const READABLE = new Set(["gaps of a run not started", "gaps of work in progress", "a failure with gaps"]);

  it.each(SHAPES)("answers every thread when the latest Session holds %s", (shape, verification, expected) => {
    const f = fixture();
    const project = f.project("a");
    const first = f.finalize(project, "one", { completedAt: at(0), files: ["a.ts"] });
    const second = f.finalize(project, "two", { completedAt: at(1), files: ["a.ts"] });
    f.store.linkSessions({ sessionId: second, relatedSessionId: first, relation: "continues", linked: true }, "agent");
    const other = f.finalize(project, "three", { completedAt: at(2), files: ["b.ts"] });
    const fourth = f.finalize(project, "four", { completedAt: at(3), files: ["b.ts"] });
    f.store.linkSessions({ sessionId: fourth, relatedSessionId: other, relation: "continues", linked: true }, "agent");

    f.db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(JSON.stringify(verification), second);

    const list = f.store.listThreads();
    if (list.outcome !== "threads_page") throw new Error(list.outcome);
    expect(list.items).toHaveLength(2);
    const thread = read(f, first);
    expect(brief(thread.owed.items).filter(([, kind]) => kind === "gap")).toEqual(
      expected.map((gap) => [second, "gap", gap]),
    );
    expect(brief(owed(f, first))).toEqual(brief(thread.owed.items));
    expect(thread.thread.owedCount).toBe(thread.owed.items.length);
    // No gap of a verification nobody can read is shown, and its row says so.
    const [latest] = thread.thread.rows.filter((row) => row.kind === "session" && row.sessionId === second);
    expect(latest).toMatchObject(READABLE.has(shape) ? {} : { verificationStatus: "unreadable" });
    if (READABLE.has(shape)) expect(latest).not.toHaveProperty("unreadable");
  });
});

// The page of the thread names each gap only when its first page of owed things holds all of them.
describe("the latest member's gap count", () => {
  const many = (count: number) => Array.from({ length: count }, (_, index) => `Gap ${index}`);
  const latestRow = (status: string, count: number) => {
    const f = chain([
      { verification: gapsOf("failed", ...many(30)) },
      { verification: gapsOf(status, ...many(count)) },
    ]);
    const rows = read(f, idOf(0)).thread.rows.filter((row) => row.kind === "session");
    return rows;
  };

  it.each([
    ["passed", 20, undefined],
    ["passed", 21, 21],
    // A failure is owed as well and leads the gaps, so one fewer of them fits.
    ["failed", 19, undefined],
    ["failed", 20, 20],
  ])("of a %s record with %i gaps is %s", (status, count, expected) => {
    const [earlier, latest] = latestRow(status, count);
    expect(latest!.gapCount).toBe(expected);
    expect(earlier!.gapCount).toBeUndefined();
  });
});
