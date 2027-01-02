// The breadth of a rule (#659): the share of the project's newest 200 live Sessions that list 1 to 20 files which changed
// a file it covers. Held to the plain answer: every file of every Session against every pattern, with nothing shared.
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_STORED_CHANGED_FILES_JSON_BYTES,
  createAppliesToBudget,
  setAppliesToBudgetProbe,
  type AppliesToBudget,
} from "../../packages/storage/src/applies-to-match.js";
import {
  breadthTouched,
  breadthWindowOf,
  isBroadAppliesTo,
  scanAppliesToBreadth,
  touchedInWindow,
  BreadthWindows,
} from "../../packages/storage/src/knowledge-breadth.js";
import { subjectOf } from "../../packages/storage/src/projector/knowledge-waiting.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { ReadScope } from "../../packages/storage/src/read-scope.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { fileKeyTruth } from "../helpers/file-key-truth.js";
import { referenceGlobMatches } from "../helpers/glob-reference.js";
import { WaitingHistory } from "../helpers/knowledge-waiting-world.js";
import { randomFrom } from "../helpers/random-text.js";
import { closeStore, openStore, type Opened } from "../helpers/session-paths-world.js";

const HISTORIES = Number(process.env.WI_BREADTH_HISTORIES ?? 40);
const FIRST = Number(process.env.WI_BREADTH_FIRST ?? 0);

interface Project {
  id: string;
  name: string;
  root_path: string;
}

function covers(pattern: string, path: string): boolean {
  if (/[*?]/.test(pattern)) return referenceGlobMatches(pattern, path);
  return `/${path}/`.includes(`/${pattern}/`) || (path !== "" && `/${pattern}`.endsWith(`/${path}`));
}

/** The files a stored list counts as: none when it is too long to load, `undefined` when it is no list of texts. */
function listed(text: string): string[] | undefined {
  if (Buffer.byteLength(text) > MAX_STORED_CHANGED_FILES_JSON_BYTES) return [];
  try {
    const files: unknown = JSON.parse(text);
    if (!Array.isArray(files)) return undefined;
    // A long list is no focused change, whatever it holds.
    return files.length > 20 || files.every((file) => typeof file === "string") ? files : undefined;
  } catch {
    return undefined;
  }
}

function truth(db: DatabaseSync, project: Project, rule: readonly string[]) {
  const context = { name: project.name, root: project.root_path };
  const patterns = rule.map((text) => fileKeyTruth(text, context)).filter(Boolean);
  if (patterns.length === 0) return { broad: false, unchecked: false };
  const rows = db
    .prepare(
      "SELECT completed_at, walk_seq, changed_files_json AS files FROM sessions WHERE project_id = ? AND voided_at IS NULL",
    )
    .all(project.id) as Array<{ completed_at: string; walk_seq: number; files: string }>;
  const focused = rows
    .map((row) => ({ ...row, files: listed(row.files) }))
    .filter(({ files }) => !files || (files.length >= 1 && files.length <= 20))
    .sort((a, b) =>
      a.completed_at === b.completed_at ? b.walk_seq - a.walk_seq : a.completed_at < b.completed_at ? 1 : -1,
    );
  const newest = focused.slice(0, 200);
  const window = newest.flatMap(({ files }) => (files ? [{ files }] : []));
  const unreadable = newest.length - window.length;
  if (window.length === 0) return { broad: false, unchecked: false };
  const touching = window.filter(({ files }) =>
    files.some((file) => patterns.some((pattern) => covers(pattern, fileKeyTruth(file, context)))),
  ).length;
  const broad = window.length >= 10 && touching / window.length > 0.15;
  return {
    breadth: {
      share: Math.round((touching / window.length) * 1000) / 1000,
      sessions: window.length,
      windowLimit: 200,
      ...(unreadable > 0 ? { unreadable } : {}),
      broad,
    },
    broad,
    unchecked: false,
  };
}

const opened: Opened[] = [];

afterEach(() => {
  for (const each of opened.splice(0)) closeStore(each);
});

