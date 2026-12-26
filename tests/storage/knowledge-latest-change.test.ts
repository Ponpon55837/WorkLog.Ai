import { appendFileSync } from "node:fs";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_STORED_APPLIES_TO_JSON_BYTES } from "../../packages/storage/src/applies-to-match.js";
import { latestChanges } from "../../packages/storage/src/projector/latest-change.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";
import { all } from "../helpers/projector-toy.js";
import { checkLatest, LatestHistory } from "../helpers/latest-change-world.js";

const HISTORIES = Number(process.env.LATEST_HISTORIES ?? 40);
const FIRST = Number(process.env.LATEST_FIRST ?? 0);

describe("the newest change after a rule", () => {
  it("equals the truth found Session by Session, in random histories", { timeout: 600_000 }, () => {
    const counts: Record<string, number> = {};
    let checks = 0;
    for (let seed = FIRST; seed < FIRST + HISTORIES; seed += 1) {
      const history = new LatestHistory(seed, undefined, process.env.LATEST_TODAY === "1");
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
    if (process.env.LATEST_LOG)
      appendFileSync(process.env.LATEST_LOG, `${JSON.stringify({ histories: HISTORIES, checks, counts })}\n`);
    expect(checks).toBeGreaterThan(HISTORIES);
    if (HISTORIES >= 40) expect(Object.keys(counts).length).toBeGreaterThanOrEqual(17);
  });

  const opened: Opened[] = [];
  afterEach(() => opened.splice(0).forEach(closeStore));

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
      session(second: number, files: string[], projectRoot = root): string {
        const saved = o.store.finalizeSession({
          projectRoot,
          idempotencyKey: `s${(n += 1)}`,
          title: "S",
          summary: "S.",
          changedFiles: files,
          completedAt: at(second),
        });
        return (saved as { session: { id: string } }).session.id;
      },
      rule(appliesTo: string[], sessionId?: string): string {
        const saved = o.store.recordKnowledge({
          projectRoot: root,
          idempotencyKey: `r${(n += 1)}`,
          kind: "gotcha",
          title: `R${n}`,
          body: "R.",
          appliesTo,
          ...(sessionId ? { sessionId } : {}),
        });
        return (saved as { knowledge: { id: string } }).knowledge.id;
      },
      metadata: (sessionId: string, fields: Record<string, unknown>) =>
        o.store.updateSessionMetadata({ sessionId, ...fields }),
      voided: (sessionId: string, voided: boolean) => o.store.setSessionVoid({ sessionId, voided, reason: "x" }),
      /** The Session `latest` names, once the queue is read, and the whole table against the truth. */
      latest(rule: string): string | undefined {
        settle(o.db, SESSION_PATHS);
        checkLatest(o.db);
        return latestChanges(o.db, [rule]).get(rule)?.sessionId;
      },
    };
    return w;
  }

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

  it("writes nothing when the baseline moves or a confirmation is withdrawn", () => {
    const w = world();
    const rule = w.rule(["src"]);
    const [before, after] = [w.session(1, ["src/a.ts"]), w.session(5, ["src/a.ts"])];
    expect(w.latest(rule)).toBe(after);
    const row = () => JSON.stringify(all(w.db, "SELECT * FROM knowledge_latest"));
    const flagged = () => {
      const now = w.store.getKnowledgeHistory({ projectRoot: w.root, knowledgeId: rule, view: "current" });
      const baseline = now.outcome === "knowledge_current" ? (now.knowledge.lastConfirmedAt ?? "") : "";
      return latestChanges(w.db, [rule]).get(rule)!.at > Date.parse(baseline || "2026-01-01T00:00:00.000Z");
    };
    const held = row();
    expect(flagged()).toBe(true);
    w.metadata(before!, { appliedKnowledgeIds: [rule] });
    expect([w.latest(rule), row(), flagged()]).toEqual([after, held, true]);
    w.metadata(after!, { appliedKnowledgeIds: [rule] });
    expect([w.latest(rule), row(), flagged()]).toEqual([after, held, false]);
    w.voided(after!, true);
    expect([w.latest(rule), flagged()]).toEqual([before, false]);
    w.voided(after!, false);
    expect([w.latest(rule), row()]).toEqual([after, held]);
  });

  it("leaves out the record's own Session, also when it completes after the record", () => {
    const w = world();
    const own = w.session(9, ["src/a.ts"]);
    const other = w.session(2, ["src/a.ts"]);
    expect(w.latest(w.rule(["src"], own))).toBe(other);
    expect(w.latest(w.rule(["src"]))).toBe(own);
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
    const moved = join(w.directory, "moved");
    mkdirSync(moved);
    w.store.updateProjectLocation(w.id, moved, true);
    expect(w.latest(rule)).toBeUndefined();
    // Applied while the project had another name, then the name is as it was: nothing of the record differs.
    w.store.updateProject(w.id, { name: "app" });
    const other = w.session(8, ["app/src/a.ts"], moved);
    expect(w.latest(rule)).toBe(other);
    w.store.updateProject(w.id, { name: "third" });
    const between = w.session(9, ["third/src/a.ts"], moved);
    for (let i = 0; i < 4; i += 1) slice(w.db, SESSION_PATHS, "changes", 1);
    w.store.updateProject(w.id, { name: "app" });
    expect(w.latest(rule)).toBe(other);
    expect(between).not.toBe(other);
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
    const rule = w.rule(["src"]);
    const [older, newest] = [w.session(1, ["src/a.ts"]), w.session(5, ["src/a.ts"])];
    expect(w.latest(rule)).toBe(newest);
    w.voided(newest!, true);
    w.store.deleteSession(newest!);
    expect(all(w.db, "SELECT session_id FROM knowledge_latest")).toEqual([{ session_id: older }]);
    w.store.deleteProject(w.id, "app");
    expect(all(w.db, "SELECT * FROM knowledge_latest")).toEqual([]);
    expect(all(w.db, "SELECT * FROM knowledge_match")).toEqual([]);
  });

  it.each([
    ["no list", "{}"],
    ["no JSON", "["],
    ["above the load bound", JSON.stringify(["src", "b".repeat(MAX_STORED_APPLIES_TO_JSON_BYTES)])],
  ])("matches nothing by a stored list that is %s, and leaves the project's paths complete", (_, stored) => {
    const w = world();
    const rule = w.rule(["src"]);
    w.session(5, ["src/a.ts"]);
    expect(w.latest(rule)).toBeDefined();
    w.db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(stored, rule);
    settle(w.db, SESSION_PATHS);
    expect(all(w.db, "SELECT * FROM knowledge_latest")).toEqual([]);
    expect(all(w.db, "SELECT * FROM projection_skips")).toEqual([]);
  });
});
