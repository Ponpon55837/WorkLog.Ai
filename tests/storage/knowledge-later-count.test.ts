// How many later Sessions a record has, counted from the index alone, against the list that reads each of them (#659).
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { countLaterSessions, shownChanges } from "../../packages/storage/src/knowledge-staleness.js";
import {
  matchedPaths,
  PATTERN_ROW_SQL,
  PROJECT_OF_ROW,
  toSubject,
  type PatternRow,
  type Subject,
} from "../../packages/storage/src/projector/knowledge-waiting.js";
import type { PathHash } from "../../packages/storage/src/projector/path-hash.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WaitingHistory } from "../helpers/knowledge-waiting-world.js";
import { all } from "../helpers/projector-toy.js";
import { capture, planFacts } from "../helpers/query-plan.js";
import { closeStore, openStore, settle, type Opened } from "../helpers/session-paths-world.js";

const HISTORIES = Number(process.env.COUNT_HISTORIES ?? 8);
const FIRST = Number(process.env.COUNT_FIRST ?? 0);

/** The hashes that exist: few, so that paths share them, or all. */
const hashes = vi.hoisted(() => ({ count: Infinity }));
vi.mock("../../packages/storage/src/projector/path-hash.js", async (original) => {
  const { pathHash } = await original<{ pathHash: PathHash }>();
  const few: PathHash = (projectId, text) => pathHash(projectId, text) % hashes.count;
  return { pathHash: few };
});

const opened: Opened[] = [];
// Every record is made before the Sessions, which complete in 2031.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) }));
afterEach(() => {
  hashes.count = Infinity;
  opened.splice(0).forEach(closeStore);
  vi.useRealTimers();
});

function subjectsIn(db: DatabaseSync): Subject[] {
  const rows = all(db, `SELECT ${PATTERN_ROW_SQL} FROM knowledge_waiting AS w ${PROJECT_OF_ROW} ORDER BY w.walk_seq`);
  return (rows as unknown as PatternRow[]).map(toSubject);
}

/** What the list of a record says of it, in the form of the count; undefined for a record that is not stale. */
function listed(db: DatabaseSync, id: string) {
  const later = shownChanges(db, [id], 1).get(id);
  return later && { sessions: later.changes.length, direct: later.direct };
}

/** Every path the subject matches after its baseline, by the statement that leaves some out or by the one that does not. */
function walked(db: DatabaseSync, subject: Subject, since?: number) {
  const paths = matchedPaths(db, [subject], ({ baseline }, bound) => bound > baseline, since);
  return [...paths].map(({ key, path }) => ({ key, path }));
}

/** Counts of both kinds for every record, equal to the lists; how many were compared, and how many had something to tell. */
function compare(db: DatabaseSync, seen: Record<string, number>): void {
  for (const subject of subjectsIn(db)) {
    const list = listed(db, subject.id);
    expect(countLaterSessions(db, subject.id), JSON.stringify(subject.patterns)).toEqual(list);
    if (subject.patterns.length > 0)
      expect(walked(db, subject, subject.baseline), subject.patterns.join()).toEqual(walked(db, subject));
    seen.compared = (seen.compared ?? 0) + 1;
    if (!list) continue;
    seen.stale = (seen.stale ?? 0) + 1;
    if (list.sessions > 1) seen.several = (seen.several ?? 0) + 1;
    if (list.direct! > 0 && list.direct! < list.sessions) seen.mixed = (seen.mixed ?? 0) + 1;
  }
}

/**
 * The same with texts that name a few files, each record judged from before every Session and from the very time of
 * some, as if a change were known after it: taken back before the history goes on.
 */
function compareFromEarlier(db: DatabaseSync, seen: Record<string, number>): void {
  compare(db, seen);
  const [second] = all<{ at: number }>(
    db,
    "SELECT DISTINCT completed_at AS at FROM session_paths ORDER BY 1 LIMIT 1, 1",
  );
  db.exec("BEGIN");
  try {
    db.prepare("UPDATE knowledge SET body = ?").run("See src/b.ts, a.ts and docs/x.md.");
    const judge = db.prepare("UPDATE knowledge_waiting SET baseline_at = ?, latest_at = ?, latest_walk_seq = 0");
    for (const baseline of [0, second?.at ?? 0]) {
      judge.run(baseline, Number.MAX_SAFE_INTEGER);
      compare(db, seen);
    }
  } finally {
    db.exec("ROLLBACK");
  }
}

