// The edges of the Sessions text search and its index (#659), one named case each; `session-text-history.test.ts` asks
// the same of random histories.
import { copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Completeness } from "../../packages/core/src/index.js";
import {
  isProjectionCurrent,
  resetProjection,
  runProjectionSlice,
} from "../../packages/storage/src/projector/projector.js";
import { SESSION_TEXT } from "../../packages/storage/src/projector/session-text.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import type { SessionListQuery } from "../../packages/storage/src/session-repository.js";
import { ScannedTextMatches, type SessionTextQuery } from "../../packages/storage/src/session-text-matches.js";
import { sessionTextMatches, textIndexState } from "../../packages/storage/src/session-text-search.js";
import { runImmediateTransaction, runReadTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { randomFrom } from "../helpers/random-text.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";
import { assertTextIndexMatchesFacts } from "../helpers/session-text-truth.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const opened: Opened[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const world of opened.splice(0)) closeStore(world);
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const INSTANT = "2026-03-02T10:20:30.000Z";

const nextCursor = (completeness: Completeness) => ("nextCursor" in completeness ? completeness.nextCursor : undefined);

function world(directory?: string) {
  const made = openStore(directory);
  opened.push(made);
  const { store, db } = made;
  const root = join(made.directory, "orchard");
  mkdirSync(root, { recursive: true });
  store.updateProject(store.addProject("Orchard", root).id, { status: "tracked" });
  let serial = 0;
  const add = (title: string, { summary = "", completedAt = INSTANT } = {}): string => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `key-${(serial += 1)}`,
      title,
      summary,
      completedAt,
      changedFiles: [],
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const write = (id: string, column: "title" | "summary" | "completed_at", value: string) =>
    db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, id);
  /** The index says it does not hold this Session, as it does of one whose text is past the cap. */
  const passOver = (id: string) =>
    db
      .prepare(
        `INSERT INTO projection_skips (name, entity_type, entity_id, reason, project_id)
         SELECT ?, 'session', id, 'oversized', project_id FROM sessions WHERE id = ?`,
      )
      .run(SESSION_TEXT.name, id);
  const walk = (query: string, limit: number): string[] => {
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const answer = store.listSessionsByCursor({ query }, { limit, ...(cursor ? { cursor } : {}) });
      if (answer.outcome !== "sessions") throw new Error(JSON.stringify(answer));
      ids.push(...answer.items.map(({ id }) => id));
      cursor = nextCursor(answer.completeness);
    } while (cursor);
    return ids;
  };
  /** The whole list for `query` by page, checked against the walk by cursor and the total. */
  const search = (query: string, options: SessionListQuery = {}, pageSize = 2): string[] => {
    const paged: string[] = [];
    for (let page = 1, total = 1; paged.length < total; page += 1) {
      const answer = store.listSessionsPage({ ...options, query, page, pageSize });
      if (answer.outcome !== "sessions") throw new Error(answer.outcome);
      ({ total } = answer.pageInfo);
      if (answer.items.length === 0) break;
      paged.push(...answer.items.map(({ id }) => id));
    }
    expect(walk(query, pageSize)).toEqual(paged);
    return paged;
  };
  return { ...made, add, write, passOver, search, build: () => settle(db, SESSION_TEXT) };
}

/** What the store ran for one page: its statements and their steps. */
function work({ db, store }: Opened, query: string) {
  const { totals } = withReadProbe(db, () => store.listSessionsPage({ query, pageSize: 5 }));
  return { statements: [...totals.bySql.keys()], vmSteps: totals.vmSteps!, rows: totals.rows };
}

const readsTexts = (statements: readonly string[]) =>
  statements.some((sql) => sql.includes("instr(wi_fold_for_search(CAST(s.title"));

