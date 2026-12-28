import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { everyProject } from "../helpers/every-project.js";

/*
 * Counterexamples to earlier orders of two copies of a Session (#659), each on three computers or with a start record:
 *
 *   known(r)        <=> content_updated_at(r) is not NULL
 *   a newer than b  <=> known(a) and not known(b), or known(a) = known(b) and time(a) > time(b)
 *
 * The last touch of a Session without a content time only bounds its content from above. Two such copies follow the rule
 * of the release before (9938447e): the last touch orders them, and a copy that reads the same takes the later one.
 */

const HOUR = 3_600_000;
const START = Date.UTC(2030, 0, 1, 8);
const at = (hours: number) => new Date(START + hours * HOUR).toISOString();
const clock = (hours: number) => vi.setSystemTime(START + hours * HOUR);
const stores: WorkIntelligenceStore[] = [];
const roots: string[] = [];
const database = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  clock(0);
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) if (database(store).isOpen) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const exportOf = (store: WorkIntelligenceStore): ProjectDataExport =>
  structuredClone(store.exportProjectData(everyProject(store)));
const row = (store: WorkIntelligenceStore, id: string) =>
  database(store).prepare("SELECT title, content_updated_at, updated_at FROM sessions WHERE id = ?").get(id) as {
    title: string;
    content_updated_at: string | null;
    updated_at: string;
  };

/** Three computers holding the same Sessions; `upgrade` reopens one as the release before the content time left it. */
function computers() {
  const directory = mkdtempSync(join(tmpdir(), "wi-order-"));
  roots.push(directory);
  const projectRoot = join(directory, "orchard");
  mkdirSync(projectRoot);
  const open = (name: string) => {
    const store = new WorkIntelligenceStore(join(directory, `${name}.db`), {
      backup: { directory: join(directory, `backups-${name}`) },
    });
    stores.push(store);
    return store;
  };
  const a = open("a");
  const projectId = a.addProject("Orchard", projectRoot).id;
  a.updateProject(projectId, { status: "tracked" });
  const finalize = (store: WorkIntelligenceStore, key: string, more: Record<string, unknown> = {}) => {
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: key,
      title: `Title ${key}`,
      summary: "Fictional.",
      verification: { status: "passed" },
      ...more,
    });
    if (result.outcome !== "finalized") throw new Error(`Got ${result.outcome}.`);
    return result.session.id;
  };
  const start = (store: WorkIntelligenceStore, more: Record<string, unknown> = {}) =>
    finalize(store, "start", { verification: { status: "in_progress" }, completedAt: at(0), ...more });
  const id = finalize(a, "one");
  const other = finalize(a, "two");
  const started = start(a);
  const [b, c] = ["b", "c"].map((name) => {
    const store = open(name);
    store.importProjectData({ bundle: exportOf(a) });
    store.updateProject(projectId, { status: "tracked" });
    return store;
  }) as [WorkIntelligenceStore, WorkIntelligenceStore];
  const upgrade = (store: WorkIntelligenceStore, name: string) => {
    undoMigrationsAfter(database(store), 80);
    store.close();
    return open(name);
  };
  /** Upgrades a database and can put the copy saved before the upgrade back; opening that upgrades it again. */
  const saveAsOlder = (store: WorkIntelligenceStore, name: string) => {
    undoMigrationsAfter(database(store), 80);
    store.close();
    const [file, saved] = [join(directory, `${name}.db`), join(directory, `${name}.saved`)];
    copyFileSync(file, saved);
    return {
      upgraded: open(name),
      restore: (current: WorkIntelligenceStore) => {
        current.close();
        for (const suffix of ["-wal", "-shm"]) rmSync(file + suffix, { force: true });
        copyFileSync(saved, file);
        return open(name);
      },
    };
  };
  return { a, b, c, id, other, started, start, upgrade, saveAsOlder };
}

const title = (store: WorkIntelligenceStore, sessionId: string, text: string) =>
  store.updateSessionTitle({ sessionId, title: text });