/** Park and Miller: the same choices for the same seed. */
function random(seed: number): (n: number) => number {
  let state = (Math.imul(seed + 1, 2_654_435_761) >>> 0) % 2_147_483_647 || 1;
  return (n) => (state = Number((BigInt(state) * 48_271n) % 2_147_483_647n)) % n;
}

const FILES = ["src/a.ts", "src/b.ts", "SRC/A.ts", "src/lib/a.ts", "lib/b.ts", "docs/x.md", "a.ts", "caf\u00e9/c.ts"];
const PATTERNS = [
  "src/a.ts",
  "a.ts",
  "src",
  "lib",
  "**",
  "*.ts",
  "src/**",
  "**/a.ts",
  "docs/*.md",
  "cafe\u0301",
  "none",
];

/** Two projects with the same paths, their Sessions at few instants, some broad, voided or moved, some a record's own. */
function crowd({ store, db, directory }: Opened, seed: number): void {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[next(list.length)]!;
  const instant = () => new Date(Date.UTC(2031, 0, 1) + next(5) * 1000).toISOString();
  const roots = ["left", "right"].map((name) => {
    const root = join(directory, name);
    mkdirSync(root);
    store.updateProject(store.addProject(name, root).id, { status: "tracked" });
    return root;
  });
  const sessions = Array.from({ length: 14 }, (_, n) => {
    const root = pick(roots);
    const wide = next(6) === 0 ? 20 : 0;
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s${n}`,
      title: "S",
      summary: "S.",
      changedFiles: [
        ...Array.from({ length: 1 + next(4) }, () => pick(["", "", `${root}/`]) + pick(FILES)),
        ...Array.from({ length: wide }, (_, i) => `wide/${i}.ts`),
      ],
      completedAt: instant(),
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return { id: saved.session.id, root };
  });
  for (let n = 0; n < 8; n += 1) {
    const own = pick(sessions);
    const saved = store.recordKnowledge(
      {
        projectRoot: own.root,
        idempotencyKey: `r${n}`,
        kind: "gotcha",
        title: `R${n}`,
        body: "R.",
        appliesTo: Array.from({ length: 1 + next(2) }, () => pick(PATTERNS)),
        ...(next(2) ? { sessionId: own.id } : {}),
      },
      "agent",
    );
    if (saved.outcome !== "knowledge_recorded") throw new Error(saved.outcome);
  }
  settle(db, SESSION_PATHS);
  for (const { id } of sessions) {
    if (next(6) === 0) store.setSessionVoid({ sessionId: id, voided: true, reason: "x" });
    else if (next(4) === 0) store.updateSessionMetadata({ sessionId: id, completedAt: instant() });
  }
}

function report(kind: string, hashCount: number, seen: Record<string, number>): void {
  if (process.env.COUNT_LOG)
    appendFileSync(
      process.env.COUNT_LOG,
      `${JSON.stringify({ kind, hashes: String(hashCount), FIRST, HISTORIES, ...seen })}\n`,
    );
}

function world() {
  const o = openStore();
  opened.push(o);
  const root = join(o.directory, "app");
  mkdirSync(root);
  const { id } = o.store.addProject("app", root);
  o.store.updateProject(id, { status: "tracked" });
  let count = 0;
  const at = (second: number) => new Date(Date.UTC(2031, 0, 1) + second * 1000).toISOString();
  return {
    ...o,
    root,
    at,
    session(second: number, files: string[]): string {
      const saved = o.store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `s${(count += 1)}`,
        title: "S",
        summary: "S.",
        changedFiles: files,
        completedAt: at(second),
      });
      if (saved.outcome !== "finalized") throw new Error(saved.outcome);
      return saved.session.id;
    },
    rule(appliesTo: string[], body = "R.", sessionId?: string): string {
      const saved = o.store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `r${(count += 1)}`,
          kind: "gotcha",
          title: `R${count}`,
          body,
          appliesTo,
          ...(sessionId ? { sessionId } : {}),
        },
        "agent",
      );
      if (saved.outcome !== "knowledge_recorded") throw new Error(saved.outcome);
      return saved.knowledge.id;
    },
    /** What the record's count says, once it is what its list says. */
    counted(rule: string) {
      settle(o.db, SESSION_PATHS);
      const count = countLaterSessions(o.db, rule);
      expect(count).toEqual(listed(o.db, rule));
      return count;
    },
  };
}

describe("the later Sessions of a record, counted", () => {
  describe.each([
    ["of their own", Infinity],
    ["they share", 5],
  ])("are as many as listed, the paths under hashes %s,", (_, count) => {
    it("in random histories of every writer", { timeout: 1_200_000 }, () => {
      const seen: Record<string, number> = {};
      for (let seed = FIRST; seed < FIRST + HISTORIES; seed += 1) {
        hashes.count = count;
        const history = new WaitingHistory(seed, SESSION_PATHS, ({ db }) => compareFromEarlier(db, seen));
        try {
          history.run(25);
        } catch (error) {
          throw new Error(`seed ${seed}: ${(error as Error).message}`, { cause: error });
        } finally {
          history.close();
        }
      }
      report("histories", count, seen);
      expect(seen.stale).toBeGreaterThan(HISTORIES);
    });

    it("where many Sessions changed the same few files", { timeout: 1_200_000 }, () => {
      const seen: Record<string, number> = {};
      for (let seed = FIRST; seed < FIRST + HISTORIES; seed += 1) {
        hashes.count = count;
        const o = openStore();
        try {
          crowd(o, seed);
          settle(o.db, SESSION_PATHS);
          compareFromEarlier(o.db, seen);
        } catch (error) {
          throw new Error(`seed ${seed}: ${(error as Error).message}`, { cause: error });
        } finally {
          closeStore(o);
        }
      }
      report("crowds", count, seen);
      for (const kind of ["stale", "several", "mixed"]) expect(seen[kind], kind).toBeGreaterThan(HISTORIES);
    });
  });

  it("are each counted once, whatever the paths of it that match and the statements that read them", () => {
    const w = world();
    const wide = w.rule(["src/wide/**"], "About src/wide/3.ts and src/wide/700.ts.");
    const file = (n: number) => `src/wide/${n % 1_001}.ts`;
    // 7 and 1,001 have no common factor, so the 60 Sessions meet every path, and each reaches over all the batches.
    for (let s = 0; s < 60; s += 1)
      w.session(
        s,
        Array.from({ length: 20 }, (_, i) => file(7 * (20 * s + i) + 300 * i)),
      );
    expect(w.counted(wide)!.sessions).toBe(60);
    const direct = all<{ files: string }>(w.db, "SELECT changed_files_json AS files FROM sessions").filter(
      ({ files }) => /"src\/wide\/(3|700)\.ts"/.test(files),
    );
    expect(w.counted(wide)!.direct).toBe(direct.length);
  });

  it("leave out the record's own Session, one at the very time of its baseline and the voided", () => {
    const w = world();
    const own = w.session(9, ["src/a.ts", "src/own.ts"]);
    const rule = w.rule(["src/**"], "About own.ts.", own);
    expect(w.counted(rule)).toBeUndefined();
    w.db.prepare("UPDATE knowledge SET created_at = ? WHERE id = ?").run(w.at(3), rule);
    w.session(3, ["src/a.ts"]);
    expect(w.counted(rule)).toBeUndefined();
    const later = w.session(4, ["src/b.ts"]);
    // `lib/own.ts` is the one path of that name only while the own Session's is left out.
    w.session(5, ["src/lib/own.ts"]);
    expect(w.counted(rule)).toEqual({ sessions: 2, direct: 1 });
    w.store.setSessionVoid({ sessionId: later, voided: true, reason: "x" });
    expect(w.counted(rule)).toEqual({ sessions: 1, direct: 1 });
    w.store.updateSessionMetadata({ sessionId: later, completedAt: w.at(2) });
    w.store.setSessionVoid({ sessionId: later, voided: false, reason: "x" });
    expect(w.counted(rule)).toEqual({ sessions: 1, direct: 1 });
  });

  it("are those of the record's project and path, where every path has one hash", () => {
    hashes.count = 1;
    const w = world();
    const rule = w.rule(["src/a.ts"]);
    const other = join(w.directory, "other");
    mkdirSync(other);
    w.store.updateProject(w.store.addProject("other", other).id, { status: "tracked" });
    w.session(1, ["src/a.ts"]);
    w.session(2, ["src/b.ts"]);
    for (const [index, projectRoot] of [other, other, other].entries())
      w.store.finalizeSession({
        projectRoot,
        idempotencyKey: `o${index}`,
        title: "S",
        summary: "S.",
        changedFiles: ["src/a.ts"],
        completedAt: w.at(3),
      });
    expect(w.counted(rule)).toEqual({ sessions: 1, direct: 1 });
  });

  it("take in both spellings of one file and nothing of a broad Session", () => {
    const w = world();
    const rule = w.rule(["src/caf\u00e9/a.ts"]);
    w.session(1, ["src/caf\u00e9/a.ts"]);
    w.session(2, ["SRC/CAFE\u0301/A.ts", "src/cafe\u0301/a.ts"]);
    w.session(3, ["src/caf\u00e9/a.ts", ...Array.from({ length: 20 }, (_, i) => `w/${i}.ts`)]);
    expect(w.counted(rule)).toEqual({ sessions: 2, direct: 2 });
  });
});

describe("the paths passed over before they are compared", () => {
  it("are none that a pattern matches, however a path or a pattern is spelled", () => {
    const w = world();
    const files = ["src/a.ts", "src/lib/b.ts", "a.ts", "docs/caf\u00e9/x.md", "\u6587/x.ts", "\u01f0/\u03c3\u03c2.ts"];
    const spell: Array<(path: string) => string> = [
      (path) => path,
      (path) => `  ${path}`,
      (path) => `${path} `,
      (path) => `${path}#L10`,
      (path) => `${path}:12`,
      (path) => `${path}:12:3`,
      (path) => `${w.root}/${path}`,
      (path) => `APP/${path}`,
      (path) => ` ./app/${path}#L10-L20`,
      (path) => path.toUpperCase().normalize("NFD"),
      (path) => path.replaceAll("/", "\\"),
    ];
    const rules = [
      ...files,
      "src",
      "lib",
      "**",
      "*.ts",
      "src/*.ts",
      "**/x.*",
      "none/src/a.ts",
      "docs/CAFE\u0301/**",
      "\u6587",
      "none",
    ];
    const stored = files.flatMap((file) => spell.map((each) => each(file)));
    const sessions = Array.from({ length: Math.ceil(stored.length / 20) }, (_, s) => w.session(s, ["seed.ts"]));
    // Straight into the facts, as the rules below: an import holds such spellings, a write takes them apart or refuses.
    const write = w.db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?");
    sessions.forEach((id, s) => write.run(JSON.stringify(stored.slice(20 * s, 20 * s + 20)), id));
    const patterns = w.db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?");
    for (const rule of rules) for (const each of spell) patterns.run(JSON.stringify([each(rule)]), w.rule(["none"]));
    w.rule(["src/a.ts", "**"]);
    w.rule(["src/a.ts", "docs/**"]);
    settle(w.db, SESSION_PATHS);
    let matched = 0;
    for (const subject of subjectsIn(w.db)) {
      const found = walked(w.db, subject, subject.baseline);
      expect(found, subject.patterns.join()).toEqual(walked(w.db, subject));
      matched += found.length;
    }
    expect(matched).toBeGreaterThan(1_000);
  });

  it("are not read when they changed before the baseline, and are left to SQL when they changed after it", () => {
    const w = world();
    const rule = w.rule(["src/a.ts"]);
    for (let s = 0; s < 10; s += 1) w.session(s, [`lib/${s}.ts`, "src/a.ts"]);
    settle(w.db, SESSION_PATHS);
    const [walk] = capture(w.db, /idx_path_stats_newest/, () => void countLaterSessions(w.db, rule));
    expect(planFacts(w.db, walk!).ranges).toEqual([
      { table: "p", index: "idx_path_stats_newest", columns: ["project", "last_changed_at"] },
    ]);
    const { totals } = withReadProbe(w.db, () => countLaterSessions(w.db, rule));
    const rows = [...totals.bySql]
      .filter(([sql]) => sql.includes("idx_path_stats_newest"))
      .map(([, each]) => each.rows);
    expect(rows).toEqual([1]);
  });
});

