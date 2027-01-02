import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { isProjectionCurrent, runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { SEARCH } from "../../packages/storage/src/projector/search.js";
import { indexSearch, rebuildSearch } from "../helpers/build-projections.js";
import { ftsState, ftsTruth, searchTruth } from "../helpers/search-truth.js";
import { indexedChunks } from "../helpers/indexed-chunks.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/* What only the verification gaps say is found (#527), from the facts, through every write of them. */

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function fixture() {
  const directory = makeTemporaryDirectory("wi-search-gaps-");
  directories.push(directory);
  const path = join(directory, "work-intelligence.sqlite");
  const open = () => {
    const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
    stores.push(store);
    return store;
  };
  const store = open();
  const root = join(directory, "hive");
  mkdirSync(root);
  store.updateProject(store.addProject("hive", root).id, { status: "tracked" });
  return { store, db: store.databaseHandle, path, directory, root, open };
}

let serial = 0;
function finalize(store: WorkIntelligenceStore, root: string, gaps?: string[]) {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `g${(serial += 1)}`,
    title: "Alpha comb",
    summary: "Synthetic summary.",
    ...(gaps ? { verification: { status: "passed", gaps } } : {}),
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
  return result.session.id;
}

type Database = WorkIntelligenceStore["databaseHandle"];

const gapChunks = (db: Database) =>
  indexedChunks(db)
    .filter((chunk) => chunk.field === "verificationGaps")
    .map((chunk) => chunk.content);

function check(db: Database): void {
  const wanted = searchTruth(db);
  expect(indexedChunks(db)).toEqual(wanted.chunks);
  expect(ftsState(db, "search_fts")).toEqual(ftsTruth(wanted.chunks));
}

/** The ids each of the three searches returns, with the fields it names. */
function found(store: WorkIntelligenceStore, query: string) {
  indexSearch(store.databaseHandle);
  const search = store.search(query);
  const agent = store.searchForAgent(query);
  const recall = store.recall({ q: query });
  if (!Array.isArray(search) || !("hits" in agent) || recall.outcome !== "recall") throw new Error("skipped");
  return {
    search: search.map((hit) => [hit.session.id, hit.matchedIn]),
    agent: agent.hits.map((hit) => [hit.session.id, hit.matchedIn]),
    recall: recall.hits.map((hit) => [hit.id, hit.matchedIn]),
  };
}

const hit = (id: string) => ({
  search: [[id, "verificationGaps"]],
  agent: [[id, "verificationGaps"]],
  recall: [[id, ["verificationGaps"]]],
});
const none = { search: [], agent: [], recall: [] };

describe("verification gaps in the search index", () => {
  it("finds a word only the gaps say, until the Session is voided or deleted", () => {
    const { store, db, root } = fixture();
    const id = finalize(store, root, ["WaylandFractionalScale was not tried"]);
    expect(found(store, "WaylandFractionalScale")).toEqual(hit(id));
    store.setSessionVoid({ sessionId: id, voided: true, reason: "synthetic" });
    expect(found(store, "WaylandFractionalScale")).toEqual(none);
    store.setSessionVoid({ sessionId: id, voided: false, reason: "synthetic" });
    expect(found(store, "WaylandFractionalScale")).toEqual(hit(id));
    store.setSessionVoid({ sessionId: id, voided: true, reason: "synthetic" });
    store.deleteSession(id);
    indexSearch(db);
    db.exec("INSERT INTO search_fts (search_fts) VALUES ('optimize')");
    const left = JSON.stringify([indexedChunks(db), ftsState(db, "search_fts").tokens]);
    expect(left.toLowerCase()).not.toContain("wayland");
  });

  it("queues the Session when only its verification changes, and drops the old words", () => {
    const { store, db, root } = fixture();
    const id = finalize(store, root, ["zephyr untested"]);
    indexSearch(db);
    expect(isProjectionCurrent(db, SEARCH)).toBe(true);
    const revision = () =>
      db
        .prepare("SELECT MAX(revision) AS r FROM record_changes WHERE entity_type = 'session' AND entity_id = ?")
        .get(id)!.r as number;
    const before = revision() ?? 0;
    db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(
      JSON.stringify({ status: "passed", gaps: ["quokka untested"] }),
      id,
    );
    expect(revision()).toBeGreaterThan(before);
    expect(found(store, "quokka")).toEqual(hit(id));
    expect(found(store, "zephyr")).toEqual(none);
    store.updateSessionVerification(id, { status: "passed", gaps: ["narwhal untested"] }, "web");
    expect(found(store, "narwhal")).toEqual(hit(id));
    expect(found(store, "quokka")).toEqual(none);
    store.updateSessionVerification(id, { status: "passed", gaps: [] }, "web");
    expect(found(store, "narwhal")).toEqual(none);
    check(db);
  });

  it.each([
    ["an empty list", { status: "passed", gaps: [] }, []],
    ["a string", { status: "passed", gaps: "oriole" }, []],
    ["an object", { status: "passed", gaps: { a: "oriole" } }, []],
    ["absent", { status: "passed", summary: "oriole", commands: ["oriole"] }, []],
    ["a list in place of the object", ["oriole"], []],
    ["null", null, []],
    ["mixed items", { status: "passed", gaps: [1, null, { a: "x" }, ["y"], "oriole"] }, []],
    [
      "a NUL and lone surrogates",
      { status: "passed", gaps: ["ab\u0000cd \ud800 \udc00", "ef\ud801"] },
      ["ab\u0000cd \ufffd \ufffd\nef\ufffd"],
    ],
  ])("derives from gaps that are %s", (_, verification, wanted) => {
    const { store, db, root } = fixture();
    const id = finalize(store, root);
    db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(JSON.stringify(verification), id);
    indexSearch(db);
    expect(gapChunks(db)).toEqual(wanted);
    check(db);
  });

  it("derives nothing from a verification that is not JSON", () => {
    const { store, db, root } = fixture();
    const id = finalize(store, root);
    db.prepare("UPDATE sessions SET verification_json = 'not json' WHERE id = ?").run(id);
    indexSearch(db);
    expect(gapChunks(db)).toEqual([]);
  });

  it("indexes a secret in the gaps only as its marker", () => {
    const { store, db, root } = fixture();
    const secret = `ghp_${"Q".repeat(36)}`;
    finalize(store, root, [`leftover ${secret} unchecked`]);
    indexSearch(db);
    expect(gapChunks(db)).toEqual(["leftover [REDACTED:github_token] unchecked"]);
    expect(JSON.stringify([indexedChunks(db), ftsState(db, "search_fts").tokens]).toLowerCase()).not.toContain(
      "qqqqqqqq",
    );
  });

  it("builds a version 1 index again, also after the build was interrupted, to what a build from nothing gives", () => {
    const { store, db, root, open } = fixture();
    const ids = [finalize(store, root, ["gadwall one"]), finalize(store, root, ["gadwall two"]), finalize(store, root)];
    // The index version 1 built: that of the same Sessions without gaps, with nothing queued after it.
    db.exec("CREATE TEMP TABLE kept AS SELECT id, verification_json FROM sessions");
    db.exec("UPDATE sessions SET verification_json = NULL");
    indexSearch(db);
    db.exec(`UPDATE sessions SET verification_json = (SELECT verification_json FROM temp.kept WHERE kept.id = sessions.id);
      DELETE FROM record_changes; UPDATE projection_state SET version = 1 WHERE name = 'search'`);
    expect(gapChunks(db)).toEqual([]);
    store.close();
    stores.splice(stores.indexOf(store), 1);
    let next = open();
    const pending = { state: "pending", projection: "search", reason: "rebuilding" };
    expect(next.recall({ q: "gadwall" })).toMatchObject({ hits: [], completeness: pending });
    runProjectionSlice(next.databaseHandle, SEARCH, "walk", { maxEntities: 1 });
    expect(next.recall({ q: "gadwall" })).toMatchObject({ hits: [], completeness: pending });
    next.close();
    stores.splice(stores.indexOf(next), 1);
    next = open();
    expect(isProjectionCurrent(next.databaseHandle, SEARCH)).toBe(false);
    indexSearch(next.databaseHandle);
    check(next.databaseHandle);
    const resumed = indexedChunks(next.databaseHandle);
    rebuildSearch(next.databaseHandle);
    expect(indexedChunks(next.databaseHandle)).toEqual(resumed);
    const recall = next.recall({ q: "gadwall" });
    expect(recall.outcome === "recall" && recall.hits.map((row) => row.id).sort()).toEqual(ids.slice(0, 2).sort());
  });

  it("finds the gaps of an imported Session", () => {
    const source = fixture();
    const id = finalize(source.store, source.root, ["gadwall untested"]);
    const project = source.store.getSessionById(id)!.projectId;
    const bundle = source.store.exportProjectData({ projectIds: [project] });
    const target = new WorkIntelligenceStore(":memory:");
    stores.push(target);
    indexSearch(target.databaseHandle);
    target.importProjectData({ bundle, remap: [] } as never);
    for (const { id: imported } of target.listProjects()) target.updateProject(imported, { status: "tracked" });
    expect(found(target, "gadwall")).toEqual(hit(id));
  });

  it("no longer finds a secret a redaction took out of the gaps", () => {
    const { store, db, path, directory, root, open } = fixture();
    const id = finalize(store, root, ["placeholder"]);
    const secret = `ghp_${"Z".repeat(36)}`;
    // A value from before the write path masked it.
    db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(
      JSON.stringify({ status: "passed", gaps: [`gadwall ${secret}`] }),
      id,
    );
    expect(found(store, secret)).toEqual(hit(id));
    store.close();
    stores.splice(stores.indexOf(store), 1);
    redactDatabase({ databasePath: path, apply: true, backup: { directory: join(directory, "backups") } });
    const after = open();
    expect(found(after, secret)).toEqual(none);
    expect(found(after, "gadwall")).toEqual(hit(id));
    expect(JSON.stringify(indexedChunks(after.databaseHandle)).toLowerCase()).not.toContain("zzzzzzzz");
  });

  it("does not find the gaps of a project that is not tracked", () => {
    const { store, root } = fixture();
    const id = finalize(store, root, ["gadwall untested"]);
    expect(found(store, "gadwall")).toEqual(hit(id));
    const project = store.getSessionById(id)!.projectId;
    for (const status of ["paused", "ignored"] as const) {
      store.updateProject(project, { status });
      indexSearch(store.databaseHandle);
      expect(store.search("gadwall")).toEqual([]);
      expect(store.searchForAgent("gadwall")).toMatchObject({ hits: [] });
      expect(store.recall({ q: "gadwall" })).toMatchObject({ hits: [] });
      expect(store.recall({ q: "gadwall", projectRoot: root })).toMatchObject({ outcome: "skipped" });
    }
  });
});
