import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { copySample } from "../helpers/sample-copy.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * `fixtures/reminders/release-1.7.36.sqlite.gz` holds reminders the 1.7.36 build itself hid (`generate.mjs` there). This
 * form does not read a choice of that release, so each of its reminders shows again once and the upgrade writes no
 * choice.
 */
const FIXTURE = new URL("../fixtures/reminders/release-1.7.36.sqlite.gz", import.meta.url);
/** The kinds 1.7.36 lists as hidden in each project of the fixture, and the one it shows in `came-back`. */
const LISTED: Record<string, string[]> = {
  late: ["knowledge_page"],
  tied: ["knowledge_page"],
  "checked-behind": ["knowledge_page"],
  "voided-source": ["knowledge_page"],
  "every-kind": ["backfill", "decision", "knowledge", "metadata", "outstanding", "synthesis"],
  "came-back": ["outstanding"],
};

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function released(): { path: string; backups: string } {
  const directory = makeTemporaryDirectory("wi-release-reminders-");
  directories.push(directory);
  const sample = join(directory, "release.sqlite");
  writeFileSync(sample, gunzipSync(readFileSync(FIXTURE)));
  return { path: copySample(sample).databasePath, backups: join(directory, "backups") };
}

function open({ path, backups }: { path: string; backups: string }): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path, { backup: { directory: backups } });
  buildProjections(store);
  stores.push(store);
  return store;
}

const database = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

// The columns of that release: migration 86 adds a stamp.
const CHOICES = `SELECT id, project_id, kind, source_id, source_revision, state, snoozed_until, revision, updated_at
  FROM attention_preferences ORDER BY id`;

function choicesBefore({ path }: { path: string }) {
  const db = new DatabaseSync(path);
  const rows = db.prepare(CHOICES).all();
  db.close();
  return rows;
}

function listedByProject(store: WorkIntelligenceStore, view?: "suppressed") {
  return Object.fromEntries(
    store
      .listProjects()
      .filter((project) => project.status === "tracked")
      .map((project) => {
        const result = store.getAttention({ projectId: project.id, view, limit: 50 });
        if (result.outcome !== "attention") throw new Error(result.outcome);
        return [project.name, shownReminders(result.items)] as const;
      }),
  );
}

const kinds = (listed: ReturnType<typeof listedByProject>) =>
  Object.fromEntries(Object.entries(listed).map(([name, items]) => [name, items.map((item) => item.kind).sort()]));

describe("reminders hidden by 1.7.36", () => {
  it("all show after the upgrade, with every stored choice as it was", () => {
    const fixture = released();
    const before = choicesBefore(fixture);
    // Not vacuous: the fixture holds hidden choices of every kind a reminder has.
    expect(new Set(before.map((row) => row.kind))).toEqual(
      new Set(["backfill", "decision", "knowledge", "knowledge_page", "metadata", "outstanding", "synthesis"]),
    );
    const store = open(fixture);
    expect(kinds(listedByProject(store))).toEqual(LISTED);
    expect(Object.values(listedByProject(store, "suppressed")).flat()).toEqual([]);
    const paused = store.listProjects().find((project) => project.name === "paused")!;
    store.updateProject(paused.id, { status: "tracked" });
    expect(kinds(listedByProject(store)).paused).toEqual(LISTED["every-kind"]);
    expect(database(store).prepare(CHOICES).all()).toEqual(before);
  });

  it("stay hidden once hidden again", () => {
    const store = open(released());
    for (const items of Object.values(listedByProject(store))) {
      for (const item of items) {
        const hidden = store.updateAttentionPreference({
          projectId: item.projectId!,
          kind: item.kind,
          sourceId: item.sourceId,
          sourceRevision: item.sourceRevision,
          expectedRevision: item.preference!.revision,
          action: "hide",
        });
        expect(hidden.outcome).toBe("attention_preference");
      }
    }
    expect(Object.values(listedByProject(store)).flat()).toEqual([]);
  });

  it("move no revision, stamp or queue by being in the file", () => {
    const counters = (hide: boolean) => {
      const fixture = released();
      // The same rows are written either way, so only what the upgrade does with a hidden one could differ.
      const raw = new DatabaseSync(fixture.path);
      raw.exec(`UPDATE attention_preferences SET state = ${hide ? "state" : "'visible'"}`);
      raw.close();
      const db = database(open(fixture));
      const one = (sql: string) => db.prepare(sql).all();
      return {
        revision: one("SELECT data_revision FROM change_revisions"),
        sessions: one("SELECT id, change_seq, content_seq, receipt_revision FROM sessions ORDER BY id"),
        knowledge: one("SELECT id, change_seq FROM knowledge ORDER BY id"),
        changes: one("SELECT * FROM record_changes ORDER BY 1, 2, 3"),
        search: one("SELECT * FROM projection_state"),
      };
    };
    expect(counters(true)).toEqual(counters(false));
  });
});