const link = (store: WorkIntelligenceStore, sessionId: string, relatedSessionId: string, linked = true) =>
  store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked });

describe.each(IMPORT_PATHS)("the order of three copies of a Session (%s path)", (path) => {
  const take = (to: WorkIntelligenceStore, from: WorkIntelligenceStore) =>
    importThrough(path, to, exportOf(from), { strategy: "newer-wins" });

  /*
   * Known limit, the same answer as before this rule (9938447e). Computer A that only linked, and one that took the edit
   * and undid it, leave the same rows on all three after the upgrade, and the third has to do the opposite.
   */
  it("lets a link made before the upgrade beat an edit made before it, as 9938447e did", () => {
    const fixture = computers();
    const { id, other, upgrade } = fixture;
    clock(2);
    title(fixture.b, id, "Edited on B");
    clock(4);
    link(fixture.a, id, other);
    clock(5);
    const [a, b, c] = [upgrade(fixture.a, "a"), upgrade(fixture.b, "b"), upgrade(fixture.c, "c")];

    take(c, a);
    expect(take(c, b)).toMatchObject({ keptLocal: { sessions: 1 } });

    expect(row(c, id)).toMatchObject({ title: "Title one", content_updated_at: null });
  });

  it("keeps an edit undone before the upgrade undone on a third computer", () => {
    const fixture = computers();
    const { id, upgrade } = fixture;
    clock(2);
    title(fixture.b, id, "Edited on B");
    clock(3);
    take(fixture.a, fixture.b);
    clock(4);
    title(fixture.a, id, "Title one");
    clock(5);
    const [a, b, c] = [upgrade(fixture.a, "a"), upgrade(fixture.b, "b"), upgrade(fixture.c, "c")];

    take(c, a);
    take(c, b);

    expect(row(c, id).title).toBe("Title one");
  });

  it("keeps an edit both computers hold when only links came after it, and what is edited on top of it", () => {
    const fixture = computers();
    const { id, other, upgrade } = fixture;
    clock(1);
    title(fixture.b, id, "Edited on B");
    clock(2);
    link(fixture.a, id, other);
    clock(3);
    take(fixture.c, fixture.b);
    clock(4);
    link(fixture.b, id, other);
    clock(5);
    const [a, b, c] = [upgrade(fixture.a, "a"), upgrade(fixture.b, "b"), upgrade(fixture.c, "c")];

    take(c, b);
    take(c, a);
    expect(row(c, id).title).toBe("Edited on B");

    clock(6);
    c.updateSessionSummary({ sessionId: id, idempotencyKey: "on-top", mode: "replace", summary: "Written on C." });
    for (const [to, from] of [
      [a, c],
      [b, c],
      [c, a],
      [c, b],
    ] as const)
      take(to, from);
    for (const store of [a, b, c]) {
      expect(store.getSessionDetail(id)).toMatchObject({
        session: { title: "Edited on B", summary: "Written on C." },
      });
    }
  });

  it("reports under merge that a copy without a content time was touched later, as 9938447e did", () => {
    const fixture = computers();
    const { id, other, upgrade } = fixture;
    clock(2);
    link(fixture.a, id, other);
    const [a, b] = [upgrade(fixture.a, "a"), upgrade(fixture.b, "b")];
    const before = row(b, id);

    const result = importThrough(path, b, exportOf(a), { strategy: "merge" });

    expect(result.conflictDetails).toContainEqual(expect.objectContaining({ id, category: "newer_content" }));
    expect(row(b, id)).toEqual(before);
  });

  it("does not let that link beat the same edit made after the upgrade, even at an earlier time", () => {
    const fixture = computers();
    const { id, other, upgrade } = fixture;
    clock(1);
    const b = upgrade(fixture.b, "b");
    clock(2);
    title(b, id, "Edited on B");
    clock(4);
    link(fixture.a, id, other);
    clock(5);
    const [a, c] = [upgrade(fixture.a, "a"), upgrade(fixture.c, "c")];

    take(c, a);
    take(c, b);
    take(a, b);

    expect([row(a, id).title, row(c, id).title]).toEqual(["Edited on B", "Edited on B"]);
  });

  it("does not turn the last touch of an upgraded copy into a content time at the next link", () => {
    const fixture = computers();
    const { id, other, upgrade } = fixture;
    clock(4);
    link(fixture.a, id, other);
    clock(5);
    const [a, b, c] = [upgrade(fixture.a, "a"), upgrade(fixture.b, "b"), upgrade(fixture.c, "c")];
    title(b, id, "Edited on B");
    clock(6);
    link(a, id, other, false);
    expect(row(a, id)).toMatchObject({ content_updated_at: null, updated_at: at(6) });

    take(c, a);
    take(c, b);

    expect(row(c, id).title).toBe("Edited on B");
  });

  // A decision's source is stored beside the Session, so the two rows below read alike and only the last touch differs.
  it("carries a decision's source set before the upgrade, and says so where it does not", () => {
    const fixture = computers();
    const { a: before, b: elsewhere, start, upgrade } = fixture;
    const text = "Plant in rows";
    const work = { outcomes: [], scope: [], verification: [], nextSteps: [] };
    const id = start(before, {
      idempotencyKey: "decided",
      verification: { status: "passed" },
      workSummary: { ...work, decisions: [{ text, origin: "agent_autonomous" }] },
    });
    take(elsewhere, before);
    clock(2);
    before.updateSessionWorkSummary({
      sessionId: id,
      idempotencyKey: "source",
      mode: "patch",
      workSummary: { decisions: [{ text, origin: "user_requested" }] },
    });
    const [a, b] = [upgrade(before, "a"), upgrade(elsewhere, "b")];
    const origin = (store: WorkIntelligenceStore) =>
      database(store).prepare("SELECT origin FROM session_decisions WHERE session_id = ?").get(id)!.origin;
    expect([origin(a), origin(b)]).toEqual(["user_requested", "agent_autonomous"]);

    expect(take(a, b)).toMatchObject({ keptLocal: { sessions: 1 }, updates: { sessions: 0 } });
    expect(importThrough(path, b, exportOf(a), { strategy: "merge" }).conflictDetails).toMatchObject([
      { table: "sessions", id, category: "newer_content" },
    ]);
    expect(take(b, a)).toMatchObject({ updates: { sessions: 1 } });

    expect([origin(a), origin(b)]).toEqual(["user_requested", "user_requested"]);
    expect(take(b, a)).toMatchObject({ updates: { sessions: 0 }, keptLocal: { sessions: 0 } });
  });

  // Each column of a decision row alone, set as stored so that the Session's own row reads alike on both computers.
  it.each([
    ["place", "position = position + 5"],
    ["words", "text = 'Plant in circles'"],
    ["source", "origin = 'user_requested'"],
    ["withdrawal", `retired_at = '${at(1)}'`],
  ])("does not take a copy for alike whose decision differs in its %s", (_kind, change) => {
    const fixture = computers();
    const { a: before, b: elsewhere, start, upgrade } = fixture;
    const id = start(before, {
      idempotencyKey: "decided",
      verification: { status: "passed" },
      workSummary: {
        outcomes: [],
        scope: [],
        verification: [],
        nextSteps: [],
        decisions: [{ text: "Plant in rows", origin: "agent_autonomous" }],
      },
    });
    take(elsewhere, before);
    database(before).prepare(`UPDATE session_decisions SET ${change} WHERE session_id = ?`).run(id);
    database(before).prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(at(2), id);
    clock(3);
    const [a, b] = [upgrade(before, "a"), upgrade(elsewhere, "b")];

    expect(take(a, b)).toMatchObject({ keptLocal: { sessions: 1 } });
  });

  it("keeps a start record's rename when the same start is sent again with one more event", () => {
    const { a, b, started, start } = computers();
    clock(1);
    title(b, started, "Renamed on B");
    clock(2);
    const before = row(a, started);
    start(a, { events: [{ type: "note", summary: "Fictional.", occurredAt: at(2) }] });
    expect(row(a, started)).toMatchObject({ content_updated_at: before.content_updated_at, updated_at: at(2) });
    clock(3);
    const [fromA, fromB] = [exportOf(a), exportOf(b)];

    importThrough(path, b, fromA, { strategy: "newer-wins" });
    importThrough(path, a, fromB, { strategy: "newer-wins" });

    expect([row(a, started).title, row(b, started).title]).toEqual(["Renamed on B", "Renamed on B"]);
  });

  it("dates a start record completed in place, once", () => {
    const { a, b, started, start } = computers();
    clock(1);
    title(b, started, "Renamed on B");
    clock(2);
    start(a, { title: "Completed on A", verification: { status: "passed" }, completedAt: at(2) });
    expect(row(a, started).content_updated_at).toBe(at(2));

    take(b, a);

    expect(row(b, started).title).toBe("Completed on A");
  });

  /*
   * An older release refuses a file of this schema and cannot open its database, so content without a time never comes
   * after content with one. An edit made there meanwhile was made apart; the one put aside is in the counts.
   */
  it("says so where an edit made by an older release at a later time is put aside", () => {
    const fixture = computers();
    const { id, upgrade } = fixture;
    const a = upgrade(fixture.a, "a");
    clock(1);
    title(a, id, "Edited on A, upgraded");
    clock(2);
    title(fixture.b, id, "Edited on B, not upgraded");
    clock(3);
    const b = upgrade(fixture.b, "b");
    const [fromA, fromB] = [exportOf(a), exportOf(b)];

    for (const strategy of ["merge", "newer-wins"] as const)
      expect(importThrough(path, a, fromB, { strategy })).toMatchObject({
        keptLocal: { sessions: 1 },
        updates: { sessions: 0 },
      });
    const merged = importThrough(path, b, fromA, { strategy: "merge" });
    expect(merged.conflictDetails).toMatchObject([{ table: "sessions", id, category: "newer_content" }]);
    expect(row(b, id).title).toBe("Edited on B, not upgraded");
    expect(importThrough(path, b, fromA, { strategy: "newer-wins" })).toMatchObject({ updates: { sessions: 1 } });
    expect([row(a, id).title, row(b, id).title]).toEqual(["Edited on A, upgraded", "Edited on A, upgraded"]);
  });

  it("takes back an edit of this release after a backup from before the upgrade is restored", () => {
    const fixture = computers();
    const { id, other, upgrade, saveAsOlder } = fixture;
    clock(4);
    link(fixture.a, id, other);
    const { upgraded, restore } = saveAsOlder(fixture.a, "a");
    const b = upgrade(fixture.b, "b");
    clock(3);
    title(upgraded, id, "Edited after the upgrade");
    take(b, upgraded);
    clock(6);
    const a = restore(upgraded);
    expect(row(a, id)).toMatchObject({ title: "Title one", content_updated_at: null });

    expect(take(b, a)).toMatchObject({ keptLocal: { sessions: 1 } });
    take(a, b);

    expect([row(a, id).title, row(b, id).title]).toEqual(["Edited after the upgrade", "Edited after the upgrade"]);
  });

  it("ranks an edit made on the restored copy after the upgrade by its time", () => {
    const fixture = computers();
    const { id, upgrade, saveAsOlder } = fixture;
    const { upgraded, restore } = saveAsOlder(fixture.a, "a");
    const b = upgrade(fixture.b, "b");
    clock(1);
    title(upgraded, id, "Edited after the upgrade");
    take(b, upgraded);
    clock(2);
    const a = restore(upgraded);
    title(a, id, "Edited on the restored copy");

    take(b, a);
    take(a, b);

    expect([row(a, id).title, row(b, id).title]).toEqual(Array(2).fill("Edited on the restored copy"));
  });
});
