import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { omitWhenComplete, windowCut, type Completeness, type WindowId } from "../../packages/core/src/index.js";
import { setListSearchScanProbe } from "../../packages/storage/src/list-search-scan.js";
import { WINDOW_REGISTRY } from "../../packages/storage/src/query/window-registry.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { isStampColumn } from "../helpers/stamp-invariant.js";

/**
 * One place says that something was left unread: `completeness`, on the object the scan belongs to (R1). Each case
 * reads a window at its limit and one past it; the window's cut and the absence of the old flags must flip together.
 * The `flags` stream adds the remaining windows and the set equality with WINDOW_REGISTRY.
 */
interface AgreementCase {
  window: WindowId;
  /** The registry's limit, which window-registry.test.ts checks against the source; a probed case sets its own. */
  limit: number;
  /** The completeness the window speaks through, read after `n` records the window would see. */
  read?(n: number): { completeness: Completeness | undefined; result: object };
  /** Fields that said the same before `completeness` and must be gone. */
  removed?: readonly string[];
  /** A window whose limit is too large or too slow to seed here has its own test file naming it. */
  coveredBy?: string;
}

function registryLimit(id: WindowId): number {
  return WINDOW_REGISTRY.find((entry) => entry.id === id)!.limit;
}

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const cleanups: Array<() => void> = [];

afterEach(() => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function trackedStore() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-06-01T08:00:00.000Z"));
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  const root = mkdtempSync(join(tmpdir(), "wi-completeness-agreement-"));
  cleanups.push(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const project = store.addProject("Synthetic agreement", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, root, db: (store as unknown as { db: DatabaseSync }).db };
}

/** `count` pending items from one earlier Session, all matching the task "lease renewal". */
function pendingItems(count: number) {
  const { store, root, db } = trackedStore();
  const source = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "source",
    title: "Synthetic source",
    summary: "Left fictional lease work.",
    changedFiles: ["src/lease.ts"],
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Check lease renewal 0"] },
    verification: { status: "passed" },
  });
  if (source.outcome !== "finalized") throw new Error("Expected the source Session.");
  const columns = (db.prepare("PRAGMA table_info(outstanding_items)").all() as Array<{ name: string }>)
    .map((column) => column.name)
    .filter((name) => !isStampColumn(name));
  const values = columns.map((name) =>
    name === "id"
      ? "id || '-' || n.x"
      : name === "position"
        ? "n.x"
        : name === "text"
          ? "text || ' copy ' || n.x"
          : name,
  );
  db.prepare(
    `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < ?)
     INSERT INTO outstanding_items (${columns.join(", ")}) SELECT ${values.join(", ")} FROM outstanding_items CROSS JOIN n`,
  ).run(count - 1);
  vi.setSystemTime(new Date("2026-06-01T09:00:00.000Z"));
  return { store, root };
}

const CASES: readonly AgreementCase[] = [
  {
    window: "outstanding.relatedPending",
    limit: registryLimit("outstanding.relatedPending"),
    removed: ["truncated"],
    read: (n) => {
      const { store, root } = pendingItems(n);
      const context = store.getContext(root, { task: "lease renewal" });
      if (context.outcome !== "context") throw new Error("Expected context.");
      const list = context.relevant!.outstandingItems!;
      // The Agent's form keeps the list's completeness only when it is not complete.
      expect("completeness" in (omitWhenComplete(list) as object)).toBe(
        n > registryLimit("outstanding.relatedPending"),
      );
      return { completeness: list.completeness, result: list };
    },
  },
  {
    window: "search.pathRowBytes",
    // Probed: the per-path cap is set to the length of the stored path at this limit.
    limit: 1,
    removed: ["appliesToScanTruncated"],
    read: (n) => {
      const { store, root } = trackedStore();
      const recorded = store.recordKnowledge({
        projectRoot: root,
        idempotencyKey: "path-rule",
        kind: "gotcha",
        title: "Synthetic path rule",
        body: "Fictional body.",
        references: [`src/loom/${"p".repeat(n)}.ts`],
      });
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      // The per-path cap set to the length of the stored path at `limit`; a directory query compares every path under it.
      setListSearchScanProbe({ scans: [], maxRowBytes: "src/loom/p.ts".length });
      cleanups.push(() => setListSearchScanProbe(undefined));
      const result = store.searchKnowledgeForAgent({ projectRoot: root, q: "src/loom zqxjvkw" });
      if (result.outcome !== "knowledge") throw new Error("Expected a Knowledge search.");
      expect(result.match).not.toBe("strict");
      return { completeness: result.completeness, result };
    },
  },
  {
    window: "timeline.sessions",
    // The caller's page size.
    limit: 2,
    removed: ["truncated"],
    read: (n) => {
      const { store, root } = trackedStore();
      for (let index = 0; index < n; index += 1) {
        vi.setSystemTime(new Date(Date.UTC(2026, 5, 1, 9, index)));
        const saved = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `timeline-${index}`,
          title: `Synthetic ${index}`,
          summary: "Fictional work.",
          changedFiles: [],
          verification: { status: "passed" },
        });
        if (saved.outcome !== "finalized") throw new Error("Expected a Session.");
      }
      const result = store.getTimeline({ projectRoot: root, from: "2026-06-01", to: "2026-06-01", limit: 2 });
      if (result.outcome !== "timeline") throw new Error("Expected a timeline.");
      return { completeness: result.completeness, result };
    },
  },
  {
    window: "report.sessions",
    limit: registryLimit("report.sessions"),
    coveredBy: "tests/storage/report-custom.test.ts",
  },
  {
    window: "search.weightedReferences",
    limit: registryLimit("search.weightedReferences"),
    coveredBy: "tests/storage/weighted-path-knowledge.test.ts",
  },
  {
    window: "search.weightedPaths",
    limit: registryLimit("search.weightedPaths"),
    coveredBy: "tests/storage/weighted-path-knowledge.test.ts",
  },
  {
    window: "knowledge.appliesTo.match",
    limit: registryLimit("knowledge.appliesTo.match"),
    coveredBy: "tests/storage/applies-to-candidates.test.ts",
  },
];

describe("completeness agrees with each window it reports", () => {
  for (const testCase of CASES.filter((candidate) => candidate.read)) {
    it.each([
      [testCase.limit, false],
      [testCase.limit + 1, true],
    ])(`${testCase.window}: %i seen records cut the read: %s`, (n, cut) => {
      const { completeness, result } = testCase.read!(n);
      const hit = windowCut(completeness, testCase.window);
      if (testCase.window === "timeline.sessions") {
        // A paged list: the cut is the next page, resumable by its cursor.
        expect(completeness?.state === "partial" && "nextCursor" in completeness).toBe(cut);
      } else {
        expect(hit !== undefined).toBe(cut);
      }
      for (const field of testCase.removed ?? []) expect(result, field).not.toHaveProperty(field);
    });
  }

  it("points each window covered elsewhere at a test that names it", () => {
    for (const testCase of CASES.filter((candidate) => candidate.coveredBy)) {
      const path = join(repositoryRoot, testCase.coveredBy!);
      expect(existsSync(path), testCase.coveredBy).toBe(true);
      expect(readFileSync(path, "utf8"), testCase.window).toContain(testCase.window);
    }
  });
});
