import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
let day = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2032, 0, (day += 1), 9));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const tick = () => vi.setSystemTime(Date.now() + 60_000);

function machine(projectId?: string) {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-report-retry-")));
  directories.push(parent);
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  if (!projectId) {
    projectId = store.addProject("Fictional project", root).id;
    store.updateProject(projectId, { status: "tracked" });
  }
  return { store, db: (store as unknown as { db: DatabaseSync }).db, root, projectId };
}

type Machine = ReturnType<typeof machine>;

function load(to: Machine, from: Machine, path: ImportPath) {
  tick();
  const bundle = structuredClone(from.store.exportProjectData({ type: "project", projectId: from.projectId }));
  const remap = [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }];
  const result = to.store.importProjectData(importInputThrough(path, bundle, { remap, strategy: "newer-wins" }));
  to.store.updateProject(to.projectId, { status: "tracked" });
  expect(result.conflictDetails).toEqual([]);
  return result;
}

/** Two machines holding one report request that was cancelled. */
function cancelledOnBoth(path: ImportPath) {
  const a = machine();
  const created = a.store.createReportSynthesisRequest({
    period: "day",
    date: "2026-01-02",
    timeZone: "UTC",
    projectId: a.projectId,
  });
  if (created.outcome !== "report_synthesis_request") throw new Error(created.outcome);
  tick();
  a.store.cancelReportSynthesisRequest(created.request.id);
  const b = machine(a.projectId);
  load(b, a, path);
  return { a, b, requestId: created.request.id };
}

function retry(m: Machine, requestId: string): string {
  tick();
  const result = m.store.retryReportSynthesisRequest(requestId);
  expect(result).toMatchObject({ outcome: "report_synthesis_request_retried", duplicate: false });
  if (result.outcome !== "report_synthesis_request_retried") throw new Error(result.outcome);
  return result.request.id;
}

function save(m: Machine, requestId: string, title: string): string {
  tick();
  const saved = m.store.saveReportSummary({
    requestId,
    title,
    executiveSummary: "A fictional period.",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [],
    generatedByAgent: "codex",
    promptVersion: "report-synthesis-v2",
  });
  if (saved.outcome !== "report_summary_saved") throw new Error(saved.outcome);
  return saved.summary.id;
}

/** Every request, less the number each machine gives its own rows. */
function requests(m: Machine) {
  return m.db
    .prepare("SELECT * FROM report_synthesis_requests ORDER BY id")
    .all()
    .map((row) => ({ ...row, walk_seq: undefined }) as Record<string, unknown>);
}

function summaryIds(m: Machine): unknown[] {
  return m.db
    .prepare("SELECT id FROM report_summaries ORDER BY id")
    .all()
    .map((row) => row.id);
}

function exchange(a: Machine, b: Machine, path: ImportPath) {
  for (let round = 0; round < 2; round += 1) {
    load(a, b, path);
    load(b, a, path);
  }
  expect(load(a, b, path).changed).toBe(false);
}

describe("the retry of a report request on two machines", () => {
  it("has an id that is a function of the retried request", () => {
    const { a, requestId } = cancelledOnBoth("bundle");
    const id = retry(a, requestId);
    expect(id).toMatch(/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
    expect(id.replaceAll("-", "")).toBe(
      createHash("sha256").update(`report-retry:${requestId}`).digest("hex").slice(0, 32),
    );
  });

  it.each(IMPORT_PATHS)("is one request with both summaries after an exchange (%s)", (path) => {
    const { a, b, requestId } = cancelledOnBoth(path);
    const id = retry(a, requestId);
    expect(retry(b, requestId)).toBe(id);
    const saved = [save(a, id, "From A"), save(b, id, "From B")].sort();
    exchange(a, b, path);

    expect(requests(a)).toEqual(requests(b));
    expect(requests(a).map((row) => [row.id, row.status])).toEqual(
      [
        [requestId, "cancelled"],
        [id, "completed"],
      ].sort(),
    );
    expect(summaryIds(a)).toEqual(saved);
    expect(summaryIds(b)).toEqual(saved);
  });

  it.each(IMPORT_PATHS)("stays one request when one machine has only started its retry (%s)", (path) => {
    const { a, b, requestId } = cancelledOnBoth(path);
    const id = retry(a, requestId);
    const summary = save(a, id, "From A");
    retry(b, requestId);
    exchange(a, b, path);

    expect(requests(a)).toEqual(requests(b));
    expect(requests(b).find((row) => row.id === id)).toMatchObject({ status: "completed" });
    expect(summaryIds(b)).toEqual([summary]);
  });

  it.each(IMPORT_PATHS)("holds for the retry of a retry (%s)", (path) => {
    const { a, b, requestId } = cancelledOnBoth(path);
    const ids = [a, b].map((m) => {
      const first = retry(m, requestId);
      tick();
      m.store.cancelReportSynthesisRequest(first);
      return [first, retry(m, first)];
    });
    expect(ids[1]).toEqual(ids[0]);
    expect(new Set([requestId, ...ids[0]!]).size).toBe(3);
    const saved = [save(a, ids[0]![1]!, "From A"), save(b, ids[0]![1]!, "From B")].sort();
    exchange(a, b, path);

    expect(requests(a)).toEqual(requests(b));
    expect(requests(a)).toHaveLength(3);
    expect(summaryIds(a)).toEqual(saved);
    expect(summaryIds(b)).toEqual(saved);
  });
});
