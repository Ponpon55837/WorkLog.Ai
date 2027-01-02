import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { readProjectDataImportBytes } from "../../packages/storage/src/project-data-import-stream.js";
import { SessionContentTimeError } from "../../packages/storage/src/session-content-time.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { everyProject } from "../helpers/every-project.js";
import { importChoosing } from "../helpers/import-choices.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * A Session has a content time <=> this schema or a later one wrote its content (#659): 1.7.x did not move the column for
 * every edit, so the upgrade clears it and a file older than the upgrade is read without it. It tells a person which of
 * two copies is dated later; the counts of changes decide which one follows the other.
 */

const HOUR = 3_600_000;
const START = Date.UTC(2030, 0, 1, 8);
const at = (hours: number) => new Date(START + hours * HOUR).toISOString();
const stores: WorkIntelligenceStore[] = [];
const roots: string[] = [];

const database = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) if (database(store).isOpen) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const exportOf = (store: WorkIntelligenceStore): ProjectDataExport =>
  structuredClone(store.exportProjectData(everyProject(store)));

function clock(hours: number) {
  vi.setSystemTime(START + hours * HOUR);
}

/** Two computers holding the same two Sessions of one fictional project. */
function computers() {
  vi.useFakeTimers({ toFake: ["Date"] });
  clock(0);
  const directory = makeTemporaryDirectory("wi-content-time-");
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
  const finalize = (key: string, nextSteps: string[] = []) => {
    const result = a.finalizeSession({
      projectRoot,
      idempotencyKey: key,
      title: `Title ${key}`,
      summary: "Fictional.",
      changedFiles: ["src/0.ts"],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result.session.id;
  };
  const id = finalize("one", ["Prune the pears"]);
  const other = finalize("two");
  const b = open("b");
  b.importProjectData({ bundle: exportOf(a) });
  b.updateProject(projectId, { status: "tracked" });
  return { a, b, id, other, projectId, projectRoot, directory, open, finalize };
}

const row = (store: WorkIntelligenceStore, id: string) =>
  database(store).prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Record<string, string | number | null>;

const times = (store: WorkIntelligenceStore, id: string, updatedAt: string, content: string | null) =>
  database(store)
    .prepare("UPDATE sessions SET updated_at = ?, content_updated_at = ? WHERE id = ?")
    .run(updatedAt, content, id);

/** The database as the release before this upgrade left it, then upgraded. */
function upgrade(store: WorkIntelligenceStore, reopen: () => WorkIntelligenceStore) {
  undoMigrationsAfter(database(store), 80);
  store.close();
  return reopen();
}

const imports = [
  ["a parsed bundle", (bundle: ProjectDataExport, _directory: string) => ({ bundle, strategy: "newer-wins" as const })],
  [
    "a streamed file",
    (bundle: ProjectDataExport, directory: string) =>
      readProjectDataImportBytes(Buffer.from(JSON.stringify({ bundle, strategy: "newer-wins" })), {
        envelope: "request",
        spillPath: join(directory, `import-${randomUUID()}.spill`),
      }),
  ],
] as const;

/** A later correction on A that 1.7.x left the content time of where it was. */
const corrections = {
  "files, then a link": (a: WorkIntelligenceStore, id: string, other: string) => {
    clock(2);
    a.updateSessionMetadata({ sessionId: id, changedFiles: ["src/a.ts"], changedFilesMode: "replace" });
    clock(3);
    a.linkSessions({ sessionId: id, relatedSessionId: other, relation: "related", linked: true }, "agent");
  },
  "a branch, then evidence": (a: WorkIntelligenceStore, id: string) => {
    clock(2);
    a.updateSessionMetadata({ sessionId: id, changedFiles: ["src/a.ts"], git: { branch: "right" } });
    clock(3);
    a.attachEvidence({ sessionId: id, kind: "test", reference: "run", summary: "Fictional." });
  },
  "file sources only": (a: WorkIntelligenceStore, id: string) => {
    clock(2);
    a.updateSessionMetadata({
      sessionId: id,
      changedFiles: ["src/0.ts"],
      changedFilesProvenance: [{ path: "src/0.ts", sources: ["git"] }],
    });
  },
};
const PORTABLE = ["title", "changed_files_json", "changed_files_provenance_json", "git_branch"] as const;
const said = (store: WorkIntelligenceStore, id: string) =>
  Object.fromEntries(PORTABLE.map((column) => [column, row(store, id)[column]]));
const cases = (Object.keys(corrections) as Array<keyof typeof corrections>).flatMap((name) =>
  [true, false].map((edited) => [name, edited] as const),
);

describe("a content time written before the upgrade", () => {
  it.each(cases)("never lets either copy be taken unasked: %s (other computer edited: %s)", (name, edited) => {
    const fixture = computers();
    const { id, other, open } = fixture;
    let { a, b } = fixture;
    if (edited) {
      clock(1);
      b.updateSessionTitle({ sessionId: id, title: "Edited at h1 on the other computer" });
    }
    corrections[name](a, id, other);
    times(a, id, String(row(a, id).updated_at), at(0));
    clock(5);
    a = upgrade(a, () => open("a"));
    b = upgrade(b, () => open("b"));
    const kept = [said(a, id), said(b, id)];
    const [fromA, fromB] = [exportOf(a), exportOf(b)];

    const results = [
      importChoosing(a, { bundle: fromB, strategy: "newer-wins" }),
      importChoosing(b, { bundle: fromA, strategy: "newer-wins" }),
    ];

    const expected = ["local", "file"].map((newer) => [{ table: "sessions", id, origin: "order_unknown", newer }]);
    expect(results.map(({ asked }) => asked)).toMatchObject(expected);
    expect([said(a, id), said(b, id)]).toEqual(kept);
  });

  it.each(imports)("is not read from a file older than the upgrade: %s", (_, read) => {
    const fixture = computers();
    const { a, id, other, directory, open } = fixture;
    let { b } = fixture;
    clock(1);
    b.updateSessionTitle({ sessionId: id, title: "Edited at h1" });
    b = upgrade(b, () => open("b"));
    corrections["files, then a link"](a, id, other);
    times(a, id, at(3), at(0));
    const file = { ...exportOf(a), schemaVersion: 77 };

    const { asked } = importChoosing(b, read(file, directory));

    // Its own column says h0, before the edit here; without it the last touch, h3, is what dates the copy.
    expect(asked).toMatchObject([{ table: "sessions", id, newer: "file" }]);
    expect(row(b, id)).toMatchObject({ title: "Edited at h1", content_updated_at: null });
  });

  it("is kept from a file of this version", () => {
    const { a, b, id } = computers();
    clock(1);
    a.updateSessionTitle({ sessionId: id, title: "Renamed" });

    b.importProjectData({ bundle: exportOf(a), strategy: "newer-wins" });

    expect(row(b, id)).toMatchObject({ title: "Renamed", content_updated_at: at(1) });
  });
});

/** A page of one section citing `source`, written from a read on `store`. */
function page(store: WorkIntelligenceStore, projectRoot: string, source: string) {
  store.requestKnowledgePageUpdate({ projectRoot, slug: "pitfalls" });
  const context = store.getKnowledgePageContext({ projectRoot, slug: "pitfalls" });
  if (context.outcome !== "knowledge_page_context") throw new Error("Expected a read.");
  const saved = store.saveKnowledgePage({
    projectRoot,
    slug: "pitfalls",
    idempotencyKey: "page",
    sections: [{ heading: "Rule", content: "Keep it current.", sourceSessionIds: [source] }],
    reviewToken: context.reviewToken,
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected a save.");
}

const named = (store: WorkIntelligenceStore, projectRoot: string) => {
  const listed = store.listKnowledgePages({ projectRoot });
  if (listed.outcome !== "knowledge_pages") throw new Error("Expected pages.");
  return listed.items.flatMap((item) => item.reviewSections ?? []);
};

/** Everything an upgrade must leave as it was: the counters, the queues and the triggers that move them. */
function local(store: WorkIntelligenceStore) {
  const db = database(store);
  const all = (sql: string) => db.prepare(sql).all();
  return {
    revision: all("SELECT data_revision FROM change_revisions"),
    stamps: all("SELECT id, walk_seq, change_seq, content_seq, receipt_revision FROM sessions ORDER BY id"),
    changes: all("SELECT * FROM record_changes"),
    reminders: all("SELECT * FROM attention_preferences ORDER BY id"),
    triggers: all(
      "SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'sessions' ORDER BY rowid",
    ),
  };
}

describe("the upgrade that clears an unreliable content time", () => {
  it("lands the pages first, then clears, and moves nothing else", () => {
    const fixture = computers();
    const { id, other, projectRoot, open } = fixture;
    let { a } = fixture;
    clock(1);
    page(a, projectRoot, id);
    clock(2);
    // Linked after the page was written: the content time stays before the section, the last touch does not.
    a.linkSessions({ sessionId: id, relatedSessionId: other, relation: "related", linked: true }, "agent");
    const before = local(a);
    expect(named(a, projectRoot)).toEqual([]);

    a = upgrade(a, () => open("a"));

    expect(named(a, projectRoot)).toEqual([]);
    // Migration 85 stamps the one page, which moves the revision by one.
    const [{ data_revision }] = before.revision as [{ data_revision: number }];
    expect(local(a)).toEqual({ ...before, revision: [{ data_revision: data_revision + 1 }] });
    expect(row(a, id).content_updated_at).toBeNull();

    // A later link moves the last touch, which is only a bound: it does not become a content time.
    clock(6);
    a.linkSessions({ sessionId: id, relatedSessionId: other, relation: "related", linked: false }, "agent");
    expect(row(a, id)).toMatchObject({ content_updated_at: null, updated_at: at(6) });
    expect(named(a, projectRoot)).toEqual([]);
  });

  it("exports a cleared row as empty, and takes it back without a write", () => {
    const fixture = computers();
    const { id, open } = fixture;
    let { a } = fixture;
    times(a, id, at(3), at(0));
    a = upgrade(a, () => open("a"));
    const bundle = exportOf(a);
    expect(bundle.tables.sessions.find((session) => session.id === id)?.content_updated_at).toBeNull();

    expect(a.previewProjectDataImport({ bundle, strategy: "newer-wins" })).toMatchObject({
      writesData: false,
      conflicts: {},
    });
  });
});

describe("what travels with a Session's version", () => {
  it("takes a sources-only edit as a newer version that checks no page", () => {
    const { a, b, id, projectRoot } = computers();
    clock(1);
    page(b, projectRoot, id);
    clock(2);
    corrections["file sources only"](a, id);

    const result = b.importProjectData({ bundle: exportOf(a), strategy: "newer-wins" });

    expect(result).toMatchObject({ updates: { sessions: 1 } });
    expect(row(b, id).content_updated_at).toBe(at(2));
    expect(named(b, projectRoot)).toEqual([]);
  });

  it("imports by a preview made before evidence was attached to a row with no content time", () => {
    const { a, b, id } = computers();
    times(a, id, at(0), null);
    clock(5);
    b.updateSessionTitle({ sessionId: id, title: "B" });
    const input = { bundle: exportOf(b), strategy: "newer-wins" as const };
    const preview = a.previewProjectDataImport(input);
    clock(6);
    a.attachEvidence({ sessionId: id, kind: "test", reference: "run", summary: "Fictional." });

    const result = a.importProjectData({ ...input, expectedPlanDigest: preview.planDigest });

    expect(result).toMatchObject({ updates: { sessions: 1 } });
  });

  it("dates an item it makes for a file without one by the version of the Session", () => {
    const { a, id, other, open } = computers();
    clock(2);
    a.linkSessions({ sessionId: id, relatedSessionId: other, relation: "related", linked: true }, "agent");
    const bundle = exportOf(a);
    bundle.tables.outstanding_items = [];
    bundle.tables.outstanding_item_events = [];
    const fresh = open("fresh");

    fresh.importProjectData({ bundle });

    expect(database(fresh).prepare("SELECT updated_at FROM outstanding_items").all()).toEqual([{ updated_at: at(0) }]);
  });

  it("keeps a cleanup item current when its source is only touched, and not when its text changes", () => {
    const { a, id, projectId } = computers();
    clock(1);
    const request = a.createOutstandingCleanupRequest({ projectId, idempotencyKey: "cleanup" });
    if (request.outcome !== "outstanding_cleanup_request_created") throw new Error(`Got ${request.outcome}.`);
    const stale = () => {
      const context = a.getOutstandingCleanupContext({ requestId: request.request.id });
      if (context.outcome !== "outstanding_cleanup_context") throw new Error(`Got ${context.outcome}.`);
      return context.items.map((item) => item.stale ?? false);
    };
    clock(2);
    a.attachEvidence({ sessionId: id, kind: "test", reference: "run", summary: "Fictional." });
    expect(stale()).toEqual([false]);
    a.updateSessionTitle({ sessionId: id, title: "Renamed" });
    expect(stale()).toEqual([true]);
  });
});

describe("a content time at the last instant there is", () => {
  it("refuses an edit with a message that says why, and writes nothing", () => {
    const { a, id } = computers();
    times(a, id, "9999-12-31T23:59:59.999Z", "9999-12-31T23:59:59.999Z");
    const before = row(a, id);

    expect(() => a.updateSessionTitle({ sessionId: id, title: "Edit" })).toThrow(SessionContentTimeError);
    expect(row(a, id)).toEqual(before);
  });
});
