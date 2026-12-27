import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { laterCounts } from "../../packages/storage/src/knowledge-later-counts.js";
import { shownChanges } from "../../packages/storage/src/knowledge-staleness.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WaitingHistory, waitingTruths } from "../helpers/knowledge-waiting-world.js";
import { closeStore, openStore, settle, type Opened } from "../helpers/session-paths-world.js";

const HISTORIES = Number(process.env.COUNTS_HISTORIES ?? 12);
const FIRST = Number(process.env.COUNTS_FIRST ?? 0);
const TARGET = "src/target.ts";

const opened: Opened[] = [];
afterEach(() => opened.splice(0).forEach(closeStore));

/** A project whose rule and Sessions a test names; `at` counts seconds after every record's own time. */
function world() {
  const o = openStore();
  opened.push(o);
  const root = join(o.directory, "app");
  mkdirSync(root);
  const { id: projectId } = o.store.addProject("app", root);
  o.store.updateProject(projectId, { status: "tracked" });
  let serial = 0;
  const session = (at: number, changedFiles: string[]): string => {
    const saved = o.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s${(serial += 1)}`,
      title: "S",
      summary: "S.",
      changedFiles,
      completedAt: new Date(Date.UTC(2031, 0, 1) + at * 1000).toISOString(),
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  };
  const rule = (appliesTo: string[], body = "Synthetic.", sessionId?: string): string => {
    const saved = o.store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `r${(serial += 1)}`,
      kind: "gotcha",
      title: "Rule",
      body,
      appliesTo,
      ...(sessionId ? { sessionId } : {}),
    });
    if (saved.outcome !== "knowledge_recorded") throw new Error(saved.outcome);
    return saved.knowledge.id;
  };
  const counts = (id: string) => {
    settle(o.db, SESSION_PATHS);
    return laterCounts(o.db, id);
  };
  /** The counts, and whether the Sessions were each asked for a matched path instead of the paths for their changes. */
  const probed = (id: string) => {
    settle(o.db, SESSION_PATHS);
    const { value, totals } = withReadProbe(o.db, () => laterCounts(o.db, id));
    return { counts: value, bySession: [...totals.bySql.keys()].some((sql) => sql.includes("FILTER (WHERE EXISTS")) };
  };
  return { ...o, projectId, session, rule, counts, probed };
}

describe("how much later work changed what an opened record covers", () => {
  it("equals the truth found Session by Session, in random histories", { timeout: 600_000 }, () => {
    const seen = { compared: 0, several: 0, direct: 0, area: 0, broad: 0 };
    const check = ({ db }: Opened) => {
      for (const { row, later, broad } of waitingTruths(db)) {
        const id = row.knowledge_id;
        const counts = laterCounts(db, id);
        // Labels: the way a review finds them, from every change in full.
        const direct = shownChanges(db, [id], 0).get(id)?.direct ?? 0;
        expect(counts, id).toEqual({ sessions: later.length, direct, broad: broad.length });
        seen.compared += 1;
        if (later.length > 1) seen.several += 1;
        if (direct > 0) seen.direct += 1;
        if (direct < later.length) seen.area += 1;
        if (broad.length > 0) seen.broad += 1;
      }
    };
    for (let seed = FIRST; seed < FIRST + HISTORIES; seed += 1) {
      const history = new WaitingHistory(seed, SESSION_PATHS, check);
      try {
        history.run(25);
      } catch (error) {
        throw new Error(`seed ${seed}: ${(error as Error).message}`, { cause: error });
      } finally {
        history.close();
      }
    }
    if (process.env.COUNTS_LOG) process.stdout.write(`${JSON.stringify(seen)}\n`);
    for (const count of Object.values(seen)) expect(count).toBeGreaterThan(10);
  });

  it("asks each Session for a matched path once the matched paths have more changes than there are Sessions", () => {
    const w = world();
    const rule = w.rule(["src"]);
    w.session(1, ["src/a.ts"]);
    w.session(2, ["src/b.ts"]);
    w.session(3, ["docs/a.md"]);
    expect(w.probed(rule)).toEqual({ counts: { sessions: 2, direct: 0, broad: 0 }, bySession: false });
    w.session(4, ["src/a.ts", "src/b.ts", "src/c.ts"]);
    expect(w.probed(rule)).toEqual({ counts: { sessions: 3, direct: 0, broad: 0 }, bySession: true });
  });

  it("returns no row of a counted path, however many changes there are", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const files = Array.from({ length: 10 }, (_, n) => `src/${n}.ts`);
    const rows = () => {
      settle(w.db, SESSION_PATHS);
      return withReadProbe(w.db, () => laterCounts(w.db, rule)).totals.rows;
    };
    for (let at = 1; at <= 10; at += 1) w.session(at, files);
    const few = rows();
    for (let at = 11; at <= 40; at += 1) w.session(at, files);
    expect(rows()).toBe(few);
  });

  it("counts a Session of 20 files and calls one of 21 broad, on either way", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const more = (count: number) => [TARGET, ...Array.from({ length: count - 1 }, (_, n) => `docs/${n}.md`)];
    w.session(1, more(20));
    w.session(2, more(21));
    expect(w.probed(rule)).toEqual({ counts: { sessions: 1, direct: 0, broad: 1 }, bySession: false });
    w.session(3, ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"]);
    expect(w.probed(rule)).toEqual({ counts: { sessions: 2, direct: 0, broad: 1 }, bySession: true });
  });

  it("leaves the record's own Session out, and out of what makes a mentioned file name the only one", () => {
    const w = world();
    const own = w.session(1, ["src/own/notes.ts", "src/own/more.ts", "src/own/third.ts"]);
    const rule = w.rule(["src"], "See notes.ts.", own);
    w.session(2, ["src/other/notes.ts"]);
    expect(w.counts(rule)).toEqual({ sessions: 1, direct: 1, broad: 0 });
    w.session(3, ["src/own/notes.ts"]);
    expect(w.counts(rule)).toEqual({ sessions: 2, direct: 0, broad: 0 });
  });

  it("leaves out the record's own Session and one at the baseline itself, found by path or by Session", () => {
    const w = world();
    const own = w.session(1, [TARGET, "src/a.ts"]);
    const rule = w.rule(["src"], "Synthetic.", own);
    settle(w.db, SESSION_PATHS);
    const { baseline } = w.db
      .prepare("SELECT baseline_at AS baseline FROM knowledge_waiting WHERE knowledge_id = ?")
      .get(rule) as { baseline: number };
    w.session((baseline - Date.UTC(2031, 0, 1)) / 1000, [TARGET]);
    w.session(2, [TARGET]);
    for (const at of [3, 4]) w.session(at, ["docs/a.md"]);
    expect(w.probed(rule)).toEqual({ counts: { sessions: 1, direct: 0, broad: 0 }, bySession: false });
    w.session(5, [TARGET, "src/a.ts", "src/b.ts"]);
    expect(w.probed(rule)).toEqual({ counts: { sessions: 2, direct: 0, broad: 0 }, bySession: true });
  });

  it("checks the text behind a hash", () => {
    const w = world();
    const rule = w.rule([TARGET]);
    w.session(1, [TARGET]);
    w.session(2, ["docs/a.md"]);
    settle(w.db, SESSION_PATHS);
    w.db
      .prepare(
        `UPDATE session_paths SET key_hash = (SELECT key_hash FROM session_paths WHERE path_key = ?)
         WHERE path_key = 'docs/a.md'`,
      )
      .run(TARGET);
    expect(laterCounts(w.db, rule)).toEqual({ sessions: 1, direct: 1, broad: 0 });
  });

  it("counts nothing for a record without a scope or without later work", () => {
    const w = world();
    const [none, quiet] = [w.rule([]), w.rule(["docs"])];
    w.session(1, [TARGET]);
    expect([w.counts(none), w.counts(quiet)]).toEqual([
      { sessions: 0, direct: 0, broad: 0 },
      { sessions: 0, direct: 0, broad: 0 },
    ]);
  });
});
