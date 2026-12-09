import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MAX_STORED_CHANGED_FILES_JSON_BYTES } from "../../packages/storage/src/applies-to-match.js";
import { MAX_SCAN_FRAGMENTS, sessionsSince } from "../../packages/storage/src/knowledge-review-hint.js";
import {
  LIST_SEARCH_CHARGE_FUNCTION,
  runListSearchScan,
  setListSearchScanProbe,
} from "../../packages/storage/src/list-search-scan.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

function trackedProject(store: WorkIntelligenceStore, name: string): string {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-knowledge-review-"));
  tempDirs.push(root);
  const project = store.addProject(name, root);
  store.updateProject(project.id, { status: "tracked" });
  return root;
}

function setup() {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-01T08:00:00.000Z"));
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const root = trackedProject(store, "Knowledge review fixture");
  const otherRoot = trackedProject(store, "Knowledge review neighbour");
  let minute = 0;
  const record = (projectRoot: string, key: string, appliesTo: string[], extra: { supersedesId?: string } = {}) => {
    minute += 1;
    vi.setSystemTime(new Date(Date.UTC(2026, 5, 1, 8, minute)));
    const result = store.recordKnowledge({
      projectRoot,
      idempotencyKey: `knowledge-review-${key}`,
      kind: "gotcha",
      title: `Synthetic ${key} rule`,
      body: `A fictional rule about ${key}.`,
      appliesTo,
      ...extra,
    });
    if (result.outcome !== "knowledge_recorded") throw new Error(`Expected Knowledge ${key}.`);
    return result.knowledge.id;
  };
  const ids = {
    exact: record(root, "exact", ["packages/shared/src/lease.ts"]),
    glob: record(root, "glob", ["docs/**", "packages/shared/**"]),
    directory: record(root, "directory", ["packages/shared"]),
    unrelated: record(root, "unrelated", ["apps/web/**"]),
    suffix: record(root, "suffix", ["src/lease.ts"]),
    exactNewer: record(root, "exact-newer", ["packages/shared/src/lease.ts"]),
    globNarrow: record(root, "glob-narrow", ["packages/shared/src/*.ts"]),
    noScope: record(root, "no-scope", []),
    neighbour: record(otherRoot, "neighbour", ["packages/shared/src/lease.ts"]),
    applied: record(root, "applied", ["packages/shared/src/lease.ts"]),
    contradicted: record(root, "contradicted", ["packages/shared/src/lease.ts"]),
    replaced: record(root, "replaced", ["packages/shared/src/lease.ts"]),
  };
  record(root, "replacement", ["apps/web/**"], { supersedesId: ids.replaced });
  vi.setSystemTime(new Date("2026-06-01T09:00:00.000Z"));
  return { store, root, ids };
}

function finalize(
  store: WorkIntelligenceStore,
  root: string,
  changedFiles: string[],
  ids?: { applied: string; contradicted: string },
) {
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `knowledge-review-finalize-${changedFiles.length}`,
    title: "Synthetic lease change",
    summary: "Changed a fictional lease module.",
    changedFiles,
    verification: { status: "passed" },
    ...(ids ? { appliedKnowledgeIds: [ids.applied], contradictedKnowledgeIds: [ids.contradicted] } : {}),
  });
  if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
  return result;
}

/**
 * The walk back's read before its text stopped depending on the data: one instr() per fragment, and no filter when
 * not narrowed.
 */
