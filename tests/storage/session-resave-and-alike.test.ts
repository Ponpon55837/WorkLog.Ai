import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  joinVersions,
  standingOf,
  type ProjectDataExport,
  type WorkSummaryDecisionOrigin,
} from "../../packages/core/src/index.js";
import { SessionContentTimeError } from "../../packages/storage/src/session-content-time.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, importThrough } from "../helpers/import-paths.js";
import { importChoosing } from "../helpers/import-choices.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * C is the compared columns of a Session and its decision rows. A write of its own dates and counts the content when C
 * changed and leaves both when C did not; an import of equal content joins the counts and the later content time (#659).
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

const row = (store: WorkIntelligenceStore, id: string) =>
  database(store).prepare("SELECT * FROM sessions WHERE id = ?").get(id) as Record<string, string | number | null>;
const decisions = (store: WorkIntelligenceStore, id: string) =>
  database(store)
    .prepare("SELECT text, origin, retired_at FROM session_decisions WHERE session_id = ? ORDER BY position")
    .all(id)
    .map((entry) => ({ ...entry }));
const version = (store: WorkIntelligenceStore, id: string) => {
  const stored = row(store, id);
  return String(stored.content_updated_at ?? stored.updated_at);
};
const exportOf = (store: WorkIntelligenceStore): ProjectDataExport =>
  structuredClone(store.exportProjectData(everyProject(store)));

/** Two computers holding the same two Sessions of one fictional project. */
function computers() {
  const directory = makeTemporaryDirectory("wi-resave-");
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
  const finalize = (key: string, extra: { completedAt?: string; status?: "passed" | "in_progress" } = {}) => {
    const result = a.finalizeSession({
      projectRoot,
      idempotencyKey: key,
      title: `Title ${key}`,
      summary: "Fictional.",
      ...(extra.completedAt ? { completedAt: extra.completedAt } : {}),
      changedFiles: ["src/0.ts"],
      verification: { status: extra.status ?? "passed" },
      workSummary: {
        outcomes: ["Pruned"],
        scope: [],
        decisions: [{ text: "Plant in rows", origin: "agent_autonomous" }],
        verification: [],
        nextSteps: ["Water"],
      },
    });
    if (result.outcome !== "finalized") throw new Error(`Got ${result.outcome}.`);
    return result.session.id;
  };
  const id = finalize("one");
  const other = finalize("two");
  const b = open("b");
  b.importProjectData({ bundle: exportOf(a) });
  b.updateProject(projectId, { status: "tracked" });
  return { a, b, id, other, projectId, projectRoot, open, finalize };
}

/** The database as the release before the upgrade left it, then upgraded. */
function upgrade(store: WorkIntelligenceStore, reopen: () => WorkIntelligenceStore) {
  undoMigrationsAfter(database(store), 80);
  store.close();
  return reopen();
}

let keys = 0;
const key = () => `resave-${(keys += 1)}`;
const title = (store: WorkIntelligenceStore, sessionId: string, text: string) =>
  store.updateSessionTitle({ sessionId, title: text });
const link = (store: WorkIntelligenceStore, sessionId: string, relatedSessionId: string) =>
  store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked: true }, "agent");
const decide = (store: WorkIntelligenceStore, sessionId: string, origin?: WorkSummaryDecisionOrigin) =>
  store.updateSessionWorkSummary(
    {
      sessionId,
      idempotencyKey: key(),
      mode: "patch",
      workSummary: { decisions: [origin ? { text: "Plant in rows", origin } : "Plant in rows"] },
    },
    "web",
  );
const summarize = (store: WorkIntelligenceStore, sessionId: string, summary: string) =>
  store.updateSessionSummary({ sessionId, idempotencyKey: key(), mode: "replace", summary });

const resaves = {
  "the same summary": (store: WorkIntelligenceStore, id: string) => summarize(store, id, "Fictional."),
  "the same outcomes": (store: WorkIntelligenceStore, id: string) =>
    store.updateSessionWorkSummary(
      {
        sessionId: id,
        idempotencyKey: key(),
        mode: "patch",
        workSummary: { outcomes: ["Pruned"] },
      },
      "web",
    ),
  "the same decisions": (store: WorkIntelligenceStore, id: string) => decide(store, id, "agent_autonomous"),
  "a decision with no origin": (store: WorkIntelligenceStore, id: string) => decide(store, id),
};
const resaveCases = (Object.keys(resaves) as Array<keyof typeof resaves>).flatMap((name) =>
  IMPORT_PATHS.map((path) => [name, path] as const),
);

