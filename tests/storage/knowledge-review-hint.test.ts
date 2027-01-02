import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { compileAppliesTo } from "../../packages/storage/src/applies-to-match.js";
import { normalizePath } from "../../packages/storage/src/search-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { openedKnowledge } from "../helpers/opened-knowledge.js";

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
  buildProjections(store);
  stores.push(store);
  const root = trackedProject(store, "Knowledge review fixture");
  const otherRoot = trackedProject(store, "Knowledge review neighbour");
  let minute = 0;
  const record = (projectRoot: string, key: string, appliesTo: string[], extra: { supersedesId?: string } = {}) => {
    minute += 1;
    vi.setSystemTime(new Date(Date.UTC(2026, 5, 1, 8, minute)));
    const result = store.recordKnowledge(
      {
        projectRoot,
        idempotencyKey: `knowledge-review-${key}`,
        kind: "gotcha",
        title: `Synthetic ${key} rule`,
        body: `A fictional rule about ${key}.`,
        appliesTo,
        ...extra,
      },
      "agent",
    );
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

function whole(): [WorkIntelligenceStore, string, string[]] {
  const { store, root } = setup();
  return [store, root, ["packages/shared/src/lease.ts"]];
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
    // The contradiction is a report of its own: no Knowledge record is written.
    expect(updatedAt(after)).toEqual(updatedAt(before));
  });

  it.each(["7", '["packages/shared/src/lease.ts"', '[7,"packages/shared/src/lease.ts"]'])(
    "says that it may leave out one whose files nobody can read: %s",
    (text) => {
      const { store, root, ids } = setup();
      const db = (store as unknown as { db: DatabaseSync }).db;
      const damage = db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id IN (?, ?)");
      damage.run(text, ids.exactNewer, ids.globNarrow);
      const result = finalize(store, root, ["packages/shared/src/lease.ts"], ids);
      expect(result.knowledgeToReview?.map(({ id }) => id)).toEqual([ids.exact, ids.glob]);
      expect(result).toMatchObject({ knowledgeToReviewTotal: 2, knowledgeToReviewTruncated: true });
      expect(finalize(...whole())).not.toHaveProperty("knowledgeToReviewTruncated");
    },
  );

  it("skips Knowledge the Session recorded or gave feedback on, also on a retry", () => {
    const { store, root, ids } = setup();
    const first = finalize(store, root, ["packages/shared/src/lease.ts"], ids);
    const listed = first.knowledgeToReview?.map((item) => item.id) ?? [];
    for (const excluded of [ids.applied, ids.contradicted, ids.replaced, ids.neighbour, ids.unrelated, ids.noScope]) {
      expect(listed).not.toContain(excluded);
    }
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "knowledge-review-own",
        kind: "pattern",
        title: "Synthetic rule recorded by the Session",
        body: "A fictional rule.",
        appliesTo: ["packages/shared/src/lease.ts"],
        sessionId: first.session.id,
      },
      "agent",
    );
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
    const confirmed = store.updateKnowledge({ projectRoot: root, knowledgeId: ids.exact, confirm: true }, "agent");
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
    const exact = openedKnowledge(store, root, ids.exact);
    expect(exact.possiblyStale).toBeUndefined();
    expect(exact.broadChangesSince).toBe(1);

    vi.setSystemTime(new Date("2026-06-01T10:00:00.000Z"));
    expect(finalize(store, root, ["packages/shared/src/lease.ts"])).toMatchObject({
      knowledgeToReview: expect.arrayContaining([expect.objectContaining({ id: ids.exactNewer })]),
    });
  });

  it.each([
    ["a composed pattern and a decomposed file", "notes/r\u00e9sum\u00e9.md", "notes/re\u0301sume\u0301.md"],
    ["a decomposed glob and a composed file", "notes/re\u0301sume\u0301/**", "notes/r\u00e9sum\u00e9/a.md"],
  ])("gives the hint for every rule the Session flags: %s", (_, pattern, file) => {
    const { store, root } = setup();
    const saved = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "spelled",
        kind: "gotcha",
        title: "Synthetic spelled rule",
        body: "A fictional rule.",
        appliesTo: [pattern],
      },
      "agent",
    );
    if (saved.outcome !== "knowledge_recorded") throw new Error("Expected the Knowledge.");
    vi.setSystemTime(new Date("2026-06-01T09:30:00.000Z"));
    const hints = finalize(store, root, [file]).knowledgeToReview;
    expect(openedKnowledge(store, root, saved.knowledge.id)).toHaveProperty("possiblyStale");
    expect(hints).toEqual([expect.objectContaining({ id: saved.knowledge.id })]);
  });

  it("omits the hint when the Session changed no covered file", () => {
    const { store, root } = setup();
    expect(finalize(store, root, [])).not.toHaveProperty("knowledgeToReview");
    expect(finalize(store, root, ["scripts/other.mjs"])).not.toHaveProperty("knowledgeToReview");
  });
});