/** A project whose Sessions are given as stored texts, the oldest first. */
function world() {
  const store = openStore();
  opened.push(store);
  const { db } = store;
  const { id } = store.store.addProject("Meadow", store.directory);
  store.store.updateProject(id, { status: "tracked" });
  const first = store.store.finalizeSession({
    projectRoot: store.directory,
    idempotencyKey: "first",
    title: "First",
    summary: "Synthetic.",
    changedFiles: [],
    completedAt: "2025-01-01T00:00:00.000Z",
  });
  expect(first.outcome).toBe("finalized");
  const source = db.prepare("SELECT * FROM sessions").get() as Record<string, string | number | null>;
  const columns = Object.keys(source).filter((column) => !/_seq$|^vv$/.test(column));
  const insert = db.prepare(
    `INSERT INTO sessions (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  );
  let serial = 0;
  const add = (list: readonly unknown[] | string, fields: Record<string, string> = {}) => {
    serial += 1;
    const row: typeof source = {
      ...source,
      id: `s${serial}`,
      idempotency_key: `s${serial}`,
      completed_at: new Date(Date.UTC(2026, 0, 1) + serial * 1000).toISOString(),
      changed_files_json: typeof list === "string" ? list : JSON.stringify(list),
      ...fields,
    };
    insert.run(...columns.map((column) => row[column]!));
  };
  const project = { id, name: "Meadow", root_path: store.directory };
  const windows = new BreadthWindows(db);
  const scan = (...rule: string[]) => {
    const answer = scanAppliesToBreadth(db, id, { name: project.name, rootPath: project.root_path }, rule, windows);
    expect(answer).toEqual(truth(db, project, rule));
    return (
      answer.breadth && { touching: Math.round(answer.breadth.share * answer.breadth.sessions), ...answer.breadth }
    );
  };
  return { ...store, project, add, scan };
}

describe("the Sessions a breadth is taken over", () => {
  it.each([9, 10, 199, 200, 201])("%i Sessions", (count) => {
    const { add, scan } = world();
    // The oldest one touches the rule, so a window one short or one long shows.
    for (let i = 0; i < count; i += 1) add([i === 0 || i % 5 === 1 ? "src/a.ts" : `docs/${i}.md`]);
    const sessions = Math.min(count, 200);
    expect(scan("src/**")).toEqual({
      touching: 1 + Math.ceil((count - 1) / 5) - (count > 200 ? 1 : 0),
      share: expect.any(Number),
      sessions,
      windowLimit: 200,
      broad: count >= 10,
    });
  });

  it.each([
    [20, 3, false],
    [20, 4, true],
    [200, 30, false],
    [200, 31, true],
    [199, 29, false],
    [199, 30, true],
  ])("of %i Sessions, %i touching is broad: %s", (sessions, touching, broad) => {
    const { add, scan } = world();
    for (let i = 0; i < sessions; i += 1) add([i < touching ? "src/a.ts" : "docs/a.md"]);
    expect(scan("src/a.ts")).toMatchObject({ touching, broad });
    expect(isBroadAppliesTo(touching, sessions)).toBe(broad);
  });

  it("leaves out voided Sessions, other projects', and lists of no file or more than 20", () => {
    const { store, directory, add, scan } = world();
    const other = store.addProject("Orchard", `${directory}/orchard`);
    const many = (count: number) => Array.from({ length: count }, (_, i) => `src/${i}.ts`);
    add(many(20));
    add(many(21));
    add([]);
    add(["src/a.ts"], { voided_at: "2026-01-02T00:00:00.000Z" });
    add(["src/a.ts"], { project_id: other.id });
    add(["docs/a.md"]);
    expect(scan("src")).toMatchObject({ touching: 1, sessions: 2 });
  });

  it("counts the entries of a list as they are stored: twice the same, of another kind, or not a list", () => {
    const { add, scan } = world();
    add(["src/a.ts", "src/a.ts", "SRC/A.ts"]);
    add(Array.from({ length: 21 }, () => "src/a.ts"));
    add([7, null, "src/a.ts"]);
    add([7]);
    add([...Array.from({ length: 20 }, (_, i) => i), "src/a.ts"]);
    for (const text of ["null", "{}", '{"a":"src/a.ts"}', "[", "not json", '"src/a.ts"']) add(text);
    add(JSON.stringify(["src/a.ts", "x".repeat(MAX_STORED_CHANGED_FILES_JSON_BYTES)]));
    expect(scan("src/a.ts")).toMatchObject({ touching: 1, sessions: 1, unreadable: 8 });
  });

  it("gives a list nobody can read its place in the window, and never an answer about it", () => {
    const { add, scan } = world();
    add(["src/a.ts"]);
    for (let i = 0; i < 198; i += 1) add(["docs/a.md"]);
    expect(scan("src/a.ts")).not.toHaveProperty("unreadable");
    add("[");
    expect(scan("src/a.ts")).toMatchObject({ touching: 1, sessions: 199, unreadable: 1 });
    add("[");
    expect(scan("src/a.ts")).toMatchObject({ touching: 0, sessions: 198, unreadable: 2 });
  });

  it("orders by the time, then by the order of arrival", () => {
    const { add, scan } = world();
    const at = { completed_at: "2026-06-01T00:00:00.000Z" };
    for (let i = 0; i < 201; i += 1) add([i === 0 ? "src/first.ts" : i === 200 ? "src/last.ts" : "docs/a.md"], at);
    expect(scan("src/first.ts")).toMatchObject({ touching: 0, sessions: 200 });
    expect(scan("src/last.ts")).toMatchObject({ touching: 1 });
  });

  it("is taken anew after every write, also by another connection", () => {
    const { store, db, directory, add, scan } = world();
    for (let i = 0; i < 10; i += 1) add(["docs/a.md"]);
    expect(scan("src")).toMatchObject({ touching: 0, sessions: 10 });
    add(["src/a.ts"]);
    expect(scan("src")).toMatchObject({ touching: 1, sessions: 11 });
    store.setSessionVoid({ sessionId: "s11", voided: true, reason: "x" });
    expect(scan("src")).toMatchObject({ touching: 0, sessions: 10 });
    const other = new DatabaseSync(`${directory}/w.sqlite`);
    other.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = 's1'").run('["src/a.ts"]');
    other.close();
    expect(scan("src")).toMatchObject({ touching: 1, sessions: 10 });
    db.exec("DELETE FROM sessions WHERE id = 's1'");
    expect(scan("src")).toMatchObject({ touching: 0, sessions: 9 });
  });
});

describe("the files a rule covers there", () => {
  // Each list is of one Session, and the rule covers one of its files; each spelling hides the anchor in its own way.
  it.each<[rule: string, list: readonly string[]]>([
    ["src/a.ts", ["SRC\\A.ts"]],
    ["src/a.ts", ["./src//a.ts/"]],
    ["src/a.ts", ["Meadow/src/a.ts:12"]],
    ["src/a.ts", ["src/a.ts#L3-L9"]],
    ["src/a.ts", [" src/a.ts "]],
    ["Meadow/src", ["src/a.ts"]],
    ["caf\u00e9", ["CAFE\u0301/a.ts"]],
    ["cafe\u0301/*.ts", ["caf\u00e9/a.ts"]],
    ["\u03c3\u03b1\u03c2", ["\u03a3\u0391\u03a3/a.ts"]],
    ["\u01f0.ts", ["x/J\u030c.ts"]],
    ["\u212b.ts", ["\u00e5.ts"]],
    ['say "hi".ts', ['src/say "hi".ts']],
    ["tab\there.ts", ["src/tab\there.ts"]],
    ["*", ["a.ts"]],
    ["s?c/**", ["src/a.ts"]],
    ["src/lib/a.ts", ["a.ts"]],
    ["b.ts", ["a.ts", "a,b.ts", "x/b.ts"]],
  ])("%j covers one of %j", (rule, list) => {
    const { add, scan } = world();
    add(list);
    add(["other/thing.md"]);
    // The rule `*` covers a file of the root only.
    expect(scan(rule)).toMatchObject({ touching: 1, sessions: 2 });
  });

  it("never counts a file that only holds the anchor", () => {
    const { add, scan } = world();
    add(["src/a.tsx", "xsrc/a.ts", "src-old/a.ts", "a.ts.map"]);
    add(['x","src/a.ts', "docs/src"]);
    expect(scan("src/a.ts")).toMatchObject({ touching: 0, sessions: 2 });
    expect(scan("src/*.ts")).toMatchObject({ touching: 0, sessions: 2 });
  });

  it("counts a Session once, whichever of the rule's patterns and of its files meet", () => {
    const { add, scan } = world();
    add(["src/a.ts", "src/b.ts", "docs/a.md"]);
    add(["docs/a.md"]);
    add(["lib/a.ts"]);
    expect(scan("src/**", "src/a.ts", "docs")).toMatchObject({ touching: 2, sessions: 3 });
  });

  it("is the same for one rule and for many at once, by text and by segment", () => {
    const { db, project, add } = world();
    const next = randomFrom(3);
    const names = ["src", "lib", "a.ts", "b.ts", "caf\u00e9", "CAFE\u0301", "x\\y", "docs", "Meadow"];
    const path = () => Array.from({ length: 1 + next(4) }, () => names[next(names.length)]!).join("/");
    for (let i = 0; i < 60; i += 1) add(Array.from({ length: next(5) }, path));
    const context = { name: project.name, rootPath: project.root_path };
    // More anchors than are searched for one by one.
    const rules = Array.from({ length: 120 }, (_, i) => [i % 3 === 0 ? `${path()}/**` : path(), `only-${i}/x${i}.ts`]);
    const subjects = rules.map((rule, i) => ({ ...subjectOf(context, rule), id: `r${i}` }));
    for (const size of [1, 7, 40, 120]) {
      const window = breadthWindowOf(db, project.id, context, createAppliesToBudget())!;
      for (let from = 0; from < subjects.length; from += size) {
        const part = subjects.slice(from, from + size);
        const touched = touchedInWindow(window, part, createAppliesToBudget())!;
        for (const { id } of part) {
          const { breadth } = truth(db, project, rules[Number(id.slice(1))]!);
          expect(Math.round((touched.get(id)! / window.sessions) * 1000) / 1000, id).toBe(breadth!.share);
        }
      }
    }
  });

  it("gives no count when the budget ends at any point", () => {
    const { db, project, add } = world();
    for (let i = 0; i < 12; i += 1) add([`src/${i}.ts`, "docs/a.md"]);
    const context = { name: project.name, rootPath: project.root_path };
    const subject = subjectOf(context, ["src/**", "docs"]);
    const full = createAppliesToBudget();
    expect(touchedInWindow(breadthWindowOf(db, project.id, context, full)!, [subject], full)!.get(subject.id)).toBe(12);
    for (let limit = 0; limit < full.units; limit += 1) {
      const budget = createAppliesToBudget(limit);
      const window = breadthWindowOf(db, project.id, context, budget);
      expect(window && touchedInWindow(window, [subject], budget), `limit ${limit}`).toBeUndefined();
    }
  });
});

describe("a window kept for the next read", () => {
  it("is of one project, one name and one root", () => {
    const { store, db, directory, project, add } = world();
    const other = store.addProject("Orchard", `${directory}/orchard`);
    add(["Meadow/x.ts"]);
    add([`${directory}/src/x.ts`]);
    add(["docs/a.md"]);
    add(["docs/a.md"], { project_id: other.id });
    const windows = new BreadthWindows(db);
    // `x.*` covers a file of the root only, and which file that is follows from the name and the root.
    const shareOf = (id: string, name: string, rootPath: string) =>
      scanAppliesToBreadth(db, id, { name, rootPath }, ["x.*"], windows).breadth!.share;
    const root = project.root_path;
    expect(shareOf(project.id, "Lake", root)).toBe(0);
    expect(shareOf(project.id, "Meadow", root)).toBe(0.333);
    expect(shareOf(project.id, "Meadow", `${root}/src`)).toBe(0.667);
    expect(shareOf(other.id, "Meadow", root)).toBe(0);
  });

  it("is shared by the reads of one call in a write transaction, and by nothing after it", () => {
    const { db, project, add } = world();
    const scope = new ReadScope();
    const windows = new BreadthWindows(db, scope);
    const context = { name: project.name, rootPath: project.root_path };
    const sessions = () => scanAppliesToBreadth(db, project.id, context, ["a.ts"], windows).breadth?.sessions;
    const windowsRead = (read: () => unknown) =>
      [...withReadProbe(db, read).totals.bySql]
        .filter(([sql]) => sql.startsWith("SELECT changed_files_json FROM"))
        .reduce((sum, [, { executions }]) => sum + executions, 0);
    add(["a.ts"]);
    const twice = () => runImmediateTransaction(db, () => [sessions(), sessions()]);
    expect(windowsRead(() => scope.run(twice))).toBe(1);
    expect(windowsRead(twice)).toBe(2);
    scope.run(() => {
      expect(sessions()).toBe(1);
      add(["b.ts"]);
      expect(sessions()).toBe(2);
    });
    add(["c.ts"]);
    expect(scope.run(twice)).toEqual([3, 3]);
  });

  it("gives a count exactly where a read that starts anew gives it, whatever the budget and the reads before", () => {
    const { db, project, add } = world();
    const next = randomFrom(11);
    const names = ["src", "lib", "a.ts", "b.ts", "docs", "Meadow", "x"];
    const path = () => Array.from({ length: 1 + next(3) }, () => names[next(names.length)]!).join("/");
    for (let i = 0; i < 12; i += 1) add(Array.from({ length: 1 + next(4) }, path));
    const context = { name: project.name, rootPath: project.root_path };
    const answers = { counted: 0, none: 0, anew: 0 };
    for (let walk = 0; walk < 400; walk += 1) {
      const limit = 20 + next(4_000);
      const windows = new BreadthWindows(db);
      for (let read = 0; read < 6; read += 1) {
        // Anchors are searched for one by one up to 30, and by segment above; the reads ask for some of the same ones.
        const size = [1, 2, 4, 20, 45][next(5)]!;
        const first = next(30);
        const subjects = Array.from({ length: size }, (_, i) => ({
          ...subjectOf(context, size < 20 ? [path(), `${path()}/**`] : [`only-${first + i}.ts`]),
          id: `r${i}`,
        }));
        // The process keeps compiled patterns, which every later read is charged less for: so compile them all first.
        breadthTouched(new BreadthWindows(db), db, project.id, subjects);
        const budgets: AppliesToBudget[] = [];
        setAppliesToBudgetProbe(budgets);
        const kept = breadthTouched(windows, db, project.id, subjects, limit);
        setAppliesToBudgetProbe(undefined);
        const cold = breadthTouched(new BreadthWindows(db), db, project.id, subjects, limit);
        expect(kept?.touched, `walk ${walk}, read ${read}`).toEqual(cold?.touched);
        if (kept) answers.counted += 1;
        else answers.none += 1;
        if (kept && budgets.some(({ exhausted }) => exhausted)) answers.anew += 1;
      }
    }
    for (const count of Object.values(answers)) expect(count, JSON.stringify(answers)).toBeGreaterThan(100);
  });
});

describe("over random histories", () => {
  it("is what every file against every pattern gives, whatever the path index holds", { timeout: 600_000 }, () => {
    const rules = ["src/**", "a.ts", "src/*.ts", "docs", "cafe\u0301", "**/a.ts", "none/**", "wide", "**/*.md", "*"];
    let compared = 0;
    let touched = 0;
    for (let seed = FIRST; seed < FIRST + HISTORIES; seed += 1) {
      const next = randomFrom(seed);
      const windows = new WeakMap<DatabaseSync, BreadthWindows>();
      const history = new WaitingHistory(seed, undefined, ({ db }) => {
        if (!windows.has(db)) windows.set(db, new BreadthWindows(db));
        for (const project of db.prepare("SELECT id, name, root_path FROM projects").all() as unknown as Project[]) {
          const rule = [rules[next(rules.length)]!, rules[next(rules.length)]!];
          const answer = scanAppliesToBreadth(
            db,
            project.id,
            { name: project.name, rootPath: project.root_path },
            rule,
            windows.get(db),
          );
          expect(answer, `history ${seed}`).toEqual(truth(db, project, rule));
          compared += 1;
          if (answer.breadth?.share) touched += 1;
        }
      });
      try {
        history.run(20);
      } finally {
        history.close();
      }
    }
    expect(compared).toBeGreaterThan(HISTORIES);
    expect(touched).toBeGreaterThan(HISTORIES / 2);
  });
});
