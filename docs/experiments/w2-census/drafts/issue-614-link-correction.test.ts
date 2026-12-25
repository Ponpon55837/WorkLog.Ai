// Draft for tests/storage: a corrected relation reaches the other computer (#614). session-link-removal.test.ts covers
// a removed and relinked pair; nothing there changes the relation of a link that stayed live.
import { mkdirSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, SessionLinkRelation } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { at, fixture } from "../helpers/repro-fixture.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
});

afterEach(() => {
  vi.useRealTimers();
});

function link(store: WorkIntelligenceStore, later: string, earlier: string, relation: SessionLinkRelation): void {
  vi.setSystemTime(Date.now() + 60_000);
  const result = store.linkSessions({ sessionId: later, relatedSessionId: earlier, relation, linked: true }, "web");
  if (result.outcome !== "session_link_updated") throw new Error(`Expected a link, got ${result.outcome}.`);
}

function links(db: DatabaseSync): Array<{ id: string; relation: string }> {
  return db.prepare("SELECT id, relation FROM session_links ORDER BY id").all() as unknown as Array<{
    id: string;
    relation: string;
  }>;
}

/** Two computers with the same two Sessions; `linked` gives both the same `related` link. */
function pair(path: ImportPath, linked: boolean) {
  const a = fixture();
  const b = fixture();
  const owner = a.project("shared");
  const rootOnB = `${owner.root}-on-b`;
  mkdirSync(rootOnB);
  const earlier = a.finalize(owner, "earlier", { completedAt: at(1) });
  const later = a.finalize(owner, "later", { completedAt: at(2) });
  if (linked) link(a.store, later, earlier, "related");
  const file = (): ProjectDataExport => a.store.exportProjectData({ type: "project", projectId: owner.id });
  const toB = (bundle = file()) => {
    vi.setSystemTime(Date.now() + 60_000);
    return importThrough(path, b.store, bundle, {
      remap: [{ from: owner.root, to: rootOnB }],
      strategy: "newer-wins",
    });
  };
  toB();
  b.store.updateProject(owner.id, { status: "tracked" });
  return { a, b, earlier, later, file, toB };
}

describe("a corrected Session link across computers (#614)", () => {
  it.each(IMPORT_PATHS)("keeps its id and reaches the other computer once (%s path)", (path) => {
    const { a, b, earlier, later, toB } = pair(path, true);
    const id = links(a.db)[0]!.id;
    link(a.store, later, earlier, "continues");
    expect(links(a.db)).toEqual([{ id, relation: "continues" }]);

    const first = toB();
    expect([first.updates?.session_links ?? 0, first.conflicts.session_links ?? 0]).toEqual([1, 0]);
    expect(links(b.db)).toEqual([{ id, relation: "continues" }]);

    const again = toB();
    expect([again.updates?.session_links ?? 0, again.conflicts.session_links ?? 0]).toEqual([0, 0]);
  });

  it.each(IMPORT_PATHS)("is not undone by a file written before it (%s path)", (path) => {
    const { a, b, earlier, later, file, toB } = pair(path, true);
    const old = file();
    link(a.store, later, earlier, "continues");
    toB();

    toB(old);

    expect(links(b.db).map(({ relation }) => relation)).toEqual(["continues"]);
  });

  it.each(IMPORT_PATHS)("two links made apart for one pair stay a conflict, the local one kept (%s path)", (path) => {
    const { a, b, earlier, later, toB } = pair(path, false);
    link(b.store, later, earlier, "related");
    link(a.store, later, earlier, "continues");

    expect(toB().conflicts.session_links).toBe(1);

    expect(links(b.db).map(({ relation }) => relation)).toEqual(["related"]);
  });
});