function sessionsSinceByFragmentCount(
  db: DatabaseSync,
  projectId: string,
  after: string,
  excludedSessionId: string,
  fragments: readonly string[] | undefined,
): unknown[] {
  // With no fragment the old text did not parse (an OR with nothing after it); an empty OR is false.
  const any = fragments?.length ? fragments.map(() => "instr(lower(changed_files_json), ?) > 0").join(" OR ") : "0";
  return db
    .prepare(
      `SELECT id, completed_at,
              CASE WHEN octet_length(changed_files_json) <= ${MAX_STORED_CHANGED_FILES_JSON_BYTES}
                   THEN changed_files_json END AS changed_files_json
       FROM sessions
       WHERE project_id = ? AND voided_at IS NULL AND completed_at > ? AND id <> ?
         ${fragments ? `AND CASE WHEN NOT ${LIST_SEARCH_CHARGE_FUNCTION}(octet_length(changed_files_json)) OR ${any} THEN 1 ELSE 0 END` : ""}
       ORDER BY completed_at DESC, id DESC`,
    )
    .all(projectId, after, excludedSessionId, ...(fragments ?? []));
}

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("knowledge to review at finalize", () => {
  it("lists Knowledge naming a changed file, exact paths before globs, newest first, at most three", () => {
    const { store, root, ids } = setup();
    const before = store.searchKnowledge({ projectRoot: root, limit: 50 });
    const result = finalize(store, root, ["README.md", "packages/shared/src/lease.ts"], ids);
    const lease = "packages/shared/src/lease.ts";
    expect(result.knowledgeToReview).toEqual([
      { id: ids.exactNewer, title: "Synthetic exact-newer rule", path: lease },
      { id: ids.exact, title: "Synthetic exact rule", path: lease },
      { id: ids.globNarrow, title: "Synthetic glob-narrow rule", path: lease, appliesTo: "packages/shared/src/*.ts" },
    ]);
    const after = store.searchKnowledge({ projectRoot: root, limit: 50 });
    if (before.outcome !== "knowledge" || after.outcome !== "knowledge") throw new Error("Expected Knowledge lists.");
    const updatedAt = (list: typeof after) => list.items.map((item) => [item.id, item.updatedAt]);
    expect(updatedAt(after)).toEqual(updatedAt(before));
  });

  it("skips Knowledge the Session recorded or gave feedback on, also on a retry", () => {
    const { store, root, ids } = setup();
    const first = finalize(store, root, ["packages/shared/src/lease.ts"], ids);
    const listed = first.knowledgeToReview?.map((item) => item.id) ?? [];
    for (const excluded of [ids.applied, ids.contradicted, ids.replaced, ids.neighbour, ids.unrelated, ids.noScope]) {
      expect(listed).not.toContain(excluded);
    }
    const recorded = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: "knowledge-review-own",
      kind: "pattern",
      title: "Synthetic rule recorded by the Session",
      body: "A fictional rule.",
      appliesTo: ["packages/shared/src/lease.ts"],
      sessionId: first.session.id,
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected the Session's own Knowledge.");
    const retry = finalize(store, root, ["packages/shared/src/lease.ts"], ids);
    expect(retry.duplicate).toBe(true);
    expect(retry.knowledgeToReview?.map((item) => item.id)).not.toContain(recorded.knowledge.id);
    expect(retry.knowledgeToReview).toEqual(first.knowledgeToReview);
  });

  it("does not count directory entries or loose path suffixes as naming a file", () => {
    const { store, root, ids } = setup();
    const result = finalize(store, root, ["packages/shared/src/other.ts"]);
    expect(result.knowledgeToReview?.map((item) => item.id)).toEqual([ids.globNarrow, ids.glob]);
  });

  it("skips Knowledge an earlier Session already put in doubt until it is confirmed again", () => {
    const { store, root, ids } = setup();
    vi.setSystemTime(new Date("2026-06-01T09:00:00.000Z"));
    finalize(store, root, ["packages/shared/src/lease.ts"]);
    vi.setSystemTime(new Date("2026-06-01T10:00:00.000Z"));
    expect(finalize(store, root, ["packages/shared/src/lease.ts", "docs/guide.md"])).not.toHaveProperty(
      "knowledgeToReview",
    );
    const confirmed = store.updateKnowledge({ projectRoot: root, knowledgeId: ids.exact, confirm: true });
    expect(confirmed.outcome).toBe("knowledge_updated");
    vi.setSystemTime(new Date("2026-06-01T11:00:00.000Z"));
    expect(finalize(store, root, ["packages/shared/src/lease.ts", "docs/guide.md", "docs/more.md"])).toMatchObject({
      knowledgeToReview: [{ id: ids.exact }],
    });
    const backfilled = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "knowledge-review-backfill",
      title: "Synthetic backfill",
      summary: "Backfilled a fictional lease change.",
      completedAt: "2026-06-01T09:30:00.000Z",
      changedFiles: ["packages/shared/src/lease.ts"],
      verification: { status: "passed" },
    });
    expect(backfilled).not.toHaveProperty("knowledgeToReview");
  });

  it("gives no hint for a Session with more than 20 files, and a broad earlier Session does not hide a later hint", () => {
    const { store, root, ids } = setup();
    const filler = (count: number) => Array.from({ length: count }, (_, index) => `vendor/bulk/file-${index}.ts`);
    vi.setSystemTime(new Date("2026-06-01T09:00:00.000Z"));
    expect(finalize(store, root, ["packages/shared/src/lease.ts", ...filler(20)])).not.toHaveProperty(
      "knowledgeToReview",
    );
    const list = store.searchKnowledge({ projectRoot: root, limit: 50 });
    if (list.outcome !== "knowledge") throw new Error("Expected Knowledge.");
    const exact = list.items.find((item) => item.id === ids.exact);
    expect(exact?.possiblyStale).toBeUndefined();
    expect(exact?.broadChangesSince).toBe(1);

    vi.setSystemTime(new Date("2026-06-01T10:00:00.000Z"));
    expect(finalize(store, root, ["packages/shared/src/lease.ts"])).toMatchObject({
      knowledgeToReview: expect.arrayContaining([expect.objectContaining({ id: ids.exactNewer })]),
    });
  });

  it("omits the hint when the Session changed no covered file", () => {
    const { store, root } = setup();
    expect(finalize(store, root, [])).not.toHaveProperty("knowledgeToReview");
    expect(finalize(store, root, ["scripts/other.mjs"])).not.toHaveProperty("knowledgeToReview");
  });
});