describe("what a word finds", () => {
  it("is every place the substring occurs, whatever the characters", () => {
    const { add, search, build } = world();
    const titles = {
      timezone: add("Fix the timeZone picker"),
      cjk: add("修正時區選單"),
      path: add("src/Lib/clock.ts"),
      percent: add("50% of a_b and a*b"),
      quoted: add('say "hello there" twice'),
      plain: add("50 of axb"),
    };
    build();
    const found = Object.fromEntries(
      ["zone", "時", "時區", "區選", "lib/clo", "k.ts", "50%", "%", "a_b", "_", "a*b", "*", "xb"].map((word) => [
        word,
        search(word),
      ]),
    );
    expect(found).toEqual({
      zone: [titles.timezone],
      時: [titles.cjk],
      時區: [titles.cjk],
      區選: [titles.cjk],
      "lib/clo": [titles.path],
      "k.ts": [titles.path],
      "50%": [titles.percent],
      "%": [titles.percent],
      a_b: [titles.percent],
      _: [titles.percent],
      "a*b": [titles.percent],
      "*": [titles.percent],
      xb: [titles.plain],
    });
    expect(search('"hello there"')).toEqual([titles.quoted]);
  });

  it("does not join the end of one text to the start of the next", () => {
    const { add, search, build } = world();
    add("the end", { summary: "start here" });
    build();
    for (const word of ["endstart", "dst", "ds"]) expect(search(word), word).toEqual([]);
  });

  it("holds at the edges of the index: a text past the cap, a time before 1970, look-alike characters", () => {
    const { add, write, search, build } = world();
    const composed = add("caf\u00e9");
    const decomposed = add("cafe\u0301");
    const kelvin = add("\u212aelvin and kelvin");
    const last = add("\u{10ffff}x");
    const beforeLast = add("\u{10fffe}\u{10ffff}");
    const far = add("ancient word");
    write(far, "completed_at", "1901-05-05T00:00:00.000Z");
    build();
    expect(search("caf\u00e9")).toEqual([composed]);
    expect(search("cafe\u0301")).toEqual([decomposed]);
    expect(search("kelvin")).toEqual([kelvin]);
    expect(search("\u{10ffff}")).toEqual([beforeLast, last]);
    expect(search("\u{10fffe}\u{10ffff}")).toEqual([beforeLast]);
    expect(search("ancient")).toEqual([far]);
    const huge = add("huge");
    write(huge, "summary", "word ".repeat(900_000));
    build();
    expect(search("ancient word")).toEqual([far]);
  });

  it("leaves a Session numbered past what a rowid holds to the scan, and takes the last one that fits", () => {
    const { db, add, search, build } = world();
    db.exec("DROP TRIGGER trg_stamp_sessions_alone");
    const number = (id: string, walkSeq: number) =>
      db.prepare("UPDATE sessions SET walk_seq = ? WHERE id = ?").run(walkSeq, id);
    const [last, past] = [add("quince last"), add("quince past")];
    number(last, 2 ** 28 - 1);
    number(past, 2 ** 28);
    build();
    expect(db.prepare("SELECT session_id FROM session_texts").all()).toMatchObject([{ session_id: last }]);
    expect(search("quince")).toEqual([past, last]);
  });

  it("compares a text past the cap for the lists on screen, and tells an Agent that it did not", () => {
    const { store, add, write, build } = world();
    const huge = add("huge");
    write(huge, "summary", "word ".repeat(900_000));
    const page = () => store.listSessionsPage({ query: "word huge" });
    const walked = () => store.listSessionsByCursor({ query: "word huge" }, { limit: 10 });
    const forAgent = () => store.listSessionsForAgent({ q: "word huge", limit: 10 });
    const before = [page(), walked(), forAgent()];
    build();
    expect([page(), walked(), forAgent()]).toEqual(before);
    expect(before).toMatchObject([
      { items: [{ id: huge }], pageInfo: { total: 1 } },
      { items: [{ id: huge }], completeness: { state: "complete" } },
      { outcome: "sessions", items: [], searchSkippedRecords: 1, warnings: [expect.anything()] },
    ]);
  });
});