/** Each computer takes the other's file, newer wins. */
function sync(a: WorkIntelligenceStore, b: WorkIntelligenceStore, path: (typeof IMPORT_PATHS)[number]) {
  const fromA = exportOf(a);
  const fromB = exportOf(b);
  importThrough(path, b, fromA, { strategy: "newer-wins" });
  importThrough(path, a, fromB, { strategy: "newer-wins" });
}

describe("a write that leaves the content as it was", () => {
  it.each(resaveCases)("does not beat a real edit made earlier elsewhere: %s (%s)", (name, path) => {
    const { a, b, id } = computers();
    clock(1);
    title(b, id, "Edited on B");
    clock(2);
    const before = version(a, id);
    resaves[name](a, id);
    expect(version(a, id)).toBe(before);
    clock(3);

    sync(a, b, path);

    expect([row(a, id).title, row(b, id).title]).toEqual(["Edited on B", "Edited on B"]);
  });

  it("is not moved by a web save that sends what is stored", () => {
    const { a, id } = computers();
    const before = version(a, id);
    clock(2);

    const saved = a.saveSessionEdits(
      {
        sessionId: id,
        idempotencyKey: key(),
        baseVersion: a.getSessionById(id)!.writeRevision!,
        title: "Title one",
        summary: "Fictional.",
      },
      "web",
    );

    expect(saved.outcome).toBe("session_edits_saved");
    expect(version(a, id)).toBe(before);
  });
});

describe("a change of a decision's source alone", () => {
  it.each(IMPORT_PATHS)("advances the version and travels (%s)", (path) => {
    const { a, b, id } = computers();
    clock(1);
    decide(a, id, "user_requested");
    expect(version(a, id)).toBe(at(1));

    sync(a, b, path);

    expect(decisions(b, id)).toMatchObject([{ origin: "user_requested" }]);
  });

  it.each(IMPORT_PATHS)("travels to a copy whose content time the upgrade cleared (%s)", (path) => {
    const fixture = computers();
    const { id, other, open } = fixture;
    let { a, b } = fixture;
    clock(4);
    link(a, id, other);
    database(a).prepare("UPDATE sessions SET content_updated_at = ? WHERE id = ?").run(at(0), id);
    clock(5);
    a = upgrade(a, () => open("a"));
    b = upgrade(b, () => open("b"));
    expect(row(a, id).content_updated_at).toBeNull();
    // The two copies are known to be alike only once a file said so.
    sync(a, b, path);
    clock(6);
    decide(b, id, "user_requested");

    sync(a, b, path);

    expect([decisions(a, id)[0]!.origin, decisions(b, id)[0]!.origin]).toEqual(["user_requested", "user_requested"]);
  });
});

/*
 * Built as migration 42 left a database: it dated the content only of a row whose last touch was a link or evidence, from
 * the latest of the row's times, the completion time among them. A row last touched by an edit stayed NULL.
 */
