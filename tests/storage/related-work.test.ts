import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { isStampColumn } from "../helpers/stamp-invariant.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const resources: Array<{ store: WorkIntelligenceStore; root: string }> = [];

function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2026, 8, 7, 12));
  const root = makeTemporaryDirectory("wi-attention-");
  const projectRoot = join(root, "orchard");
  const otherRoot = join(root, "apiary");
  mkdirSync(projectRoot);
  mkdirSync(otherRoot);
  const databasePath = join(root, "fictional.sqlite");
  const store = builtBeforeReads(new WorkIntelligenceStore(databasePath));
  resources.push({ store, root });
  const project = store.addProject("Orchard", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const other = store.addProject("Apiary", otherRoot);
  store.updateProject(other.id, { status: "tracked" });
  function finalize(
    key: string,
    options: {
      root?: string;
      decisions?: number;
      openItems?: string[];
      missing?: boolean;
      files?: string[];
      contradicted?: string[];
    } = {},
  ) {
    vi.setSystemTime(Date.now() + 60_000);
    const result = store.finalizeSession({
      projectRoot: options.root ?? projectRoot,
      idempotencyKey: key,
      title: `Fictional ${key}`,
      summary: "Saved fictional work.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: Array.from({ length: options.decisions ?? 0 }, (_, i) => ({
          text: `Fictional decision ${key}-${i}`,
          origin: "agent_autonomous" as const,
        })),
        verification: [],
        nextSteps: options.openItems ?? [],
      },
      ...(!options.missing ? { changedFiles: options.files ?? [], verification: { status: "passed" as const } } : {}),
      ...(options.contradicted ? { contradictedKnowledgeIds: options.contradicted } : {}),
    });
    if (result.outcome !== "finalized") throw new Error("Expected fixture Session");
    return result.session;
  }
  /** Its changed files as an import or an older version may have left them: the product's own writer tidies a list. */
  function record(id: string, files: string[]) {
    const db = new DatabaseSync(databasePath);
    db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run(JSON.stringify(files), id);
    db.close();
  }
  return { store, projectRoot, otherRoot, project, other, databasePath, finalize, record };
}