describe("changes the index has not taken in", () => {
  it("are in the answer at once: void, restore, a new title, a new time", () => {
    const { store, add, search, build } = world();
    const first = add("pear tree", { completedAt: "2026-03-01T00:00:00.000Z" });
    const second = add("pear jam", { completedAt: "2026-03-02T00:00:00.000Z" });
    build();
    store.setSessionVoid({ sessionId: second, voided: true, reason: "x" });
    expect(search("pear")).toEqual([first]);
    store.setSessionVoid({ sessionId: second, voided: false, reason: "x" });
    expect(search("pear")).toEqual([second, first]);
    store.updateSessionTitle({ sessionId: second, title: "plum jam" });
    expect([search("pear"), search("plum")]).toEqual([[first], [second]]);
    store.updateSessionMetadata({ sessionId: first, completedAt: "2026-03-03T00:00:00.000Z" });
    store.updateSessionTitle({ sessionId: second, title: "pear jam" });
    expect(search("pear")).toEqual([first, second]);
  });

  it("finds a Session at its new time when nothing else of it changed", () => {
    const { db, add, write, search, build } = world();
    const moved = add("pear tree", { completedAt: "2026-03-01T00:00:00.000Z" });
    const other = add("pear jam", { completedAt: "2026-03-02T00:00:00.000Z" });
    build();
    write(moved, "completed_at", "2026-03-03T00:00:00.000Z");
    build();
    expect(isProjectionCurrent(db, SESSION_TEXT)).toBe(true);
    expect(search("pear")).toEqual([moved, other]);
    expect(search("tree")).toEqual([moved]);
  });

  it.each(["behind", "being built", "without some Sessions"] as const)("while the index is %s", (state) => {
    const { store, db, directory, add, passOver, search, build } = world();
    const ids = Array.from({ length: 6 }, (_, n) =>
      add(`pear ${n}`, { completedAt: `2026-03-0${n + 1}T00:00:00.000Z` }),
    );
    build();
    // Another connection holds the write lock, so the read cannot catch the index up.
    const writer = new DatabaseSync(join(directory, "w.sqlite"));
    if (state === "behind") store.updateSessionTitle({ sessionId: ids[5]!, title: "plum" });
    if (state === "being built") {
      runImmediateTransaction(db, () => resetProjection(db, SESSION_TEXT));
      slice(db, SESSION_TEXT, "walk", 2);
    }
    if (state === "without some Sessions") passOver(ids[0]!);
    writer.exec("BEGIN IMMEDIATE");
    try {
      const started = performance.now();
      expect(search("pear")).toEqual([...(state === "behind" ? ids.slice(0, 5) : ids)].reverse());
      expect(performance.now() - started).toBeLessThan(2_000);
      expect(isProjectionCurrent(db, SESSION_TEXT)).toBe(state === "without some Sessions");
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
  });
});

describe("a search before the index has caught up", () => {
  // One more than a page by cursor examines (2,000), all of one instant; the only match is the first written, which the
  // list reaches last. "queued": the index was built before them. "being built": it says nothing yet.
  it.each(["queued", "being built"] as const)("finds the last of 2,001 Sessions of one instant (%s)", (state) => {
    const { store, db, directory, add, search, build } = world();
    const match = add("pear");
    const template = db.prepare("SELECT * FROM sessions WHERE id = ?").get(match) as Record<string, unknown>;
    store.updateSessionTitle({ sessionId: match, title: "plum" });
    build();
    const copy = copyRows(db, "sessions", { ...template, title: "plum" });
    runImmediateTransaction(db, () => {
      for (let n = 0; n < 2_000; n += 1) copy({ id: `filler-${n}`, idempotency_key: `filler-${n}` });
    });
    store.updateSessionTitle({ sessionId: match, title: "pear" });
    if (state === "being built") runImmediateTransaction(db, () => resetProjection(db, SESSION_TEXT));
    // Another connection holds the write lock, so no read can catch the index up.
    const writer = new DatabaseSync(join(directory, "w.sqlite"));
    writer.exec("BEGIN IMMEDIATE");
    try {
      expect(search("pear")).toEqual([match]);
      const beside = store.getAdjacentSessions({ query: "pear", sessionId: match });
      expect(beside).toMatchObject({ outcome: "adjacent", position: 1, total: 1, previousId: null, nextId: null });
      expect(isProjectionCurrent(db, SESSION_TEXT)).toBe(false);
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
  });
});

describe("the order of the list", () => {
  it("holds for more Sessions of one minute than a page, forward and backward", () => {
    const { store, add, search, build } = world();
    const early = add("pear", { completedAt: "2026-03-02T10:19:59.999Z" });
    // Written out of order, two of them of the same instant: the later written comes first.
    const inMinute = [30, 5, 30, 59, 0, 5].map((second) => ({
      second,
      id: add("pear", { completedAt: `2026-03-02T10:20:${String(second).padStart(2, "0")}.000Z` }),
    }));
    const late = add("pear", { completedAt: "2026-03-02T10:21:00.000Z" });
    build();
    const wanted = [
      late,
      ...inMinute
        .map((session, at) => ({ ...session, at }))
        .sort((a, b) => b.second - a.second || b.at - a.at)
        .map(({ id }) => id),
      early,
    ];
    for (const pageSize of [1, 2, 3, 50]) expect(search("pear", {}, pageSize)).toEqual(wanted);
    const backward: string[] = [];
    for (let id: string | null = early; id;) {
      backward.push(id);
      const beside = store.getAdjacentSessions({ query: "pear", sessionId: id });
      if (beside.outcome !== "adjacent") throw new Error(beside.outcome);
      id = beside.previousId;
    }
    expect(backward).toEqual([...wanted].reverse());
  });
});

describe("the weeks the index is read by", () => {
  const WEEK = 7 * 24 * 60 * 60_000;
  /** A Session on each side of the edges of two weeks, one of them before 1970, saved out of order. */
  function edges() {
    const made = world();
    const instants = [-1_500, 2_900].flatMap((week) =>
      [-WEEK, -1, 0, 1, WEEK - 1, WEEK].map((offset) => week * WEEK + offset),
    );
    const saved = [...instants, instants[2]!].map((at, n) => ({ n, at, order: (n * 5) % 13 }));
    const ids = new Map<number, string>();
    for (const { n, at } of [...saved].sort((a, b) => a.order - b.order)) {
      ids.set(n, made.add("pear"));
      made.write(ids.get(n)!, "completed_at", new Date(at).toISOString());
    }
    made.build();
    const newest = [...saved].sort((a, b) => b.at - a.at || b.order - a.order);
    return { ...made, sessions: newest.map(({ n, at }) => ({ id: ids.get(n)!, at })) };
  }

  it("give the order of the list across their edges, before 1970 too", () => {
    const { db, search, sessions } = edges();
    for (const pageSize of [1, 2, 5, 50]) expect(search("pear", {}, pageSize)).toEqual(sessions.map(({ id }) => id));
    assertTextIndexMatchesFacts(db);
  });

  it("keep both ends of a range of completion times", () => {
    const { db, sessions } = edges();
    for (const from of sessions) {
      for (const before of sessions) {
        const completed = { from: new Date(from.at).toISOString(), before: new Date(before.at).toISOString() };
        const query: SessionTextQuery = {
          words: ["pear"],
          source: "sessions s",
          sourceIsNarrow: false,
          searched: "every",
          completed,
          filter: {
            clauses: ["s.completed_at >= ?", "s.completed_at < ?"],
            parameters: [completed.from, completed.before],
          },
          unsettled: textIndexState(db),
        };
        const found = runReadTransaction(db, () => sessionTextMatches(db, query).first(50));
        expect(found).toEqual(sessions.filter(({ at }) => at >= from.at && at < before.at).map(({ id }) => id));
      }
    }
  });

  it("end the first page's walk: older weeks are not passed", () => {
    const walk = (older: number) => {
      const { db, store, add, build } = world();
      for (let n = 0; n < 5; n += 1) add("pear");
      for (let n = 0; n < older; n += 1)
        add("pear", { completedAt: new Date(Date.parse(INSTANT) - (n + 2) * WEEK).toISOString() });
      build();
      return withReadProbe(db, () => store.listSessionsByCursor({ query: "pear" }, { limit: 3 })).totals;
    };
    const [many, few] = [walk(60), walk(10)];
    expect([many.rows, many.executions]).toEqual([few.rows, few.executions]);
    if (vmStepsAvailable()) expect(many.vmSteps).toBe(few.vmSteps);
  });
});

describe("the work of a search", () => {
  it("does not read the texts when the index is whole, and reads only those it lacks", () => {
    /** The steps one Session outside the index adds to a search among `count` others. */
    const added = (count: number): number => {
      const made = world();
      for (let n = 0; n < count; n += 1) made.add(`pear ${n}`);
      made.build();
      const whole = work(made, "pear");
      expect(readsTexts(whole.statements)).toBe(false);
      const late = made.add("pear late");
      made.build();
      made.passOver(late);
      const lacking = work(made, "pear");
      expect(readsTexts(lacking.statements)).toBe(true);
      return lacking.vmSteps - whole.vmSteps;
    };
    // Each match is looked up once more, among the Sessions outside; none of its text is read.
    const [many, few] = [added(60), added(10)];
    if (vmStepsAvailable()) expect((many - few) / 50).toBeLessThan(25);
  });

  it("costs no more than the texts for a short word that stands everywhere, and reads none for a rare one", () => {
    const made = world();
    for (let n = 0; n < 20; n += 1) made.add(`pear ${n}`, { summary: "，的".repeat(100) + (n === 7 ? "柿" : "") });
    const words = ["的", "，", "，的", "， 的"];
    const before = words.map((word) => work(made, word).vmSteps);
    made.build();
    const after = words.map((word) => work(made, word).vmSteps);
    // Asking how often a word occurs stops one past two places a Session, at a few steps each.
    if (vmStepsAvailable())
      for (const [n, word] of words.entries()) expect(after[n]! - before[n]!, word).toBeLessThan(2 * 2 * 20 * 15);
    expect(readsTexts(work(made, "柿").statements)).toBe(false);
  });

  it("reads no more rows for voided Sessions, and the answer and its continuation stay", () => {
    const made = world();
    const { store, add, search, build } = made;
    const kept = Array.from({ length: 7 }, (_, n) => add("pear", { completedAt: `2026-03-02T10:20:0${n}.000Z` }));
    build();
    const answer = search("pear");
    const before = work(made, "pear");
    const first = store.listSessionsByCursor({ query: "pear" }, { limit: 3 });
    if (first.outcome !== "sessions") throw new Error(first.outcome);
    // The same word in older and newer Sessions, in the same minute too, all voided.
    for (let n = 0; n < 300; n += 1) {
      const id = add("fig pear", { completedAt: n % 3 === 0 ? INSTANT : `2026-0${1 + (n % 5)}-11T00:00:00.000Z` });
      store.setSessionVoid({ sessionId: id, voided: true, reason: "x" });
    }
    build();
    expect(search("pear")).toEqual(answer);
    expect(answer).toEqual([...kept].reverse());
    const next = store.listSessionsByCursor({ query: "pear" }, { limit: 3, cursor: nextCursor(first.completeness)! });
    if (next.outcome !== "sessions") throw new Error(next.outcome);
    expect(next.items.map(({ id }) => id)).toEqual(answer.slice(3, 6));
    const after = work(made, "pear");
    expect(after.rows).toBe(before.rows);
    expect(readsTexts(after.statements)).toBe(false);
    // Each voided match is one entry of each index, passed twice: for the total and for the page.
    if (vmStepsAvailable()) expect((after.vmSteps - before.vmSteps) / 300).toBeLessThan(40);
  });
});

describe("the index and the substring test in one snapshot", () => {
  it("find the same Sessions for random words cut from the texts", () => {
    const { db, add, build } = world();
    const next = randomFrom(659);
    const pieces = ["timezone", "時區", "src/a.ts", "50%", "a_b", "caf\u00e9", "\u{1F333}", "\ufffd", "Zz", " "];
    const text = () => Array.from({ length: 6 }, () => pieces[next(pieces.length)]!).join("");
    const texts = Array.from({ length: 60 }, (_, n) => {
      const title = text().trim() || "blank";
      add(title, { completedAt: `2026-03-02T10:2${n % 4}:${10 + (n % 7)}.000Z` });
      return title.toLowerCase();
    });
    build();
    let matches = 0;
    runReadTransaction(db, () => {
      for (let asked = 0; asked < 400; asked += 1) {
        const words = Array.from({ length: 1 + next(2) }, () => {
          const from = [...texts[next(texts.length)]!];
          const start = next(from.length);
          return from.slice(start, start + 1 + next(6)).join("");
        }).filter((word) => word.trim() !== "");
        if (words.length === 0) continue;
        const query: SessionTextQuery = {
          words,
          source: "sessions s",
          sourceIsNarrow: false,
          searched: "every",
          completed: {},
          filter: { clauses: ["s.voided_at IS NULL"], parameters: [] },
          unsettled: textIndexState(db),
        };
        const found = sessionTextMatches(db, query).first(100);
        expect(found, JSON.stringify(words)).toEqual(new ScannedTextMatches(db, query).first(100));
        matches += found.length;
      }
    });
    expect(matches).toBeGreaterThan(400);
  });
});

describe("the build of the index", () => {
  /** The files as they are now, as a computer that lost its power would find them. */
  function crashed(directory: string): string {
    const copy = makeTemporaryDirectory("work-intelligence-crash-");
    directories.push(copy);
    for (const name of ["w.sqlite", "w.sqlite-wal"]) {
      if (existsSync(join(directory, name))) copyFileSync(join(directory, name), join(copy, name));
    }
    return copy;
  }

  it("upgrades a database of the schema before it, stopped in the middle of the build and opened again", () => {
    const before = world();
    const ids = Array.from({ length: 30 }, (_, n) => before.add(`pear ${n}`, { summary: "long text ".repeat(200) }));
    undoMigrationsAfter(before.db, 77);
    expect(before.db.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'session_text%'").all()).toEqual([]);
    before.store.close();
    opened.pop();
    const { db, search } = world(before.directory);
    expect(search("pear", {}, 50)).toHaveLength(30);
    slice(db, SESSION_TEXT, "walk", 10);
    // Changed in the middle: one Session the walk has passed, one it has not come to.
    db.prepare("UPDATE sessions SET title = 'plum' WHERE id IN (?, ?)").run(ids[0]!, ids[29]!);
    db.exec("PRAGMA cache_size = 1");
    let copy = "";
    const stopped = {
      ...SESSION_TEXT,
      onDifference: (...given: Parameters<NonNullable<typeof SESSION_TEXT.onDifference>>) => {
        SESSION_TEXT.onDifference!(...given);
        if (given[0].prepare("SELECT COUNT(*) AS n FROM session_texts").get()!.n === 15) {
          copy = crashed(before.directory);
        }
      },
    };
    runProjectionSlice(db, stopped, "walk", { maxEntities: 10 });
    expect(copy).not.toBe("");
    const after = world(copy);
    expect(after.db.prepare("SELECT COUNT(*) AS n FROM session_texts").get()!.n).toBe(10);
    expect(isProjectionCurrent(after.db, SESSION_TEXT)).toBe(false);
    expect(after.search("pear", {}, 50)).toHaveLength(28);
    after.build();
    assertTextIndexMatchesFacts(after.db);
    expect(after.search("plum", {}, 50).sort()).toEqual([ids[0]!, ids[29]!].sort());
  });
});