describe("a content time the old backfill took from a completion time after the last write", () => {
  it.each(IMPORT_PATHS)("is not the version after the upgrade, which says which copy is later (%s)", (path) => {
    const fixture = computers();
    const { id, other, open } = fixture;
    let { a, b } = fixture;
    for (const store of [a, b]) database(store).prepare("UPDATE sessions SET completed_at = ?").run(at(4));
    clock(1);
    link(a, id, other);
    database(a).prepare("UPDATE sessions SET content_updated_at = ? WHERE id = ?").run(at(4), id);
    clock(2);
    title(b, id, "Edited on B");
    database(b).prepare("UPDATE sessions SET content_updated_at = NULL WHERE id = ?").run(id);
    clock(5);
    a = upgrade(a, () => open("a"));
    b = upgrade(b, () => open("b"));
    for (const store of [a, b]) expect(version(store, id)).toBe(String(row(store, id).updated_at));

    const { asked } = importThrough(path, a, exportOf(b), { strategy: "newer-wins" });

    expect(asked).toMatchObject([{ table: "sessions", id, origin: "order_unknown", newer: "file" }]);
    expect(row(a, id).title).toBe("Title one");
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

const namedSections = (store: WorkIntelligenceStore, projectRoot: string) => {
  const listed = store.listKnowledgePages({ projectRoot });
  if (listed.outcome !== "knowledge_pages") throw new Error("Expected pages.");
  return listed.items.flatMap((item) => item.reviewSections ?? []);
};

/** A was linked to at h4 before the upgrade, so A's copy of equal content stands later than B's. */
function linkedBeforeUpgrade() {
  const fixture = computers();
  const { id, other, open } = fixture;
  let { a, b } = fixture;
  clock(4);
  link(a, id, other);
  database(a).prepare("UPDATE sessions SET content_updated_at = ? WHERE id = ?").run(at(0), id);
  clock(5);
  a = upgrade(a, () => open("a"));
  b = upgrade(b, () => open("b"));
  return { ...fixture, a, b };
}

/** A's copy reads as B's and its content time is known to be later: edited at h2 with the title put back at h3. */
function putBack() {
  const fixture = computers();
  clock(2);
  title(fixture.a, fixture.id, "Other");
  clock(3);
  title(fixture.a, fixture.id, "Title one");
  return fixture;
}

describe("an import of equal content that stands later", () => {
  it.each(IMPORT_PATHS)("takes a known version, so a third copy's earlier edit stays behind (%s)", (path) => {
    const { a, b, id, open } = putBack();
    const c = open("c");
    importThrough(path, c, exportOf(b), { strategy: "newer-wins" });
    clock(1);
    title(c, id, "Edited at h1");
    clock(5);
    importThrough(path, b, exportOf(a), { strategy: "newer-wins" });
    expect(version(b, id)).toBe(at(3));

    importThrough(path, b, exportOf(c), { strategy: "newer-wins" });

    expect(row(b, id).title).toBe("Title one");
  });

  it.each(IMPORT_PATHS)("joins only the counts under merge (%s)", (path) => {
    const { a, b, id, other } = putBack();
    clock(4);
    link(b, id, other);
    const file = exportOf(a);
    const before = row(b, id);

    const result = importThrough(path, b, file, { strategy: "merge" });

    expect(result).toMatchObject({ changed: true, updates: { sessions: 0 }, conflicts: { sessions: 0 } });
    expect(row(b, id)).toEqual({ ...before, vv: joinVersions(String(before.vv), String(row(a, id).vv)) });
    expect(importThrough(path, b, file, { strategy: "merge" }).changed).toBe(false);
  });

  it.each(IMPORT_PATHS)("is a conflict under merge where a decision's source differs (%s)", (path) => {
    const { a, b, id } = computers();
    clock(1);
    decide(a, id, "user_requested");
    const before = row(b, id);

    const result = importThrough(path, b, exportOf(a), { strategy: "merge" });

    expect(result.conflicts).toMatchObject({ sessions: 1, session_decisions: 1 });
    expect(row(b, id)).toEqual(before);
    expect(decisions(b, id)).toMatchObject([{ origin: "agent_autonomous" }]);
  });

  it.each(IMPORT_PATHS)("asks of the Session who made a decision, and counts the answer once (%s)", (path) => {
    const { a, b, id } = computers();
    clock(1);
    decide(a, id, "user_requested");
    title(b, id, "Other");
    title(b, id, "Title one");
    const file = exportOf(a);
    const before = String(row(b, id).vv);

    const { asked } = importThrough(path, b, file, { strategy: "newer-wins" });

    expect(asked).toMatchObject([{ table: "sessions", origin: "both_changed" }]);
    expect(decisions(b, id)).toMatchObject([{ origin: "agent_autonomous" }]);
    expect(row(b, id).vv).toBe(before);

    importChoosing(b, importInputThrough(path, file, { strategy: "newer-wins" }), "file");

    expect(decisions(b, id)).toMatchObject([{ origin: "user_requested" }]);
    expect(standingOf(String(row(b, id).vv), String(row(a, id).vv))).toBe("newer");
    expect(importThrough(path, b, file, { strategy: "newer-wins" })).toMatchObject({ changed: false, asked: [] });
  });

  it.each(IMPORT_PATHS)("joins the counts where a person is asked about a review alone (%s)", (path) => {
    const { a, b, id } = computers();
    const list = (store: WorkIntelligenceStore, origin: WorkSummaryDecisionOrigin) =>
      store.updateSessionWorkSummary(
        {
          sessionId: id,
          idempotencyKey: key(),
          mode: "patch",
          workSummary: {
            decisions: [
              { text: "Plant in rows", origin: "agent_autonomous" },
              { text: "Water at dawn", origin },
            ],
          },
        },
        "web",
      );
    const review = (store: WorkIntelligenceStore, status: string) =>
      database(store)
        .prepare(
          "UPDATE session_decisions SET review_status = ?, reviewed_at = ?, reviewed_by = 'user' WHERE session_id = ? AND position = 0",
        )
        .run(status, at(2), id);
    clock(1);
    list(a, "agent_autonomous");
    sync(a, b, path);
    clock(2);
    review(a, "rejected");
    review(b, "confirmed");
    list(b, "user_requested");

    const { asked } = importThrough(path, a, exportOf(b), { strategy: "newer-wins" });

    expect(asked).toMatchObject([{ table: "session_decisions", origin: "both_changed" }]);
    expect(decisions(a, id).map(({ origin }) => origin)).toEqual(["agent_autonomous", "user_requested"]);
    expect(row(a, id).vv).toBe(row(b, id).vv);
  });

  it.each(IMPORT_PATHS)("takes the counts of a Session that comes with who made its decision (%s)", (path) => {
    const { a, b, id } = computers();
    clock(1);
    decide(b, id, "user_requested");
    title(b, id, "Edited on B");

    importThrough(path, a, exportOf(b), { strategy: "newer-wins" });

    expect(row(a, id)).toMatchObject({ title: "Edited on B", vv: row(b, id).vv });
  });

  it.each(IMPORT_PATHS)("leaves who made a decision with the Session while a person is asked about it (%s)", (path) => {
    const { a, b, id } = computers();
    clock(1);
    title(a, id, "Edited on A");
    title(b, id, "Edited on B");
    decide(b, id, "user_requested");
    const before = String(row(a, id).vv);

    const { asked } = importThrough(path, a, exportOf(b), { strategy: "newer-wins" });

    expect(asked).toMatchObject([{ table: "sessions", origin: "both_changed" }]);
    expect(decisions(a, id)).toMatchObject([{ origin: "agent_autonomous" }]);
    for (let time = 0; time < 2; time += 1) sync(a, b, path);
    expect(row(a, id).vv).toBe(before);

    const file = exportOf(b);
    importChoosing(a, importInputThrough(path, file, { strategy: "newer-wins" }), "file");

    expect(decisions(a, id)).toMatchObject([{ origin: "user_requested" }]);
    expect(standingOf(String(row(a, id).vv), String(row(b, id).vv))).toBe("newer");
    expect(importThrough(path, a, file, { strategy: "newer-wins" })).toMatchObject({ changed: false, asked: [] });
  });

  it.each(IMPORT_PATHS)("counts nothing for a decision row the summary does not list (%s)", (path) => {
    const { a, b, id } = computers();
    const extra = (store: WorkIntelligenceStore, name: string) =>
      database(store)
        .prepare(
          `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
           SELECT ?, session_id, project_id, 1, ?, 'user_requested', 'pending' FROM session_decisions WHERE session_id = ?`,
        )
        .run(name, `Left on ${name}`, id);
    extra(a, "a");
    extra(b, "b");
    const before = [row(a, id).vv, row(b, id).vv];

    for (let time = 0; time < 2; time += 1) sync(a, b, path);

    expect([row(a, id).vv, row(b, id).vv]).toEqual(before);
    for (const [store, name] of [
      [a, "a"],
      [b, "b"],
    ] as const)
      expect(decisions(store, id).map(({ text }) => text)).toContain(`Left on ${name}`);
  });

  it.each(IMPORT_PATHS)(
    "takes who made a decision with its Session while a person is asked about the review (%s)",
    (path) => {
      const { a, b, id } = computers();
      clock(1);
      decide(a, id, "user_requested");
      title(a, id, "Edited on A");
      // Reviewed on B, which counts on the decision alone.
      database(b)
        .prepare("UPDATE session_decisions SET review_status = 'confirmed', reviewed_at = ? WHERE session_id = ?")
        .run(at(1), id);

      const { asked } = importThrough(path, b, exportOf(a), { strategy: "newer-wins" });

      expect(asked).toMatchObject([{ table: "session_decisions", origin: "both_changed" }]);
      expect(decisions(b, id)).toMatchObject([{ origin: "user_requested" }]);
      // The title came, with the counts it was sent with.
      expect(row(b, id)).toMatchObject({ title: "Edited on A", vv: row(a, id).vv });
      expect(importThrough(path, a, exportOf(b), { strategy: "newer-wins" }).asked).toMatchObject([
        { table: "session_decisions", origin: "both_changed" },
      ]);
      expect(row(a, id).vv).toBe(row(b, id).vv);
    },
  );

  it.each(IMPORT_PATHS)("joins the counts, so a slow clock's later edit survives (%s)", (path) => {
    const { a, b, id } = linkedBeforeUpgrade();
    importThrough(path, b, exportOf(a), { strategy: "newer-wins" });
    expect(row(b, id).content_updated_at).toBeNull();
    // B's clock is three hours behind.
    clock(3);
    title(b, id, "Edited after the sync");
    clock(8);

    sync(a, b, path);

    expect([row(a, id).title, row(b, id).title]).toEqual(["Edited after the sync", "Edited after the sync"]);
  });

  it.each(IMPORT_PATHS)("counts the update, checks no page and writes nothing the second time (%s)", (path) => {
    const { a, b, id, projectRoot } = linkedBeforeUpgrade();
    page(b, projectRoot, id);
    clock(6);
    title(a, id, "Other");
    title(a, id, "Title one");
    const file = exportOf(a);
    const preview = b.previewProjectDataImport({ bundle: file, strategy: "newer-wins" });

    const first = importThrough(path, b, file, { strategy: "newer-wins" });

    // One was edited and put back; the other, only touched by the link before the upgrade, moves its counts alone.
    expect(preview.updates).toMatchObject({ sessions: 1 });
    expect(first.updates).toMatchObject({ sessions: 1 });
    expect(row(b, id).content_updated_at).toBe(row(a, id).content_updated_at);
    expect(namedSections(b, projectRoot)).toEqual([]);
    const revision = database(b).prepare("SELECT data_revision FROM change_revisions").get();
    const second = importThrough(path, b, file, { strategy: "newer-wins" });
    expect(second.updates).toMatchObject({ sessions: 0 });
    expect(database(b).prepare("SELECT data_revision FROM change_revisions").get()).toEqual(revision);
  });

  it.each(IMPORT_PATHS)("never moves the last touch of a newer copy back (%s)", (path) => {
    const { a, b, id, other } = computers();
    clock(1);
    title(a, id, "Edited on A");
    clock(2);
    link(b, id, other);

    importThrough(path, b, exportOf(a), { strategy: "newer-wins" });

    expect(row(b, id)).toMatchObject({ title: "Edited on A", updated_at: at(2), content_updated_at: at(1) });
  });

  it("is no conflict under merge after an edit that was taken back", () => {
    const { a, b, id } = computers();
    clock(1);
    title(a, id, "Other");
    clock(2);
    title(a, id, "Title one");
    clock(3);
    title(b, id, "Edited on B");
    title(b, id, "Title one");

    clock(4);
    title(a, id, "Other");
    title(a, id, "Title one");

    const before = row(b, id);
    const result = b.importProjectData({ bundle: exportOf(a), strategy: "merge" });

    expect(result.conflicts).toMatchObject({ sessions: 0 });
    expect(row(b, id)).toEqual({ ...before, vv: joinVersions(String(before.vv), String(row(a, id).vv)) });
  });
});

describe("the rows that follow a Session", () => {
  it("leave a retired decision at the version of a copy without a content time", () => {
    const { a, b, id, projectRoot } = computers();
    clock(1);
    const decisionId = a.getSessionDetail(id)!.decisions![0]!.id;
    a.reviewSessionDecision({ decisionId, projectRoot, reviewStatus: "rejected" });
    clock(2);
    b.updateSessionWorkSummary(
      {
        sessionId: id,
        idempotencyKey: key(),
        mode: "patch",
        workSummary: { decisions: ["Water at dawn"] },
      },
      "web",
    );
    for (const store of [a, b])
      database(store).prepare("UPDATE sessions SET content_updated_at = NULL WHERE id = ?").run(id);
    clock(3);

    b.importProjectData({ bundle: exportOf(a), strategy: "newer-wins" });

    expect(decisions(b, id)).toMatchObject([
      { text: "Water at dawn", retired_at: null },
      { text: "Plant in rows", retired_at: at(2) },
    ]);
  });
});

describe("a start record completed in place", () => {
  it("is refused with a message when its content time has no successor", () => {
    const { a, projectRoot, finalize } = computers();
    const started = finalize("start", { status: "in_progress" });
    database(a)
      .prepare("UPDATE sessions SET content_updated_at = '9999-12-31T23:59:59.999Z' WHERE id = ?")
      .run(started);
    const before = row(a, started);

    expect(() =>
      a.finalizeSession({
        projectRoot,
        idempotencyKey: "start",
        title: "Done",
        summary: "Done.",
        verification: { status: "passed" },
      }),
    ).toThrow(SessionContentTimeError);
    expect(row(a, started)).toEqual(before);
  });
});