describe("the cost of the count", () => {
  const stepsOf = (db: DatabaseSync, rule: string) =>
    withReadProbe(db, () => countLaterSessions(db, rule)).totals.vmSteps;

  /** As many Sessions more that changed the file of `like`, one after the other from `at` on, as the projection holds them. */
  function manyMore(db: DatabaseSync, like: string, count: number, at: string): void {
    const more = db.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?)
       INSERT INTO session_paths (id, project, path_exact, folded_key, key_hash, completed_at, key_head, changed, broad,
         confirmed, status)
       SELECT (SELECT MAX(id) >> 16 FROM session_paths) + n.i << 16, sp.project, sp.path_exact, sp.folded_key, sp.key_hash,
         ? + n.i, sp.key_head, sp.changed, sp.broad, sp.confirmed, sp.status
       FROM n CROSS JOIN session_paths AS sp WHERE sp.path_exact = ? AND sp.session_walk_seq = (
         SELECT MIN(first.session_walk_seq) FROM session_paths AS first WHERE first.path_exact = sp.path_exact)`,
    );
    expect(more.run(count, Date.parse(at), like).changes).toBe(count);
    db.prepare("UPDATE path_stats SET session_count = session_count + ? WHERE path_key = ?").run(count, like);
  }

  it.each([
    ["of their own", Infinity],
    ["they share", 1],
  ])("does not follow the history before the baseline, the paths under hashes %s", (_, count) => {
    hashes.count = count;
    const w = world();
    const rule = w.rule(["src/**"], "About src/a.ts.");
    w.db.prepare("UPDATE knowledge SET created_at = ? WHERE id = ?").run(w.at(1_000), rule);
    w.session(0, ["src/a.ts"]);
    w.session(1_001, ["src/a.ts", "src/b.ts"]);
    w.session(1_002, ["src/b.ts", "lib/c.ts"]);
    const expected = w.counted(rule);
    expect(expected).toEqual({ sessions: 2, direct: 1 });
    const alone = stepsOf(w.db, rule);
    if (vmStepsAvailable()) expect(alone).toBeGreaterThan(0);
    for (const more of [10, 990, 99_000]) {
      manyMore(w.db, "src/a.ts", more, w.at(1));
      expect(countLaterSessions(w.db, rule)).toEqual(expected);
      if (vmStepsAvailable()) expect(stepsOf(w.db, rule), `${more} more`).toBe(alone);
    }
  });

  it("reads the rows of a path from the baseline on, whatever the Node", () => {
    const w = world();
    const rule = w.rule(["src/**"], "About src/a.ts.");
    w.session(1, ["src/a.ts", "src/b.ts"]);
    w.counted(rule);
    const reads = capture(w.db, /session_paths/, () => void countLaterSessions(w.db, rule));
    expect(reads.map((read) => planFacts(w.db, read).ranges)).toEqual([
      [{ table: "sp", index: "idx_session_paths_key", columns: ["key_hash", "counted", "completed_at"] }],
    ]);
  });

  it("is as much for each Session since the baseline, and hands over one row a path", () => {
    const w = world();
    const rule = w.rule(["src/**"], "About src/a.ts.");
    w.session(1, ["src/a.ts"]);
    w.counted(rule);
    const measured = [1_000, 1_000, 1_000].map((more, index) => {
      manyMore(w.db, "src/a.ts", more, w.at(10 * (index + 1)));
      const { value, totals } = withReadProbe(w.db, () => countLaterSessions(w.db, rule));
      expect(value).toEqual({ sessions: 1_000 * (index + 1) + 1, direct: 1_000 * (index + 1) + 1 });
      const rows = [...totals.bySql].filter(([sql]) => sql.includes("idx_session_paths_key"));
      expect(rows.map(([, { rows: handed }]) => handed)).toEqual([1]);
      return totals.vmSteps;
    });
    if (vmStepsAvailable()) expect(measured[2]! - measured[1]!).toBe(measured[1]! - measured[0]!);
  });
});
