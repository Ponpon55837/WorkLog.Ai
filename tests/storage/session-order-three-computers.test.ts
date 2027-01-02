import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * Copies of a Session on three computers around the upgrade to counted changes (#659). The upgrade counts every row as
 * changed once on its own computer, so two copies that say the same are joined by their first exchange, and two that do
 * not cannot be shown to follow one another: they are listed and each computer keeps its own.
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
  const directory = makeTemporaryDirectory("wi-order-");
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
  store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked }, "agent");

describe.each(IMPORT_PATHS)("the order of three copies of a Session (%s path)", (path) => {
  const take = (to: WorkIntelligenceStore, from: WorkIntelligenceStore) =>
    importThrough(path, to, exportOf(from), { strategy: "newer-wins" });

  /** What an import tells of the Session: conflicts, and the rows it asks about with the copy that has the later time. */
  const told = ({ conflictDetails, asked }: ReturnType<typeof take>) => [
    ...conflictDetails.map(({ table, category }) => [table, category]),
    ...asked.map(({ table, origin, newer }) => [table, origin, newer]),
  ];

  it("lists an edit made before the upgrade against a computer that only linked, and keeps each copy", () => {
    const fixture = computers();
    const { id, other, upgrade } = fixture;
    clock(2);
    title(fixture.b, id, "Edited on B");
    clock(4);
    link(fixture.a, id, other);
    clock(5);
    const [a, b, c] = [upgrade(fixture.a, "a"), upgrade(fixture.b, "b"), upgrade(fixture.c, "c")];

    expect(told(take(c, a))).toEqual([]);
    for (let round = 0; round < 2; round += 1) {
      expect(told(take(c, b))).toEqual([["sessions", "order_unknown", expect.anything()]]);
      expect(told(take(b, c))).toEqual([["sessions", "order_unknown", expect.anything()]]);
    }

    expect([row(b, id).title, row(c, id).title]).toEqual(["Edited on B", "Title one"]);
  });

  it("takes what is edited on top of an edit where that edit is known, and lists it where it is not", () => {
    const fixture = computers();
    const { id, upgrade } = fixture;
    clock(1);
    title(fixture.b, id, "Edited on B");
    clock(3);
    take(fixture.c, fixture.b);
    clock(5);
    const [a, b, c] = [upgrade(fixture.a, "a"), upgrade(fixture.b, "b"), upgrade(fixture.c, "c")];
    take(c, b);
    clock(6);
    c.updateSessionSummary({ sessionId: id, idempotencyKey: "on-top", mode: "replace", summary: "Written on C." });

    expect(told(take(b, c))).toEqual([]);
    expect(told(take(a, c))).toEqual([["sessions", "order_unknown", "file"]]);

    for (const store of [b, c]) {
      expect(store.getSessionDetail(id)).toMatchObject({
        session: { title: "Edited on B", summary: "Written on C." },
      });
    }
    expect(row(a, id).title).toBe("Title one");
  });

  it("tells of nothing under merge where a link only touched the copy later", () => {
    const fixture = computers();
    const { id, other, upgrade } = fixture;
    clock(2);
    link(fixture.a, id, other);
    const [a, b] = [upgrade(fixture.a, "a"), upgrade(fixture.b, "b")];
    const before = row(b, id);

    expect(told(importThrough(path, b, exportOf(a), { strategy: "merge" }))).toEqual([]);

    expect(row(b, id)).toEqual(before);
  });

  it("takes an edit made after the upgrade, whatever its time", () => {
    const fixture = computers();
    const { id, other, upgrade } = fixture;
    clock(9);
    const [a, b, c] = [upgrade(fixture.a, "a"), upgrade(fixture.b, "b"), upgrade(fixture.c, "c")];
    clock(2);
    title(b, id, "Edited on B");
    clock(6);
    link(a, id, other);
    expect(row(a, id)).toMatchObject({ content_updated_at: null, updated_at: at(6) });

    expect(told(take(c, a))).toEqual([]);
    expect(told(take(c, b))).toEqual([]);
    expect(told(take(a, b))).toEqual([]);

    expect([row(a, id).title, row(c, id).title]).toEqual(["Edited on B", "Edited on B"]);
  });

  // The words, the place, the withdrawal and the maker of a decision are the Session's list, which its own row carries.
  it("lists a Session whose decision's source differs since before the upgrade, and keeps each", () => {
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
    database(before).prepare("UPDATE session_decisions SET origin = 'user_requested' WHERE session_id = ?").run(id);
    database(before).prepare("UPDATE sessions SET updated_at = ? WHERE id = ?").run(at(2), id);
    clock(3);
    const [a, b] = [upgrade(before, "a"), upgrade(elsewhere, "b")];
    const decision = (store: WorkIntelligenceStore) =>
      database(store).prepare("SELECT text, origin FROM session_decisions WHERE session_id = ?").get(id);
    const kept = [decision(a), decision(b)];
    const counts = () => [a, b].map((store) => database(store).prepare("SELECT vv FROM sessions WHERE id = ?").get(id));
    const unjoined = counts();

    expect(told(take(a, b))).toEqual([["sessions", "order_unknown", "local"]]);
    expect(told(take(b, a))).toEqual([["sessions", "order_unknown", "file"]]);

    expect([decision(a), decision(b)]).toEqual(kept);
    // Nobody chose between them yet, so neither Session says that it has seen the other.
    expect(counts()).toEqual(unjoined);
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

  it("dates a start record completed in place, and lists it against a rename made apart", () => {
    const { a, b, started, start } = computers();
    clock(1);
    title(b, started, "Renamed on B");
    clock(2);
    start(a, { title: "Completed on A", verification: { status: "passed" }, completedAt: at(2) });
    expect(row(a, started).content_updated_at).toBe(at(2));

    expect(told(take(b, a))).toEqual([["sessions", "both_changed", "file"]]);

    expect(row(b, started).title).toBe("Renamed on B");
  });

  it("lists an edit made on one computer after the upgrade against one made on the other before it", () => {
    const fixture = computers();
    const { id, upgrade } = fixture;
    const a = upgrade(fixture.a, "a");
    clock(1);
    title(a, id, "Edited on A, upgraded");
    clock(2);
    title(fixture.b, id, "Edited on B, not upgraded");
    clock(3);
    const b = upgrade(fixture.b, "b");

    for (const strategy of ["merge", "newer-wins"] as const) {
      for (const [to, from] of [
        [a, b],
        [b, a],
      ] as const)
        expect(told(importThrough(path, to, exportOf(from), { strategy }))).toEqual([
          ["sessions", "order_unknown", expect.anything()],
        ]);
    }
    expect([row(a, id).title, row(b, id).title]).toEqual(["Edited on A, upgraded", "Edited on B, not upgraded"]);
  });

  it("takes an edit of this release over the copy a backup from before the upgrade puts back", () => {
    const fixture = computers();
    const { id, upgrade, saveAsOlder } = fixture;
    const { upgraded, restore } = saveAsOlder(fixture.a, "a");
    const b = upgrade(fixture.b, "b");
    take(upgraded, b);
    clock(3);
    title(upgraded, id, "Edited after the upgrade");
    expect(told(take(b, upgraded))).toEqual([]);
    clock(6);
    const a = restore(upgraded);
    expect(row(a, id)).toMatchObject({ title: "Title one", content_updated_at: null });

    expect(told(take(b, a))).toEqual([]);
    expect(told(take(a, b))).toEqual([]);

    expect([row(a, id).title, row(b, id).title]).toEqual(["Edited after the upgrade", "Edited after the upgrade"]);
  });
});
