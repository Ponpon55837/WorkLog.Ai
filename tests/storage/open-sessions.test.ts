import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { expectOpenSessions } from "../helpers/open-sessions.js";
import { copySample } from "../helpers/sample-copy.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { everyProject } from "../helpers/every-project.js";
import { insertProject } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const SAMPLES = join(import.meta.dirname, "../fixtures/upgrade");
const TIME = "2026-01-01T00:00:00.000Z";
const LATER = "2026-01-02T00:00:00.000Z";

const stores: WorkIntelligenceStore[] = [];
const roots: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function opened(path: string): DatabaseSync {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return (store as unknown as { db: DatabaseSync }).db;
}

function insertProjects(db: DatabaseSync, ...ids: string[]): void {
  for (const id of ids) {
    const project = { id, name: id.toUpperCase(), root_path: `/${id}`, status: "tracked" };
    insertProject(db, { ...project, created_at: TIME, updated_at: TIME });
  }
}

describe("the Sessions with an open decision or item (migration 86)", () => {
  const samples = readdirSync(SAMPLES).filter((name) => name.endsWith(".sqlite"));

  it("are filled in by the upgrade of every release", { timeout: 120_000 }, () => {
    expect(samples.length).toBeGreaterThan(10);
    for (const sample of samples) {
      const db = opened(copySample(join(SAMPLES, sample)).databasePath);
      expect(expectOpenSessions(db, sample), sample).toBeGreaterThan(0);
    }
  });

  it("follow each write that opens or settles a record, and each that moves, voids, restores or deletes a Session", () => {
    const db = opened(":memory:");
    insertProjects(db, "p", "q");
    db.exec(`INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at)
        VALUES ('s', 'p', 's', 't', 's', 'finalized', '${TIME}', '${TIME}')`);
    const decision = (id: string, position: number) =>
      `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
       VALUES ('${id}', 's', 'p', ${position}, 'd', 'agent_autonomous', 'pending')`;
    const item = `INSERT INTO outstanding_items (id, source_session_id, project_id, position, text, status, created_at, updated_at)
      VALUES ('i', 's', 'p', 0, 'i', 'pending', '${TIME}', '${TIME}')`;
    /** Each write, with the rows there are after it. */
    const writes: Array<[string, number]> = [
      [decision("d", 0), 1],
      [item, 2],
      [decision("e", 1), 2],
      ["UPDATE session_decisions SET review_status = 'confirmed' WHERE id = 'd'", 2],
      [`UPDATE session_decisions SET retired_at = '${LATER}' WHERE id = 'e'`, 1],
      ["UPDATE session_decisions SET retired_at = NULL WHERE id = 'e'", 2],
      ["UPDATE session_decisions SET origin = 'user_requested' WHERE id = 'e'", 1],
      ["UPDATE session_decisions SET review_status = 'pending' WHERE id = 'd'", 2],
      ["UPDATE outstanding_items SET status = 'completed' WHERE id = 'i'", 1],
      ["UPDATE outstanding_items SET status = 'pending' WHERE id = 'i'", 2],
      [`UPDATE sessions SET voided_at = '${LATER}' WHERE id = 's'`, 0],
      ["UPDATE outstanding_items SET text = 'j' WHERE id = 'i'", 0],
      ["UPDATE sessions SET voided_at = NULL WHERE id = 's'", 2],
      [`UPDATE sessions SET completed_at = '${LATER}' WHERE id = 's'`, 2],
      ["UPDATE sessions SET project_id = 'q' WHERE id = 's'", 2],
      ["DELETE FROM session_decisions WHERE id = 'd'", 1],
      ["DELETE FROM sessions WHERE id = 's'", 0],
    ];
    for (const [write, rows] of writes) {
      db.exec(write);
      expect(expectOpenSessions(db, write), write).toBe(rows);
    }
  });

  it("say when a record last joined, which a write that opens none leaves alone", () => {
    const db = opened(":memory:");
    insertProjects(db, "p");
    db.exec(`INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at)
        VALUES ('s', 'p', 's', 't', 's', 'finalized', '${TIME}', '${TIME}')`);
    const add = db.prepare(`INSERT INTO outstanding_items
        (id, source_session_id, project_id, position, text, status, created_at, updated_at)
      VALUES (?, 's', 'p', ?, 'i', 'pending', '${TIME}', '${TIME}')`);
    const joined = () =>
      (db.prepare("SELECT joined_revision AS at FROM open_sessions").get() as { at: number } | undefined)?.at;
    add.run("a", 0);
    const first = joined()!;
    add.run("b", 1);
    const second = joined()!;
    expect(second).toBeGreaterThan(first);
    db.exec(`UPDATE outstanding_items SET updated_at = '${LATER}' WHERE id = 'a';
      UPDATE sessions SET title = 'other' WHERE id = 's';
      UPDATE outstanding_items SET status = 'completed' WHERE id = 'a'`);
    expect(joined()).toBe(second);
    db.exec("UPDATE outstanding_items SET status = 'pending' WHERE id = 'a'");
    expect(joined()).toBeGreaterThan(second);
  });

  it("are made again by an import, and go with their Session and with their project", () => {
    const directory = makeTemporaryDirectory("wi-open-sessions-");
    roots.push(directory);
    const projectRoot = join(directory, "orchard");
    mkdirSync(projectRoot);
    const kept = (name: string) => new WorkIntelligenceStore(join(directory, `${name}.sqlite`));
    const [here, there] = [kept("here"), kept("there")];
    stores.push(here, there);
    const projectId = here.addProject("Orchard", projectRoot).id;
    here.updateProject(projectId, { status: "tracked" });
    const sessionIds = ["one", "two"].map((name) => {
      const saved = here.finalizeSession({
        projectRoot,
        idempotencyKey: name,
        title: `Fictional ${name}`,
        summary: "Fictional work.",
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [{ text: `Prune row ${name}.`, origin: "agent_autonomous" }],
          verification: [],
          nextSteps: [`Water row ${name}.`],
        },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (saved.outcome !== "finalized") throw new Error("Expected a Session.");
      return saved.session.id;
    });
    const listed = here.getAttention({ projectId });
    if (listed.outcome !== "attention") throw new Error("Expected reminders.");
    for (const { kind, sourceId, sourceRevision } of shownReminders(listed.items))
      here.updateAttentionPreference({
        projectId,
        kind,
        sourceId,
        sourceRevision,
        expectedRevision: 0,
        action: "hide",
      });
    there.importProjectData({ bundle: here.exportProjectData(everyProject(here)), strategy: "newer-wins" });
    there.updateProject(projectId, { status: "tracked" });
    const choices = "SELECT count(*) AS n FROM attention_preferences";
    // What is hidden stays a choice of this computer.
    for (const [store, hidden] of [
      [here, 3],
      [there, 0],
    ] as const) {
      const db = store.databaseHandle;
      expect(expectOpenSessions(db, "after the import")).toBe(4);
      expect(db.prepare(choices).get()).toEqual({ n: hidden });
      store.setSessionVoid({ sessionId: sessionIds[0]!, voided: true, reason: "Fictional." });
      store.deleteSession(sessionIds[0]!);
      expect(expectOpenSessions(db, "after a Session")).toBe(2);
      store.deleteProject(projectId, "Orchard");
      expect(expectOpenSessions(db, "after the project")).toBe(0);
      expect(db.prepare(choices).get()).toEqual({ n: 0 });
    }
  });
});
