// The hand-written file history cases through the product's writers and `getFileHistory`, each list walked at several
// page sizes (#659, #572, #592).
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type {
  Completeness,
  FileHistoryEntry,
  FileHistoryQueryResult,
  FileHistorySessionDigest,
} from "../../packages/core/src/index.js";
import { COMPLETE, type SkippedResult } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections, builtBeforeReads } from "../helpers/build-projections.js";
import { FIXTURES, type Expected, type ListQuery, type Write } from "../helpers/file-history-fixtures.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const PAGE_SIZES = [1, 2, 7, 10];
const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function driver() {
  const directory = makeTemporaryDirectory("file-history-cases-");
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  cleanups.push(() => {
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const db = (store as unknown as { db: DatabaseSync }).db;
  const projects = new Map<string, { id: string; root: string }>();
  const sessions = new Map<string, string>();
  const names = new Map<string, string>();

  const writeRaw = (id: string, step: Write) =>
    db
      .prepare("UPDATE sessions SET changed_files_json = ?, changed_file_changes_json = ? WHERE id = ?")
      .run(JSON.stringify(step.files ?? []), JSON.stringify(step.changes ?? []), id);

  const apply = (step: Write) => {
    const id = step.id === undefined ? undefined : sessions.get(step.id);
    if (step.op === "project") {
      let known = projects.get(step.project!);
      if (!known) {
        const root = join(directory, step.project!);
        mkdirSync(root);
        known = { id: store.addProject(step.project!, root).id, root };
        projects.set(step.project!, known);
      }
      store.updateProject(known.id, { status: (step.status ?? "tracked") as "tracked" | "paused" });
    } else if (step.op === "finalize") {
      const result = store.finalizeSession({
        projectRoot: projects.get(step.project!)!.root,
        idempotencyKey: step.id!,
        title: `Session ${step.id}`,
        summary: "Synthetic.",
        completedAt: step.at,
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: Array.from({ length: step.pending ?? 0 }, (_, index) => `Open item ${index} of ${step.id}`),
        },
        changedFiles: step.raw ? [] : (step.files ?? []),
        changedFileChanges: step.raw ? [] : (step.changes ?? []),
        verification: { status: (step.status ?? "passed") as "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
      sessions.set(step.id!, result.session.id);
      names.set(result.session.id, step.id!);
      if (step.raw) writeRaw(result.session.id, step);
    } else if (step.op === "files") {
      if (step.raw) writeRaw(id!, step);
      else
        store.updateSessionMetadata({
          sessionId: id!,
          changedFiles: step.files!,
          changedFilesMode: "replace",
          changedFileChanges: step.changes ?? [],
        });
    } else {
      store.setSessionVoid({ sessionId: id!, voided: step.op === "void", reason: "Synthetic." });
    }
    // A fixture's writes are more than one read's bounded catch-up applies.
    buildProjections(store);
  };

  const read = (
    query: ListQuery,
    paths: string[],
    limit: number,
    cursor?: string,
  ): FileHistoryQueryResult | SkippedResult =>
    store.getFileHistory({
      projectRoot: projects.get(query.project)!.root,
      paths,
      match: query.mode,
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    });

  /** The pages of one list from a cursor to its end. */
  const rest = (query: ListQuery, limit: number, from: string) => {
    const items: FileHistorySessionDigest[] = [];
    let cursor: string | undefined = from;
    let completeness: Completeness = COMPLETE;
    while (cursor !== undefined) {
      const page = read(query, [query.path], limit, cursor);
      if (page.outcome !== "file_history_page") throw new Error(page.outcome);
      items.push(...page.items);
      completeness = page.completeness;
      cursor = "nextCursor" in completeness ? completeness.nextCursor : undefined;
    }
    return { items, completeness };
  };

  /** One list walked to its end: the first page's entry, and every digest listed. */
  const walk = (query: ListQuery, limit: number) => {
    const first = read(query, [query.path], limit);
    if (first.outcome !== "file_history") return { outcome: first.outcome };
    const file: FileHistoryEntry = first.files[0]!;
    const { completeness } = file.recent;
    const more = "nextCursor" in completeness ? completeness.nextCursor : undefined;
    const after = more === undefined ? { items: [], completeness } : rest(query, limit, more);
    const { items } = after;
    return { outcome: first.outcome, file, items: [...file.recent.items, ...items], completeness: after.completeness };
  };

  const keys = (ids: ReadonlyArray<{ id?: string }>) => ids.map((each) => names.get(each.id!)!);
  return { apply, read, walk, rest, keys, names };
}

type Driver = ReturnType<typeof driver>;

function check(d: Driver, expected: Expected) {
  const query = { project: expected.project, path: expected.path, mode: expected.mode };
  for (const limit of PAGE_SIZES) {
    const walked = d.walk(query, limit);
    if (expected.outcome) {
      expect(walked.outcome).toBe(expected.outcome);
      continue;
    }
    const { file, items, completeness } = walked as Required<typeof walked>;
    const label = `${expected.mode} ${expected.path.slice(0, 80)} by ${limit}`;
    expect(d.keys(items), label).toEqual(expected.members);
    expect(file.totals.sessions, label).toBe(expected.members!.length);
    expect(
      Object.values(file.totals.verification).reduce((a, b) => a + b, 0),
      label,
    ).toBe(file.totals.sessions);
    if (expected.verification) expect(file.totals.verification, label).toEqual(expected.verification);
    if (expected.pending !== undefined) expect(file.totals.pendingItems, label).toBe(expected.pending);
    if (expected.attention) {
      const late = expected.attention.filter((id) => !d.keys(file.recent.items).includes(id));
      expect(d.keys(file.attention), label).toEqual(late.slice(0, 3));
      expect(file.attention.length + file.omitted.attention, label).toBe(late.length);
    }
    if (expected.spellings) {
      expect((file.spellings ?? []).map((each) => each.path).sort(), label).toEqual([...expected.spellings].sort());
    }
    if (expected.hints) {
      const hints = Object.fromEntries(
        items.flatMap((item) => {
          if (!item.renamedFrom || "omitted" in item.renamedFrom) return [];
          const { cursor, ...hint } = item.renamedFrom;
          const name = d.names.get(item.id!)!;
          expect(cursor === undefined, label).toBe(hint.uncertain);
          // What the cursor reads is the old path's own list after the renaming Session.
          if (cursor !== undefined) {
            const old = { ...query, path: hint.previousPaths[0]! };
            const list = d.keys(d.walk(old, limit).items!);
            expect(list, label).toContain(name);
            expect(d.keys(d.rest(old, limit, cursor).items), label).toEqual(list.slice(list.indexOf(name) + 1));
          }
          return [[name, hint]];
        }),
      );
      expect(hints, label).toEqual(expected.hints);
    }
    if (expected.complete !== undefined) expect(completeness.state === "complete", label).toBe(expected.complete);
  }
}

/** #572: the hint's path and cursor, copied, read the file's earlier Sessions and nothing of the name's later use. */
function checkEarlier(d: Driver, expected: Expected) {
  const { via, members } = expected.earlier!;
  const all = d.walk(expected, 10) as Required<ReturnType<Driver["walk"]>>;
  const renamed = all.items.find((item) => d.names.get(item.id!) === via)!;
  const { previousPaths, cursor } = renamed.renamedFrom as { previousPaths: string[]; cursor: string };
  expect(d.keys(d.rest({ ...expected, path: previousPaths[0]! }, 10, cursor).items)).toEqual(members);
}

describe("file history cases", () => {
  it.each(FIXTURES.map((fixture) => [fixture.name, fixture] as const))(
    "case: %s",
    { timeout: 60_000 },
    (_name, fixture) => {
      const d = driver();
      for (const entry of fixture.script) {
        if ("op" in entry) d.apply(entry);
        else if ("expect" in entry) {
          check(d, entry.expect);
          if (entry.expect.earlier) checkEarlier(d, entry.expect);
        } else if ("expectFiles" in entry) {
          const { project, mode, paths, ids } = entry.expectFiles;
          const result = d.read({ project, mode, path: paths[0]! }, paths, 7);
          if (result.outcome !== "file_history") throw new Error(result.outcome);
          expect(result.files.map((file) => d.keys(file.recent.items))).toEqual(ids);
        } else {
          const { from, others } = entry.expectRefused;
          const first = d.read(from, [from.path], 1);
          if (first.outcome !== "file_history") throw new Error(first.outcome);
          const completeness = first.files[0]!.recent.completeness;
          if (!("nextCursor" in completeness)) throw new Error("No cursor to test.");
          for (const other of others) {
            expect(d.read(other, [other.path], 1, completeness.nextCursor).outcome).toBe("invalid_cursor");
          }
        }
      }
    },
  );
});