describe("the walk back's read of the Sessions since a time", () => {
  function sessions() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-02T00:00:00.000Z"));
    const store = new WorkIntelligenceStore(":memory:");
    stores.push(store);
    const root = trackedProject(store, "Sessions since fixture");
    const projectId = store.getProjectByRootPath(root)!.id;
    const ids: string[] = [];
    for (let index = 0; index < 24; index += 1) {
      // Every fourth Session lists six files, above the probe's row bound below, so the charge refuses its row.
      const files = Array.from(
        { length: index % 4 === 0 ? 6 : 1 },
        (_, file) => `src/Mod-${index % 5}/file-${index}-${file}.ts`,
      );
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `sessions-since-${index}`,
        title: `Synthetic Session ${index}`,
        summary: "A fictional change.",
        completedAt: new Date(Date.UTC(2026, 5, 1, 9, index)).toISOString(),
        changedFiles: files,
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      ids.push(result.session.id);
    }
    return { db: store.databaseHandle, projectId, after: "2026-06-01T09:02:00.000Z", excluded: ids[20]! };
  }
  const pool = Array.from({ length: MAX_SCAN_FRAGMENTS + 1 }, (_, index) =>
    index % 3 === 0 ? `absent-${index}` : `file-${index}-`,
  );

  it("returns, and charges, what one instr() per fragment did, at 0, 1, the most and more fragments and unnarrowed", () => {
    const { db, projectId, after, excluded } = sessions();
    const probe = { scans: [], maxRowBytes: 120 };
    setListSearchScanProbe(probe);
    try {
      const counts = [0, 1, 2, MAX_SCAN_FRAGMENTS, MAX_SCAN_FRAGMENTS + 1];
      const cases = [...counts.map((count) => pool.slice(0, count)), ["mod-3"], undefined];
      const sizes: number[] = [];
      for (const fragments of cases) {
        const terms = fragments ? fragments.length : 1;
        const read = (rows: () => unknown[]) => runListSearchScan(db, terms, rows, MAX_STORED_CHANGED_FILES_JSON_BYTES);
        const before = read(() => sessionsSinceByFragmentCount(db, projectId, after, excluded, fragments));
        const now = read(() => [...sessionsSince(db, projectId, after, excluded, fragments)]);
        expect(now.value, `fragments ${JSON.stringify(fragments)}`).toEqual(before.value);
        expect(now.scan, `fragments ${JSON.stringify(fragments)}`).toEqual(before.scan);
        sizes.push(now.value.length);
        if (fragments) expect(now.scan.overBound).toBeGreaterThan(0);
        else expect(now.scan.rowsCharged).toBe(0);
      }
      // The cases differ: refused rows only, then narrowed to the matches, and every Session after the time.
      expect(new Set(sizes).size).toBeGreaterThan(3);
      expect(sizes.at(-1)).toBe(20);
    } finally {
      setListSearchScanProbe(undefined);
    }
  });

  it("prepares one text whatever the number of fragments", () => {
    const { db, projectId, after, excluded } = sessions();
    const texts = new Set<string>();
    const prepare = db.prepare.bind(db);
    const spy = vi.spyOn(db, "prepare").mockImplementation((sql: string) => {
      texts.add(sql);
      return prepare(sql);
    });
    const reads: unknown[][] = [];
    try {
      for (const fragments of [pool.slice(0, 1), pool.slice(0, 5), pool.slice(0, MAX_SCAN_FRAGMENTS), undefined])
        reads.push([...sessionsSince(db, projectId, after, excluded, fragments)]);
    } finally {
      spy.mockRestore();
    }
    expect(reads.map((rows) => rows.length)).toEqual([0, 1, 8, 20]);
    expect(texts.size).toBe(1);
  });
});
