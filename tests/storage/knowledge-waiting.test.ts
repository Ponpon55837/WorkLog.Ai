import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  MAX_STORED_APPLIES_TO_JSON_BYTES,
  setAppliesToWorkCounter,
} from "../../packages/storage/src/applies-to-match.js";
import {
  projectionStanding,
  resetProjection,
  type ProjectionRead,
} from "../../packages/storage/src/projector/projector.js";
import { APPLIES_TO_PATHS, CHANGED_PATHS, SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { broadChangesSince, laterSessions, newestChanges } from "../../packages/storage/src/knowledge-staleness.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";
import { all } from "../helpers/projector-toy.js";
import { checkRebuilt, checkWaiting, waitingHeld, WaitingHistory } from "../helpers/knowledge-waiting-world.js";
import { setProjectRoot } from "../helpers/project-rows.js";

const HISTORIES = Number(process.env.WAITING_HISTORIES ?? 40);
const FIRST = Number(process.env.WAITING_FIRST ?? 0);

describe("what a Knowledge waits for", () => {
  it("equals the truth found Session by Session, in random histories", { timeout: 600_000 }, () => {
    const counts: Record<string, number> = {};
    let checks = 0;
    for (let seed = FIRST; seed < FIRST + HISTORIES; seed += 1) {
      const history = new WaitingHistory(seed);
      try {
        history.run(25);
      } catch (error) {
        throw new Error(`seed ${seed}: ${(error as Error).message}`, { cause: error });
      } finally {
        history.close();
      }
      checks += history.checks;
      for (const [kind, n] of Object.entries(history.counts)) counts[kind] = (counts[kind] ?? 0) + n;
    }
    if (process.env.WAITING_LOG)
      appendFileSync(process.env.WAITING_LOG, `${JSON.stringify({ histories: HISTORIES, checks, counts })}\n`);
    expect(checks).toBeGreaterThan(HISTORIES);
    if (HISTORIES >= 40) expect(Object.keys(counts).length).toBeGreaterThanOrEqual(17);
  });

  const opened: Opened[] = [];
  // Every record is made before the Sessions of `world`, which complete in 2031.
  beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) }));
  afterEach(() => {
    opened.splice(0).forEach(closeStore);
    vi.useRealTimers();
  });

  function world() {
    const o = openStore();
    opened.push(o);
    const root = join(o.directory, "app");
    mkdirSync(root);
    const { id } = o.store.addProject("app", root);
    o.store.updateProject(id, { status: "tracked" });
    let n = 0;
    const at = (second: number) => new Date(Date.UTC(2031, 0, 1) + second * 1000).toISOString();
    const w = {
      ...o,
      id,
      root,
      at,
      session(second: number, files: string[]): string {
        const saved = o.store.finalizeSession({
          projectRoot: w.root,
          idempotencyKey: `s${(n += 1)}`,
          title: "S",
          summary: "S.",
          changedFiles: files,
          completedAt: at(second),
        });
        return (saved as { session: { id: string } }).session.id;
      },
      rule(appliesTo: string[], sessionId?: string): string {
        const saved = o.store.recordKnowledge(
          {
            projectRoot: w.root,
            idempotencyKey: `r${(n += 1)}`,
            kind: "gotcha",
            title: `R${n}`,
            body: "R.",
            appliesTo,
            ...(sessionId ? { sessionId } : {}),
          },
          "agent",
        );
        return (saved as { knowledge: { id: string } }).knowledge.id;
      },
      metadata: (sessionId: string, fields: Record<string, unknown>) =>
        o.store.updateSessionMetadata({ sessionId, ...fields }),
      voided: (sessionId: string, voided: boolean) => o.store.setSessionVoid({ sessionId, voided, reason: "x" }),
      /** The Session `latest` names, once the queue is read, and the whole table against the truth. */
      latest(rule: string): string | undefined {
        settle(o.db, SESSION_PATHS);
        checkWaiting(o.db);
        return waitingHeld(o.db).find((row) => row.knowledge_id === rule)?.latest_session_id ?? undefined;
      },
      /** The reason the Knowledge waits for, once the queue is read: 1 contradicted, 2 possibly stale. */
      reason(rule: string): number | null {
        settle(o.db, SESSION_PATHS);
        checkWaiting(o.db);
        return waitingHeld(o.db).find((row) => row.knowledge_id === rule)!.reason;
      },
      /** Straight into the facts: an answered update takes its own change in, and the queue would never hold it. */
      patterns: (rule: string, appliesTo: string[]) =>
        o.db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(JSON.stringify(appliesTo), rule),
      rename: (name: string) => o.store.updateProject(id, { name }),
      move(folder: string): void {
        w.root = join(o.directory, folder);
        mkdirSync(w.root, { recursive: true });
        o.store.updateProjectLocation(id, w.root, true);
      },
    };
    return w;
  }

  it("prepares what it keeps the table with once in a slice, however many Sessions the slice takes in", () => {
    const w = world();
    w.rule(["src"]);
    const listed = Array.from({ length: 30 }, (_, i) => w.session(i + 1, [`src/${i}.ts`]));
    settle(w.db, SESSION_PATHS);
    const preparedFor = (sessions: string[]): string[] => {
      // Straight into the facts: a finalize takes its own change in.
      const write = w.db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?");
      sessions.forEach((id, i) => write.run(JSON.stringify([`src/${sessions.length}-${i}.ts`]), id));
      const texts: string[] = [];
      const prepare = w.db.prepare.bind(w.db);
      w.db.prepare = (sql: string) => {
        if (/(FROM|JOIN|UPDATE) knowledge_waiting/.test(sql)) texts.push(sql);
        return prepare(sql);
      };
      try {
        settle(w.db, SESSION_PATHS);
      } finally {
        w.db.prepare = prepare;
      }
      return texts;
    };
    const few = preparedFor(listed.slice(0, 2));
    expect(few).not.toEqual([]);
    expect(preparedFor(listed)).toEqual(few);
    checkWaiting(w.db);
  });

  it.each(["{", "7", "[7]", ""])("is built again when nobody can read the patterns it keeps: %s", (text) => {
    const w = world();
    const rule = w.rule(["src"]);
    const first = w.session(3, ["src/a.ts"]);
    expect(w.latest(rule)).toBe(first);
    const spoil = () => w.db.prepare("UPDATE knowledge_waiting SET patterns_json = ?").run(text);
    spoil();
    // A read says what the Knowledge itself says, and writes nothing.
    expect([newestChanges(w.db, [rule]).get(rule)?.paths, laterSessions(w.db, [rule]).sessions.size]).toEqual([
      ["src/a.ts"],
      1,
    ]);
    expect(broadChangesSince(w.db, rule)).toBe(0);
    expect(all(w.db, "SELECT patterns_json AS text FROM knowledge_waiting")).toEqual([{ text }]);

    const second = w.session(9, ["src/b.ts"]);
    expect(w.latest(rule)).toBe(second);
    // Found while it is built, too.
    resetProjection(w.db, SESSION_PATHS);
    slice(w.db, SESSION_PATHS, "walk", 1);
    spoil();
    const third = w.session(12, ["src/c.ts"]);
    expect(w.latest(rule)).toBe(third);
  });

  it("keeps the newest when an older Session is added later", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const newest = w.session(9, ["src/a.ts"]);
    expect(w.latest(rule)).toBe(newest);
    w.session(3, ["src/a.ts"]);
    expect(w.latest(rule)).toBe(newest);
  });

  it("takes the last of several in one millisecond, and the one before when it is voided", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const [, second, third] = [w.session(5, ["src/a.ts"]), w.session(5, ["src/b.ts"]), w.session(5, ["src/c.ts"])];
    expect(w.latest(rule)).toBe(third);
    w.voided(third!, true);
    expect(w.latest(rule)).toBe(second);
    w.voided(third!, false);
    expect(w.latest(rule)).toBe(third);
  });

  it("follows corrected files and a changed completion time", () => {
    const w = world();
    const rule = w.rule(["src/*.ts"]);
    const [low, high] = [w.session(1, ["src/a.ts"]), w.session(5, ["src/b.ts"])];
    expect(w.latest(rule)).toBe(high);
    w.metadata(high!, { changedFiles: ["docs/b.md"] });
    expect(w.latest(rule)).toBe(low);
    w.metadata(low!, { changedFiles: ["src/a.ts", ...Array.from({ length: 20 }, (_, i) => `w/${i}`)] });
    expect(w.latest(rule)).toBeUndefined();
    w.metadata(high!, { changedFiles: ["src/b.ts"] });
    w.metadata(low!, { changedFiles: ["src/a.ts"] });
    w.metadata(high!, { completedAt: w.at(0) });
    expect(w.latest(rule)).toBe(low);
    w.metadata(high!, { completedAt: w.at(7) });
    expect(w.latest(rule)).toBe(high);
  });

  it("finds a Session again by a file it gained when its time went back", () => {
    const w = world();
    const rule = w.rule(["src/**"]);
    const only = w.session(5, ["src/a.ts"]);
    expect(w.latest(rule)).toBe(only);
    w.metadata(only, { changedFiles: ["src/b.ts"], completedAt: w.at(1) });
    expect(w.latest(rule)).toBe(only);
  });

  it("finds the change it had not kept when the latest one goes back before it", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const moved = w.session(9, ["src/a.ts"]);
    const [unkept, next] = [w.session(5, ["src/a.ts"]), w.session(7, ["src/a.ts"])];
    expect(w.latest(rule)).toBe(moved);
    w.metadata(moved, { completedAt: w.at(3) });
    expect(w.latest(rule)).toBe(next);
    expect(waitingHeld(w.db)[0]).toMatchObject({ previous_session_id: unkept });
  });

  it("drops the change a confirmation answers, and finds it again when that is withdrawn or voided", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const [before, after] = [w.session(1, ["src/a.ts"]), w.session(5, ["src/a.ts"])];
    expect([w.latest(rule), w.reason(rule)]).toEqual([after, 2]);
    w.metadata(before!, { appliedKnowledgeIds: [rule] });
    expect([w.latest(rule), w.reason(rule)]).toEqual([after, 2]);
    w.metadata(after!, { appliedKnowledgeIds: [rule] });
    expect([w.latest(rule), w.reason(rule)]).toEqual([undefined, null]);
    w.db.prepare("UPDATE knowledge_feedback SET reversed_at = occurred_at WHERE session_id = ?").run(after!);
    expect([w.latest(rule), w.reason(rule)]).toEqual([after, 2]);
    w.voided(after!, true);
    expect([w.latest(rule), w.reason(rule)]).toEqual([undefined, null]);
  });

  it("keeps the change before the latest one only while it is after the baseline", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const [first, second, third] = [3, 5, 7].map((second) => w.session(second, ["src/a.ts"]));
    const previous = () => {
      expect(w.latest(rule)).toBe(third);
      return waitingHeld(w.db)[0]!.previous_session_id;
    };
    expect(previous()).toBe(second);
    w.voided(second!, true);
    expect(previous()).toBe(first);
    w.metadata(first!, { appliedKnowledgeIds: [rule] });
    expect(previous()).toBeNull();
    w.voided(second!, false);
    expect(previous()).toBe(second);
    w.voided(second!, true);
    expect(previous()).toBeNull();
    w.db.prepare("UPDATE knowledge_feedback SET reversed_at = occurred_at").run();
    expect(previous()).toBe(first);
    checkRebuilt(w.db);
  });

  it("gives one reason: contradicted before possibly stale, and none for an archived record", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const against = w.session(3, ["docs/a.md"]);
    w.metadata(against, { contradictedKnowledgeIds: [rule] });
    w.session(5, ["src/a.ts"]);
    expect(w.reason(rule)).toBe(1);
    // The contradiction counts from the completion of its Session, and not while that is voided.
    w.metadata(against, { completedAt: w.at(4) });
    expect(w.reason(rule)).toBe(1);
    w.voided(against, true);
    expect(w.reason(rule)).toBe(2);
    w.voided(against, false);
    expect(w.reason(rule)).toBe(1);
    w.store.updateKnowledge({ projectRoot: w.root, knowledgeId: rule, status: "archived" }, "agent");
    expect(w.reason(rule)).toBeNull();
    w.store.updateKnowledge({ projectRoot: w.root, knowledgeId: rule, status: "active" }, "agent");
    expect(w.reason(rule)).toBe(1);
  });

  it("finds every Knowledge that lost its latest change in one walk, whatever their patterns", () => {
    const w = world();
    const rules = [["src"], ["src/*.ts"], ["a.ts"], ["src/a.ts", "none"], ["**/*.ts"]].map((list) => w.rule(list));
    const older = Array.from({ length: 6 }, (_, i) => w.session(i, [`src/${i}.ts`, `x/${i}.ts`]));
    const holder = w.session(9, ["src/a.ts"]);
    const own = w.rule(["src"], older[5]);
    for (const rule of [...rules, own]) expect(w.latest(rule)).toBe(holder);
    w.voided(holder, true);
    expect([...rules, own].map((rule) => w.latest(rule))).toEqual([
      older[5],
      older[5],
      undefined,
      undefined,
      older[5],
      older[4],
    ]);
    checkRebuilt(w.db);
  });

  it("walks a project's paths once for all the Knowledge of a slice, in a build, a queue and a rename", () => {
    const w = world();
    // Two match nothing, so their walk passes every path.
    for (const list of [...Array.from({ length: 12 }, (_, i) => [`src/${i}.ts`]), ["none"], ["no/**"]]) w.rule(list);
    for (let i = 0; i < 12; i += 1) w.session(i, [`src/${i}.ts`]);
    const walks = (work: "changes" | "walk") => {
      const { totals } = withReadProbe(w.db, () => slice(w.db, SESSION_PATHS, work, 100));
      return [...totals.bySql]
        .filter(([sql]) => sql.includes("idx_path_stats_newest"))
        .reduce((sum, [, { executions }]) => sum + executions, 0);
    };
    runImmediateTransaction(w.db, () => resetProjection(w.db, SESSION_PATHS));
    slice(w.db, SESSION_PATHS, "walk", 1);
    expect(walks("walk")).toBe(1);
    checkWaiting(w.db);
    for (const { knowledge_id: rule } of waitingHeld(w.db)) w.patterns(rule, ["src/1*.ts"]);
    expect(walks("changes")).toBe(1);
    checkWaiting(w.db);
    w.rename("src");
    expect([walks("changes"), walks("walk")]).toEqual([0, 1]);
    checkWaiting(w.db);
  });

  // Each change goes there and back with a Session written in between, the queue read before, between or after.
  const THERE_AND_BACK: ReadonlyArray<
    readonly [
      string,
      (w: ReturnType<typeof world>, rule: string) => readonly [there: () => unknown, back: () => unknown],
    ]
  > = [
    ["patterns", (w, rule) => [() => w.patterns(rule, ["lib"]), () => w.patterns(rule, ["src"])]],
    ["the project's name", (w) => [() => w.rename("src"), () => w.rename("app")]],
    ["the project's root", (w) => [() => w.move("moved"), () => w.move("app")]],
  ];
  it.each(THERE_AND_BACK.flatMap(([name, change]) => [false, true].map((voids) => [name, voids, change] as const)))(
    "follows %s there and back, voids: %s",
    (_, voids, change) => {
      for (let reads = 0; reads < 16; reads += 1) {
        const w = world();
        const rule = w.rule(["src"]);
        const [there, back] = change(w, rule);
        const first = w.session(1, ["src/a.ts"]);
        const steps: Array<() => unknown> = [
          there,
          () => w.session(5, ["src/a.ts", "lib/b.ts", `${w.root}/src/c.ts`]),
          () => (voids ? w.voided(first, true) : undefined),
          back,
          () => w.session(3, ["src/b.ts"]),
          () => (voids ? w.voided(first, false) : undefined),
        ];
        steps.forEach((step, at) => {
          step();
          if (at < 4 && !(reads & (1 << at))) return;
          settle(w.db, SESSION_PATHS, 1);
          checkWaiting(w.db);
        });
        checkRebuilt(w.db);
      }
    },
  );

  it("finds what each lost by its own name of the project, while a rename is half taken in", () => {
    // `*.ts` covers `src/a.ts` only once the project is called `src`, `src/*.ts` only until then.
    for (let taken = 0; taken <= 8; taken += 1) {
      const w = world();
      const rules = Array.from({ length: 8 }, (_, at) => w.rule([at % 2 ? "*.ts" : "s*/a.ts"]));
      w.session(3, ["src/a.ts"]);
      w.session(4, ["a.ts"]);
      const last = [w.session(5, ["src/a.ts"]), w.session(6, ["a.ts"])];
      settle(w.db, SESSION_PATHS);
      w.rename("src");
      // The queue starts the walk that takes the name in, rule by rule.
      slice(w.db, SESSION_PATHS, "changes", 1);
      if (taken > 0) slice(w.db, SESSION_PATHS, "walk", taken);
      for (const id of last) w.voided(id, true);
      slice(w.db, SESSION_PATHS, "changes", 100);
      settle(w.db, SESSION_PATHS, 1);
      checkWaiting(w.db);
      expect(rules.map((rule) => w.latest(rule) !== undefined)).toEqual(rules.map((_, at) => at % 2 === 1));
    }
  });

  it("looks for no change before the record's own time", () => {
    const w = world();
    const longAgo = -10 * 366 * 86_400;
    for (let i = 0; i < 40; i += 1) w.session(longAgo + i, [`src/${i}.ts`]);
    settle(w.db, SESSION_PATHS);
    const pathsRead = (write: () => unknown) => {
      const { totals } = withReadProbe(w.db, () => {
        write();
        settle(w.db, SESSION_PATHS);
      });
      return [...totals.bySql]
        .filter(([sql]) => sql.includes("idx_path_stats_newest"))
        .reduce((sum, [, { rows }]) => sum + rows, 0);
    };
    const rules = [w.rule(["none"]), w.rule(["src/**"])];
    expect(pathsRead(() => w.rule(["src/1.ts", "no/**"]))).toBeLessThanOrEqual(1);
    expect(rules.map((rule) => w.latest(rule))).toEqual([undefined, undefined]);
    const later = w.session(5, ["src/1.ts"]);
    expect(rules.map((rule) => w.latest(rule))).toEqual([undefined, later]);
    // The one later path, and the first of those before.
    expect(pathsRead(() => w.rule(["src/2.ts"]))).toBeLessThanOrEqual(2);
    checkRebuilt(w.db);
  });

  // The write side has no match budget, so its comparisons must be cheap in themselves: layers x path per pair.
  it("compares the costliest patterns a write accepts with long paths in a bounded number of steps", () => {
    const w = world();
    const [rules, layers, length] = [12, 15, 1_000];
    const steps = (write: () => void) => {
      const counter = { examined: 0 };
      setAppliesToWorkCounter(counter);
      try {
        write();
        settle(w.db, SESSION_PATHS);
      } finally {
        setAppliesToWorkCounter(undefined);
      }
      return counter.examined;
    };
    const files = (session: number) => Array.from({ length: 20 }, (_, n) => `${"a".repeat(960)}/${session}-${n}`);
    for (let session = 0; session < 4; session += 1) w.session(session, files(session));
    const patterns = Array.from(
      { length: rules },
      (_, n) => `*${`${"a".repeat(60)}*`.repeat(layers - 1)}${"a".repeat(n + 1)}*`,
    );
    const recorded = steps(() => w.rule(patterns));
    const finalized = steps(() => w.session(9, files(9)));
    expect(recorded).toBeGreaterThan(0);
    expect(recorded).toBeLessThanOrEqual(2 * 80 * rules * layers * length);
    expect(finalized).toBeGreaterThan(0);
    expect(finalized).toBeLessThanOrEqual(2 * 20 * rules * layers * length);
  });

  it("leaves out the record's own Session, also when it completes after the record", () => {
    const w = world();
    const own = w.session(9, ["src/a.ts"]);
    const other = w.session(2, ["src/a.ts"]);
    expect(w.latest(w.rule(["src"], own))).toBe(other);
    expect(w.latest(w.rule(["src"]))).toBe(own);
  });

  it("keeps two changes of others beside the record's own Session, the newest of one path", () => {
    const w = world();
    const own = w.session(9, ["src/a.ts"]);
    const rule = w.rule(["src"], own);
    const [older, newer] = [w.session(2, ["src/a.ts"]), w.session(5, ["src/a.ts"])];
    runImmediateTransaction(w.db, () => resetProjection(w.db, SESSION_PATHS));
    expect(w.latest(rule)).toBe(newer);
    expect(waitingHeld(w.db)[0]).toMatchObject({ previous_session_id: older });
  });

  it("compares a Session with the patterns as stored, not with facts that are ahead of the queue", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const session = w.session(5, ["docs/a.md"]);
    expect(w.latest(rule)).toBeUndefined();
    // As an import writes it: a finalize would take its own Session in.
    w.db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run('["src/a.ts"]', session);
    w.patterns(rule, ["lib"]);
    slice(w.db, SESSION_PATHS, "changes", 1);
    // Back before the record's own change is read: nothing of it differs, so nothing would find the Session again.
    w.patterns(rule, ["src"]);
    expect(w.latest(rule)).toBe(session);
  });

  it("follows a project's name and root, also there and back before the queue is read", () => {
    const w = world();
    const rule = w.rule(["s*/a.ts"]);
    // A write stores paths relative to the root; an older row can hold an absolute one.
    const absolute = w.session(3, ["b.ts"]);
    w.db
      .prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?")
      .run(JSON.stringify([`${w.root}/src/a.ts`]), absolute);
    const named = w.session(5, ["app/src/a.ts"]);
    expect(w.latest(rule)).toBe(named);
    w.store.updateProject(w.id, { name: "other" });
    expect(w.latest(rule)).toBe(absolute);
    w.move("moved");
    expect(w.latest(rule)).toBeUndefined();
    // Applied while the project had another name, then the name is as it was: nothing of the record differs.
    w.store.updateProject(w.id, { name: "app" });
    const other = w.session(8, ["app/src/a.ts"]);
    expect(w.latest(rule)).toBe(other);
    w.store.updateProject(w.id, { name: "third" });
    const between = w.session(9, ["third/src/a.ts"]);
    for (let i = 0; i < 4; i += 1) slice(w.db, SESSION_PATHS, "changes", 1);
    w.store.updateProject(w.id, { name: "app" });
    expect(w.latest(rule)).toBe(other);
    expect(between).not.toBe(other);
  });

  it("leaves out the Session a record is given as its source, and finds the one before it", () => {
    const w = world();
    const rule = w.rule(["src"]);
    for (const at of [3, 5]) w.session(at, ["src/a.ts"]);
    const source = w.session(9, ["src/a.ts"]);
    expect(w.latest(rule)).toBe(source);
    // As an import writes it: the row of the other computer names the Session it came from.
    w.db.prepare("UPDATE knowledge SET session_id = ? WHERE id = ?").run(source, rule);
    settle(w.db, SESSION_PATHS);
    checkWaiting(w.db);
  });

  it("finds a record again when changes were followed under another name, then the name is as it was", () => {
    // However much of the queue was applied under the other name: the record may be derived again before the Session, or
    // still be as it was derived under the first name.
    for (let applied = 0; applied < 8; applied += 1) {
      const w = world();
      const rule = w.rule(["s*/a.ts"]);
      const later = w.session(9, ["docs/a.md"]);
      settle(w.db, SESSION_PATHS);
      // Written directly: a save takes its own change in at once.
      w.db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run('["app/src/a.ts"]', later);
      w.store.updateProject(w.id, { name: "third" });
      for (let i = 0; i < applied; i += 1) slice(w.db, SESSION_PATHS, "changes", 1);
      w.store.updateProject(w.id, { name: "app" });
      settle(w.db, SESSION_PATHS);
      checkWaiting(w.db);
      expect(w.latest(rule), `after ${applied} slices`).toBe(later);
    }
  });

  it("looks a path up by each root the project's rows were derived with while a move is taken in", () => {
    const w = world();
    // A pattern anchored at the root itself: only a lookup that knows the root finds it.
    const root = `${w.root}-moved`;
    const [moved, waiting] = [w.rule(["lib"]), w.rule(["lib"])];
    w.patterns(waiting, [`${w.root}/*.ts`]);
    const session = w.session(5, ["docs/a.md"]);
    expect([w.latest(moved), w.latest(waiting)]).toEqual([undefined, undefined]);
    // One record is read first, with the new root, then the Session, and the project's other records last.
    w.patterns(moved, [`${root}/*.ts`]);
    w.db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run('["a.ts"]', session);
    setProjectRoot(w.db, root, { id: w.id });
    slice(w.db, SESSION_PATHS, "changes", 1);
    slice(w.db, SESSION_PATHS, "changes", 1);
    expect(all(w.db, "SELECT DISTINCT context FROM knowledge_waiting")).toHaveLength(2);
    expect(w.latest(moved)).toBe(session);
  });

  it("tells a decomposed spelling from no other", () => {
    const w = world();
    const rule = w.rule(["cafe\u0301/**"]);
    const composed = w.session(5, ["caf\u00e9/a.ts"]);
    expect(w.latest(rule)).toBe(composed);
  });

  it("matches a path that is the pattern's own tail, as the released matcher does", () => {
    const w = world();
    const rule = w.rule(["packages/app/src/a.ts"]);
    const inside = w.session(5, ["src/a.ts"]);
    expect(w.latest(rule)).toBe(inside);
  });

  it("keeps nothing of a deleted Session or project", () => {
    const w = world();
    const [older, newest] = [w.session(1, ["src/a.ts"]), w.session(5, ["src/a.ts"])];
    const rule = w.rule(["src"]);
    const [ofOlder, ofNewest] = [w.rule(["src"], older), w.rule(["src"], newest)];
    expect([rule, ofOlder, ofNewest].map((each) => w.latest(each))).toEqual([newest, newest, older]);
    w.voided(newest!, true);
    w.store.deleteSession(newest!);
    // Its own source is a number of no Session until the queue takes the Knowledge's change in.
    settle(w.db, SESSION_PATHS);
    const [left] = all<{ walk_seq: number }>(w.db, "SELECT walk_seq FROM sessions WHERE id = ?", older!);
    const kept = all<{ latest_walk_seq: number | null; own_walk_seq: number | null }>(
      w.db,
      "SELECT latest_walk_seq, own_walk_seq FROM knowledge_waiting ORDER BY walk_seq",
    );
    expect(kept.map((row) => [row.latest_walk_seq, row.own_walk_seq])).toEqual([
      [left!.walk_seq, null],
      [null, left!.walk_seq],
      [left!.walk_seq, null],
    ]);
    w.store.deleteProject(w.id, "app");
    expect(waitingHeld(w.db)).toEqual([]);
  });

  it("takes a deleted project in one change at a time, while its rows still hold its Sessions", () => {
    const w = world();
    for (let i = 0; i < 3; i += 1) w.rule(["src"]);
    for (let i = 1; i < 5; i += 1) w.session(i, ["src/a.ts"]);
    settle(w.db, SESSION_PATHS);
    // Each table's rows on their own, the Sessions first, as another process may read the queue between any two.
    w.db.exec("PRAGMA foreign_keys = OFF");
    w.db.prepare("DELETE FROM projects WHERE id = ?").run(w.id);
    w.db.prepare("DELETE FROM sessions WHERE project_id = ?").run(w.id);
    w.db.prepare("DELETE FROM knowledge WHERE project_id = ?").run(w.id);
    w.db.exec("PRAGMA foreign_keys = ON");
    settle(w.db, SESSION_PATHS, 1);
    expect(waitingHeld(w.db)).toEqual([]);
  });

  it.each([
    ["no list", "{}", "invalid_json"],
    ["no JSON", "[", "invalid_json"],
    ["above the load bound", JSON.stringify(["src", "b".repeat(MAX_STORED_APPLIES_TO_JSON_BYTES)]), "oversized"],
  ])("matches nothing by a stored list that is %s, and leaves the project's paths complete", (_, stored, reason) => {
    const w = world();
    const rule = w.rule(["src"]);
    const session = w.session(5, ["src/a.ts"]);
    w.metadata(session, { contradictedKnowledgeIds: [rule] });
    expect(w.latest(rule)).toBeDefined();
    w.db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(stored, rule);
    settle(w.db, SESSION_PATHS);
    expect(waitingHeld(w.db)).toMatchObject([{ reason: 1, latest_at: null }]);
    expect(all(w.db, "SELECT entity_type, reason FROM projection_skips")).toEqual([
      { entity_type: "knowledge", reason },
    ]);
    expect(w.store.getHotspots({ projectId: w.id })).toMatchObject({ completeness: { state: "complete" } });
  });

  it("leaves the project's paths current while a pattern waits in the queue", () => {
    const w = world();
    const rule = w.rule(["src"]);
    settle(w.db, SESSION_PATHS);
    w.patterns(rule, ["lib"]);
    const behind = (read: ProjectionRead) => projectionStanding(w.db, read, [w.id])?.behind;
    expect([behind(CHANGED_PATHS), behind(APPLIES_TO_PATHS)]).toEqual([false, true]);
  });

  it("does not flag a change of the very millisecond of the confirmation", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const confirming = w.session(5, ["docs/a.md"]);
    w.metadata(confirming, { appliedKnowledgeIds: [rule] });
    const same = w.session(5, ["src/a.ts"]);
    expect([w.latest(rule), w.reason(rule)]).toEqual([undefined, null]);
    const flagged = () =>
      (w.store.searchKnowledge({ projectRoot: w.root }) as { items: Array<{ possiblyStale?: unknown }> }).items.map(
        (item) => item.possiblyStale !== undefined,
      );
    expect(flagged()).toEqual([false]);
    w.metadata(same, { completedAt: new Date(Date.parse(w.at(5)) + 1).toISOString() });
    expect(flagged()).toEqual([true]);
    checkRebuilt(w.db);
  });
});