afterEach(() => {
  vi.useRealTimers();
  for (const { store, root } of resources.splice(0)) {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

describe("related work candidate boundaries", () => {
  it("deduplicates normalized paths, scores overlap then Jaccard, excludes cross-project and existing links", () => {
    const { store, project, otherRoot, finalize } = setup();
    const focus = finalize("focus", { files: ["src/a.ts", "src/b.ts"] });
    const small = finalize("small", { files: ["./SRC/a.ts:12", "src/b.ts", "src/b.ts"] });
    const large = finalize("large", { files: ["src/a.ts", "src/b.ts", "src/c.ts"] });
    const linked = finalize("linked", { files: ["src/a.ts", "src/b.ts"] });
    store.linkSessions({ sessionId: linked.id, relatedSessionId: focus.id, relation: "related", linked: true }, "web");
    finalize("other", { root: otherRoot, files: ["src/a.ts", "src/b.ts"] });
    const hidden = finalize("void", { files: ["src/a.ts"] });
    store.setSessionVoid({ sessionId: hidden.id, voided: true, reason: "Fixture" });
    const result = store.getRelatedWork(focus.id);
    expect(result.items.map((item) => item.id)).toEqual([small.id, large.id]);
    expect(result.items[0]).toMatchObject({ sharedCount: 2, sharedPaths: ["src/a.ts", "src/b.ts"] });
    expect(result.coverage.partial).toBe(false);
    expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(20_000);
    store.updateProject(project.id, { status: "paused" });
    expect(store.getRelatedWork(focus.id)).toMatchObject({
      state: "unavailable",
      reason: "source_unavailable",
      items: [],
    });
  });
  it("reports unavailable inputs and picks at most five deterministic candidates", () => {
    const { store, finalize } = setup();
    expect(store.getRelatedWork("missing").state).toBe("unavailable");
    expect(store.getRelatedWork(finalize("unknown", { missing: true }).id).reason).toBe("files_unconfirmed");
    expect(store.getRelatedWork(finalize("empty").id).reason).toBe("no_files");
    expect(
      store.getRelatedWork(finalize("wide", { files: Array.from({ length: 21 }, (_, i) => `src/${i}.ts`) }).id).reason,
    ).toBe("too_many_files");
    const focus = finalize("focus", { files: ["src/a.ts"] });
    const candidates = Array.from({ length: 8 }, (_, i) => finalize(`candidate-${i}`, { files: ["src/a.ts"] }));
    expect(store.getRelatedWork(focus.id).items.map((row) => row.id)).toEqual(
      candidates
        .reverse()
        .slice(0, 5)
        .map((row) => row.id),
    );
    store.updateSessionMetadata({ sessionId: candidates[0]!.id, changedFiles: ["src/changed.ts"] });
    expect(store.getRelatedWork(focus.id).items.map((row) => row.id)).not.toContain(candidates[0]!.id);
  });
  it("considers every Session that shares a file, however many", () => {
    const { store, finalize, databasePath } = setup();
    const focus = finalize("focus", { files: ["src/hot.ts", "src/cold.ts"] });
    const oldest = finalize("oldest", { files: ["src/hot.ts", "src/cold.ts"] });
    const newer = finalize("newer", { files: ["src/hot.ts"] });
    const db = new DatabaseSync(databasePath);
    try {
      const source = db.prepare("SELECT * FROM sessions WHERE id=?").get(newer.id)!;
      const columns = Object.keys(source).filter((column) => !isStampColumn(column));
      const insert = db.prepare(
        `INSERT INTO sessions (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`,
      );
      db.exec("BEGIN");
      for (let i = 0; i < 3000; i++)
        insert.run(...columns.map((key) => (key === "id" || key === "idempotency_key" ? `hot-${i}` : source[key]!)));
      db.exec("COMMIT");
    } finally {
      db.close();
    }
    const result = store.getRelatedWork(focus.id);
    expect(result.coverage).toEqual({ partial: false, examined: 3002 });
    expect(result.items.map((item) => item.id)).toEqual([oldest.id, newer.id, "hot-0", "hot-1", "hot-10"]);
  });
  it("no longer names a Session after it is deleted", () => {
    const { store, finalize } = setup();
    const focus = finalize("focus", { files: ["src/a.ts"] });
    const other = finalize("other", { files: ["src/a.ts"] });
    expect(store.getRelatedWork(focus.id).items).toHaveLength(1);
    store.setSessionVoid({ sessionId: other.id, voided: true, reason: "Fixture" });
    store.deleteSession(other.id);
    expect(store.getRelatedWork(focus.id)).toMatchObject({ coverage: { partial: false, examined: 0 }, items: [] });
  });

  it.each([".", "./.", "..", "../..", "./"])("does not take the folder %s for a file two Sessions share", (folder) => {
    const { store, finalize, record } = setup();
    const focus = finalize("focus", { files: ["src/a.ts"] });
    const other = finalize("other", { files: ["src/b.ts"] });
    record(focus.id, [folder, "src/a.ts"]);
    record(other.id, [folder, "src/b.ts"]);
    expect(store.getRelatedWork(focus.id)).toMatchObject({ state: "ready", items: [] });
    record(focus.id, [folder]);
    expect(store.getRelatedWork(focus.id)).toMatchObject({ state: "unavailable", items: [] });
  });

  it.each([
    ["the root and a doubled separator", (root: string) => `${root}//src/a.ts`],
    ["white space outside ASCII after it", () => "src/a.ts\u00a0"],
  ])("finds a file stored with %s", (_, spelled) => {
    const { store, projectRoot, finalize, record } = setup();
    const focus = finalize("focus", { files: ["src/a.ts"] });
    const other = finalize("other", { files: ["src/b.ts"] });
    record(other.id, [spelled(projectRoot)]);
    expect(store.getRelatedWork(focus.id).items.map(({ id }) => id)).toEqual([other.id]);
  });

  // `.//tmp/orchard/src/a.ts` is relative, as POSIX resolves it, and the path index holds it as `tmp/orchard/src/a.ts`.
  // Without the drive letter on Windows: no relative path there holds one.
  it("does not take a path below ./ for one below the root", () => {
    const { store, projectRoot, finalize, record } = setup();
    const focus = finalize("focus", { files: ["src/a.ts"] });
    const other = finalize("other", { files: ["src/b.ts"] });
    record(other.id, [`./${projectRoot.replace(/^[a-z]:/iu, "")}/src/a.ts`]);
    expect(store.getRelatedWork(focus.id)).toMatchObject({ state: "ready", items: [] });
  });

  // `normalizePath` strips a leading "<project name>/" from a changed file, so the name is an input of the answer (#672).
  it("compares a name-prefixed path by the project's name at the time of the read", () => {
    const { store, project, finalize } = setup();
    const prefixed = finalize("prefixed", { files: ["orchard/src/shared.ts"] });
    const plain = finalize("plain", { files: ["src/shared.ts"] });
    expect(store.getRelatedWork(plain.id).items.map((item) => item.id)).toEqual([prefixed.id]);
    store.updateProject(project.id, { name: "Grove" });
    expect(store.getRelatedWork(plain.id).items).toEqual([]);
    store.updateProject(project.id, { name: "Orchard" });
    expect(store.getRelatedWork(plain.id).items.map((item) => item.id)).toEqual([prefixed.id]);
  });
});