describe("how many Knowledge items a Session put in doubt", () => {
  const LIMIT = 3;
  function world() {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-06-01T08:00:00.000Z"));
    const store = new WorkIntelligenceStore(":memory:");
    buildProjections(store);
    stores.push(store);
    const root = trackedProject(store, "Counted review fixture");
    const record = (key: string, appliesTo: string[]) => {
      const saved = store.recordKnowledge(
        { projectRoot: root, idempotencyKey: key, kind: "gotcha", title: `Rule ${key}`, body: "Dry.", appliesTo },
        "agent",
      );
      if (saved.outcome !== "knowledge_recorded") throw new Error("Expected the Knowledge.");
      return saved.knowledge.id;
    };
    const finish = () => {
      vi.setSystemTime(new Date("2026-06-01T09:30:00.000Z"));
      return finalize(store, root, ["src/valve.ts"]);
    };
    return { record, finish };
  }

  it.each([
    [0, 0],
    [1, 0],
    [LIMIT, 0],
    [LIMIT + 1, 0],
    [LIMIT + 3, 0],
    [0, LIMIT + 3],
    [LIMIT - 1, 2],
    [LIMIT, 1],
    [LIMIT + 3, LIMIT + 3],
  ])("counts all of %i named by a file and %i by a pattern, and lists the first few", (exact, others) => {
    const { record, finish } = world();
    const named = Array.from({ length: exact }, (_, index) => record(`exact ${index}`, ["src/valve.ts"]));
    const matched = Array.from({ length: others }, (_, index) => record(`glob ${index}`, ["src/**"]));
    // One of another file, and two that name only a part of the path: none of them is listed, so none is counted.
    for (const pattern of ["docs/**", "src", "valve.ts"]) record(pattern, [pattern]);
    const result = finish();
    const total = exact + others;
    expect(result.knowledgeToReviewTotal).toBe(total || undefined);
    expect(result.knowledgeToReviewTruncated).toBeUndefined();
    const listed = (result.knowledgeToReview ?? []).map(({ id }) => id);
    expect(listed).toHaveLength(Math.min(total, LIMIT));
    // A file named as it is goes before one a pattern takes in.
    expect(listed.filter((id) => named.includes(id))).toHaveLength(Math.min(exact, LIMIT));
    expect([...named, ...matched]).toEqual(expect.arrayContaining(listed));
  });
});

describe("what an earlier Session already put in doubt", () => {
  it("counts a file that only a part of a plain path names", () => {
    const review = (extraPatterns: string[]) => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-01T08:00:00.000Z"));
      const store = new WorkIntelligenceStore(":memory:");
      buildProjections(store);
      stores.push(store);
      const root = trackedProject(store, "Narrowing fixture");
      const knowledge = store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: "narrowing-knowledge",
          kind: "gotcha",
          title: "Synthetic suffix rule",
          body: "A fictional rule.",
          appliesTo: ["extremelylongdirectory/veryshort.ts", ...extraPatterns],
        },
        "agent",
      );
      if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      const reviewed = (key: string, minute: number, changedFiles: string[]) => {
        vi.setSystemTime(new Date(Date.UTC(2026, 5, 1, 9, minute)));
        const result = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `narrowing-${key}`,
          title: `Synthetic ${key}`,
          summary: "A fictional change.",
          changedFiles,
          verification: { status: "passed" },
        });
        if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
        return result.knowledgeToReview?.length ?? 0;
      };
      // A touches the rule (the pattern ends with "/veryshort.ts"), so B does not put it newly in doubt.
      return [reviewed("a", 1, ["veryshort.ts"]), reviewed("b", 2, ["extremelylongdirectory/veryshort.ts"])];
    };
    expect(review([])).toEqual([0, 0]);
    expect(review(["a/b"])).toEqual([0, 0]);
  });

  for (const { name, rule, earlier } of [
    { name: "U+0130", rule: "src/Äbcİ.ts", earlier: "src/ÄBCİ.ts" },
    // The Kelvin sign lowercases to "k"; SQLite's lower() leaves it.
    { name: "U+212A", rule: "src/key.ts", earlier: "src/\u212AEY.ts" },
  ]) {
    it(`keeps an earlier Session whose file differs from the rule only by ${name}`, () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date("2026-06-01T08:00:00.000Z"));
      const store = new WorkIntelligenceStore(":memory:");
      buildProjections(store);
      stores.push(store);
      const root = trackedProject(store, "Unicode narrowing fixture");
      const knowledge = store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: "unicode-narrowing-knowledge",
          kind: "gotcha",
          title: "Synthetic unicode rule",
          body: "A fictional rule.",
          appliesTo: [rule],
        },
        "agent",
      );
      if (knowledge.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      expect(compileAppliesTo(normalizePath(rule))(normalizePath(earlier))).toBe(true);
      const reviewed = (key: string, minute: number, changedFiles: string[]) => {
        vi.setSystemTime(new Date(Date.UTC(2026, 5, 1, 9, minute)));
        const result = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `unicode-narrowing-${key}`,
          title: `Synthetic ${key}`,
          summary: "A fictional change.",
          changedFiles,
          verification: { status: "passed" },
        });
        if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
        return result.knowledgeToReview?.length ?? 0;
      };
      // The earlier Session already touched the rule, so the later one does not put it newly in doubt.
      expect([reviewed("earlier", 1, [earlier]), reviewed("later", 2, [rule])]).toEqual([1, 0]);
    });
  }
});
