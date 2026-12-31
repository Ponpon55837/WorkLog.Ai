import type { StatementSync } from "node:sqlite";
import { type DatabaseSync, StatementSync as Statement } from "node:sqlite";
import type { Completeness, KnowledgePageVersionListResult } from "../../packages/core/src/index.js";
import { budgetViolation } from "../../packages/storage/src/query/read-budget.js";
import { readVersionSummaries } from "../../packages/storage/src/knowledge-page-versions.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { describe, expect, it } from "vitest";
import { copyRows, at, fixture } from "../helpers/repro-fixture.js";

type CountedStatement = StatementSync & { stat(name: "vmStep"): number; resetStats(): void };

/** `StatementSync.stat` arrived in Node 26.8; older Node has no VM step counter. */
const VM_STEPS = typeof (Statement.prototype as Partial<CountedStatement>).stat === "function";
const LIST_STATEMENT = /SELECT v\.id, v\.version, v\.walk_seq, v\.title, v\.author, v\.created_at/;

function cursorOf(completeness: Completeness): string | undefined {
  return "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function listed(result: KnowledgePageVersionListResult) {
  if (result.outcome !== "knowledge_page_version_list") throw new Error(result.outcome);
  return result;
}

function pageWithVersions(count: number, options: { content?: string; sessions?: number } = {}) {
  const f = fixture();
  const owner = f.project("versions");
  const session = f.finalize(owner, "v-0", { completedAt: at(1), files: ["src/page.ts"] });
  f.store.requestKnowledgePageUpdate({ projectRoot: owner.root, slug: "architecture" });
  f.store.saveKnowledgePage({
    projectRoot: owner.root,
    slug: "architecture",
    idempotencyKey: "page-1",
    sections: [{ heading: "Window", content: options.content ?? "x".repeat(2000), sourceSessionIds: [session] }],
  });
  const page = f.db.prepare("SELECT * FROM knowledge_pages WHERE project_id = ?").get(owner.id) as { id: string };
  const template = f.db.prepare("SELECT * FROM knowledge_page_versions WHERE page_id = ?").get(page.id) as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "knowledge_page_versions", template);
  for (let version = 2; version <= count; version += 1)
    add({ id: `rv-${version}`, page_id: page.id, version, idempotency_key: null, created_at: at(version) });
  f.db.prepare("UPDATE knowledge_pages SET version = ? WHERE id = ?").run(count, page.id);
  // Sessions after the page's coverage: the freshness derivation reads each of them; the version list must not.
  for (let index = 0; index < (options.sessions ?? 0); index += 1)
    f.finalize(owner, `later-${index}`, { completedAt: at(400, index % 24), files: [`src/later-${index}.ts`] });
  return { f, owner, pageId: page.id, session };
}

/** VM steps per statement text, summed over its executions, while `run` runs. */
function vmStepsOf(db: DatabaseSync, run: () => unknown): Map<string, number> {
  const steps = new Map<string, number>();
  const original = db.prepare.bind(db);
  db.prepare = ((sql: string) => {
    const statement = original(sql) as CountedStatement;
    const counted =
      (method: "all" | "get") =>
      (...args: never[]) => {
        statement.resetStats();
        const result = (statement[method] as (...values: never[]) => unknown)(...args);
        steps.set(sql, (steps.get(sql) ?? 0) + statement.stat("vmStep"));
        return result;
      };
    // A keyset page pulls its rows with `iterate` (`takePage`): its steps are read when the walk ends or is closed.
    const iterated = (...args: never[]) => {
      statement.resetStats();
      const rows = (statement.iterate as (...values: never[]) => Iterator<unknown>)(...args);
      let recorded = false;
      const record = () => {
        if (recorded) return;
        recorded = true;
        steps.set(sql, (steps.get(sql) ?? 0) + statement.stat("vmStep"));
      };
      return {
        next() {
          const next = rows.next();
          if (next.done) record();
          return next;
        },
        return(value?: unknown) {
          record();
          return rows.return?.(value) ?? { done: true, value };
        },
        [Symbol.iterator]() {
          return this;
        },
      };
    };
    return new Proxy(statement, {
      get(target, property) {
        if (property === "all" || property === "get") return counted(property);
        if (property === "iterate") return iterated;
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === "function" ? (value as (...values: unknown[]) => unknown).bind(target) : value;
      },
    });
  }) as DatabaseSync["prepare"];
  try {
    run();
  } finally {
    delete (db as { prepare?: unknown }).prepare;
  }
  return steps;
}

function listSteps(db: DatabaseSync, run: () => unknown): number {
  const found = [...vmStepsOf(db, run)].filter(([sql]) => LIST_STATEMENT.test(sql));
  if (found.length !== 1) throw new Error(`Expected one list statement, saw ${found.length}`);
  return found[0]![1];
}

describe("page version list and by-ID read", () => {
  it("lists summaries without section text and resumes from the cursor", () => {
    const { f, pageId } = pageWithVersions(120);
    const first = listed(f.store.listKnowledgePageVersions(pageId, { limit: 50 }));
    expect(first.total).toBe(120);
    expect(f.store.countKnowledgePageVersions(pageId)).toEqual({
      outcome: "knowledge_page_version_count",
      pageId,
      versionCount: 120,
    });
    expect(first.versions).toHaveLength(50);
    expect(Object.keys(first.versions[0]!).sort()).toEqual(["author", "createdAt", "id", "title", "version"]);
    expect(first).not.toHaveProperty("page");
    expect(first).not.toHaveProperty("sources");
    expect(JSON.stringify(first)).not.toContain("xxxxxxxx");
    expect(first.versions.map((v) => v.version)).toEqual(Array.from({ length: 50 }, (_, i) => 120 - i));
    const seen = [...first.versions];
    let state = first.completeness;
    for (let cursor = cursorOf(state); cursor !== undefined; cursor = cursorOf(state)) {
      const next = listed(f.store.listKnowledgePageVersions(pageId, { cursor, limit: 100 }));
      expect(next).not.toHaveProperty("total");
      seen.push(...next.versions);
      state = next.completeness;
    }
    expect(seen.map((v) => v.version)).toEqual(Array.from({ length: 120 }, (_, i) => 120 - i));
  });

  it("walks every version exactly once, newest first, at any page size", () => {
    for (const count of [60, 200]) {
      const { f, pageId } = pageWithVersions(count);
      const stored = (
        f.db
          .prepare("SELECT id FROM knowledge_page_versions WHERE page_id = ? ORDER BY version DESC, walk_seq DESC")
          .all(pageId) as Array<{ id: string }>
      ).map((row) => row.id);
      for (const limit of [1, 7, 50, 100]) {
        const ids: string[] = [];
        let result = listed(f.store.listKnowledgePageVersions(pageId, { limit }));
        ids.push(...result.versions.map((v) => v.id));
        for (let cursor = cursorOf(result.completeness); cursor !== undefined; cursor = cursorOf(result.completeness)) {
          result = listed(f.store.listKnowledgePageVersions(pageId, { cursor, limit }));
          ids.push(...result.versions.map((v) => v.id));
        }
        expect(ids, `${count} versions, limit ${limit}`).toEqual(stored);
      }
    }
  });

  it("does the same work whatever the project's Session history", () => {
    const few = pageWithVersions(12, { sessions: 40 });
    const many = pageWithVersions(12, { sessions: 400 });
    const measure = ({ f, pageId }: typeof few) =>
      withReadProbe(f.db, () => f.store.listKnowledgePageVersions(pageId, { limit: 10 })).totals;
    const small = measure(few);
    const large = measure(many);
    expect(large.executions).toBe(small.executions);
    expect(large.rows).toBe(small.rows);
    for (const sql of [...small.bySql.keys(), ...large.bySql.keys()]) expect(sql).not.toMatch(/\bsessions\b/);
  });

  it("returns limit + 1 list rows whatever the page's version total", () => {
    for (const count of [12, 200]) {
      const { f, pageId } = pageWithVersions(count);
      const { totals } = withReadProbe(f.db, () => f.store.listKnowledgePageVersions(pageId, { limit: 10 }));
      const list = [...totals.bySql].filter(([sql]) => LIST_STATEMENT.test(sql));
      expect(
        list.map(([, entry]) => entry.rows),
        `${count} versions`,
      ).toEqual([11]);
    }
  });

  it("stays inside the page budget when every version is a full page of text", () => {
    const { f, pageId } = pageWithVersions(200, { content: "知".repeat(7_900) });
    const { value, totals } = withReadProbe(f.db, () => f.store.listKnowledgePageVersions(pageId));
    expect(listed(value).versions).toHaveLength(50);
    expect(budgetViolation("knowledgePage.versions", 50, totals)).toBeUndefined();
  });

  it("counts the page's versions once, beside a first page that is not all of them", () => {
    const counts = (pageId: string, f: ReturnType<typeof fixture>, cursor?: string) => {
      const { value, totals } = withReadProbe(f.db, () =>
        f.store.listKnowledgePageVersions(pageId, cursor === undefined ? {} : { cursor }),
      );
      return { list: listed(value), counted: [...totals.bySql.keys()].filter((sql) => /COUNT\(/i.test(sql)).length };
    };
    for (const [versions, counted] of [
      [1, 0],
      [50, 0],
      [51, 1],
      [500, 1],
    ] as const) {
      const { f, pageId } = pageWithVersions(versions);
      const first = counts(pageId, f);
      expect([first.list.total, first.counted], `${versions} versions`).toEqual([versions, counted]);
      const cursor = cursorOf(first.list.completeness);
      if (cursor === undefined) continue;
      const later = counts(pageId, f, cursor);
      expect([later.list.total, later.counted], `${versions} versions, page 2`).toEqual([undefined, 0]);
    }
  });

  it("counts the page's versions as rows, also when an import skipped numbers", () => {
    const { f, owner, pageId } = pageWithVersions(60);
    f.db.prepare("DELETE FROM knowledge_page_versions WHERE id = 'rv-30'").run();
    expect(listed(f.store.listKnowledgePageVersions(pageId)).total).toBe(59);
    expect(f.store.countKnowledgePageVersions(pageId)).toMatchObject({ versionCount: 59 });
    expect(f.store.countKnowledgePageVersions("00000000-0000-0000-0000-000000000000").outcome).toBe("not_found");
    f.store.updateProject(owner.id, { status: "ignored" });
    expect(f.store.countKnowledgePageVersions(pageId).outcome).toBe("skipped");
  });

  it("reports not_found for an unknown page and invalid_cursor for a bad cursor", () => {
    const { f, pageId } = pageWithVersions(60);
    const other = f.store.listKnowledgePageVersions("00000000-0000-0000-0000-000000000000");
    expect(other.outcome).toBe("not_found");
    const wrong = f.store.listKnowledgePageVersions(pageId, { cursor: "not-a-cursor" });
    expect(wrong.outcome).toBe("invalid_cursor");
  });

  it("reads version 1 of a 60-version page by ID, with its own sources", () => {
    const { f, pageId, session } = pageWithVersions(60);
    const result = f.store.getKnowledgePageVersion({ pageId, versionId: "rv-2" });
    if (result.outcome !== "knowledge_page_version") throw new Error(result.outcome);
    expect(result.version.version).toBe(2);
    expect(result.isCurrent).toBe(false);
    expect(result.sources.map((source) => source.id)).toEqual([session]);
    const first = f.db
      .prepare("SELECT id FROM knowledge_page_versions WHERE page_id = ? AND version = 1")
      .get(pageId) as { id: string };
    const one = f.store.getKnowledgePageVersion({ pageId, versionId: first.id });
    expect(one.outcome).toBe("knowledge_page_version");
    const current = f.store.getKnowledgePageVersion({ pageId, versionId: "rv-60" });
    expect(current).toMatchObject({ outcome: "knowledge_page_version", isCurrent: true });
  });

  it("names the version before the one it reads, whatever list page that version is on", () => {
    const { f, pageId } = pageWithVersions(60);
    const first = f.db
      .prepare("SELECT id FROM knowledge_page_versions WHERE page_id = ? AND version = 1")
      .get(pageId) as { id: string };
    expect(f.store.getKnowledgePageVersion({ pageId, versionId: "rv-60" })).toMatchObject({
      previousVersionId: "rv-59",
    });
    expect(f.store.getKnowledgePageVersion({ pageId, versionId: "rv-2" })).toMatchObject({
      previousVersionId: first.id,
    });
    expect(f.store.getKnowledgePageVersion({ pageId, versionId: first.id })).not.toHaveProperty("previousVersionId");
    // An imported history may skip numbers: the one before is the next lower number there is.
    f.db.prepare("DELETE FROM knowledge_page_versions WHERE id = 'rv-30'").run();
    expect(f.store.getKnowledgePageVersion({ pageId, versionId: "rv-31" })).toMatchObject({
      previousVersionId: "rv-29",
    });
    // Its plan in every statistics state: knowledge-page-version-plans.test.ts.
  });

  it("does not find a version of another page", () => {
    const a = pageWithVersions(3);
    const other = a.f.project("other");
    a.f.store.requestKnowledgePageUpdate({ projectRoot: other.root, slug: "architecture" });
    a.f.store.saveKnowledgePage({
      projectRoot: other.root,
      slug: "architecture",
      idempotencyKey: "page-2",
      sections: [{ heading: "Other", content: "y", sourceSessionIds: [] }],
    });
    const otherPage = a.f.db.prepare("SELECT id FROM knowledge_pages WHERE project_id = ?").get(other.id) as {
      id: string;
    };
    expect(a.f.store.getKnowledgePageVersion({ pageId: otherPage.id, versionId: "rv-2" }).outcome).toBe("not_found");
  });

  it("skips pages of a project that is no longer tracked", () => {
    const { f, owner, pageId } = pageWithVersions(3);
    f.store.updateProject(owner.id, { status: "ignored" });
    expect(f.store.listKnowledgePageVersions(pageId).outcome).not.toBe("knowledge_page_version_list");
    expect(f.store.getKnowledgePageVersion({ pageId, versionId: "rv-2" }).outcome).not.toBe("knowledge_page_version");
  });

  it("refuses a cursor whose version row was renumbered by an import", () => {
    const { f, pageId } = pageWithVersions(60);
    const first = listed(f.store.listKnowledgePageVersions(pageId));
    const cursor = cursorOf(first.completeness);
    if (cursor === undefined) throw new Error("expected partial");
    // The row the cursor stood on (version 11) now carries another number.
    f.db.prepare("UPDATE knowledge_page_versions SET version = 1000 WHERE page_id = ? AND version = 11").run(pageId);
    expect(f.store.listKnowledgePageVersions(pageId, { cursor })).toMatchObject({
      outcome: "invalid_cursor",
      reason: "version_renumbered",
    });
  });

  it("answers not_found, not a renumbered cursor, when the page is deleted after the caller found it", () => {
    const { f, pageId } = pageWithVersions(30);
    const first = listed(f.store.listKnowledgePageVersions(pageId, { limit: 10 }));
    const cursor = cursorOf(first.completeness);
    if (cursor === undefined) throw new Error("expected partial");
    // The deletion commits between the service's page check and the cursor check: the reader sees only the latter.
    f.db.exec("BEGIN");
    f.db.prepare("DELETE FROM knowledge_page_versions WHERE page_id = ?").run(pageId);
    f.db.prepare("DELETE FROM knowledge_pages WHERE id = ?").run(pageId);
    f.db.exec("COMMIT");
    expect(readVersionSummaries(f.db, pageId, { cursor })).toEqual({ outcome: "not_found" });
  });
});

describe("page version list snapshot", () => {
  /** Whether a transaction was open at each execution of a statement matching `pattern` while `run` ran. */
  function inTransaction(db: DatabaseSync, pattern: RegExp, run: () => unknown): boolean[] {
    const seen: boolean[] = [];
    const original = db.prepare.bind(db);
    db.prepare = ((sql: string) => {
      const statement = original(sql);
      if (!pattern.test(sql)) return statement;
      // Keyset pages pull their rows with `iterate` (`takePage`).
      for (const method of ["all", "get", "iterate"] as const) {
        const read = statement[method].bind(statement) as (...values: never[]) => unknown;
        (statement as unknown as Record<string, unknown>)[method] = (...values: never[]) => {
          seen.push(db.isTransaction);
          return read(...values);
        };
      }
      return statement;
    }) as DatabaseSync["prepare"];
    try {
      run();
    } finally {
      delete (db as { prepare?: unknown }).prepare;
    }
    return seen;
  }

  const CURSOR_CHECK = /SELECT version FROM knowledge_page_versions WHERE walk_seq = \?/;

  it("reads a later page's cursor check and its rows in one transaction, and a first page with its count", () => {
    const { f, pageId } = pageWithVersions(30);
    const first = listed(f.store.listKnowledgePageVersions(pageId, { limit: 10 }));
    const cursor = cursorOf(first.completeness);
    if (cursor === undefined) throw new Error("expected partial");
    const both = new RegExp(`${CURSOR_CHECK.source}|${LIST_STATEMENT.source}`);
    expect(inTransaction(f.db, both, () => f.store.listKnowledgePageVersions(pageId, { limit: 10, cursor }))).toEqual([
      true,
      true,
    ]);
    const counted = new RegExp(`${LIST_STATEMENT.source}|COUNT\\(`);
    expect(inTransaction(f.db, counted, () => f.store.listKnowledgePageVersions(pageId, { limit: 10 }))).toEqual([
      true,
      true,
    ]);
  });
});

describe.skipIf(!VM_STEPS)(
  `page version list VM steps${VM_STEPS ? "" : " (VM steps unavailable: StatementSync.stat needs Node 26.8 or later)"}`,
  () => {
    // One more list row costs this many steps: the bound a larger page's read may differ by.
    function stepsPerRow(db: DatabaseSync, run: (limit: number) => unknown): number {
      run(10);
      return listSteps(db, () => run(10)) - listSteps(db, () => run(9));
    }

    it("does not grow with the page's version total on the first page", () => {
      const small = pageWithVersions(12);
      const large = pageWithVersions(200);
      const first = (p: typeof small) => (limit: number) => p.f.store.listKnowledgePageVersions(p.pageId, { limit });
      // The first execution of a connection also loads the schema; measure warm.
      first(small)(10);
      first(large)(10);
      const perRow = stepsPerRow(small.f.db, first(small));
      expect(perRow).toBeGreaterThan(0);
      const smallSteps = listSteps(small.f.db, () => first(small)(10));
      const largeSteps = listSteps(large.f.db, () => first(large)(10));
      expect(largeSteps, `12 versions ${smallSteps}, 200 versions ${largeSteps}`).toBeLessThanOrEqual(
        smallSteps + perRow,
      );
    });

    it("counts in steps that grow by a few for each version, and by none for another page's", () => {
      const countSteps = ({ f, pageId }: ReturnType<typeof pageWithVersions>) => {
        f.store.countKnowledgePageVersions(pageId);
        const steps = [...vmStepsOf(f.db, () => f.store.countKnowledgePageVersions(pageId))];
        return steps.find(([sql]) => /COUNT\(/i.test(sql))![1];
      };
      const [one, fifty, many] = [pageWithVersions(1), pageWithVersions(50), pageWithVersions(500)];
      const steps = [one, fifty, many].map(countSteps) as [number, number, number];
      const perVersion = (steps[1] - steps[0]) / 49;
      expect(perVersion, `1, 50, 500 versions: ${steps.join(", ")}`).toBeLessThanOrEqual(4);
      expect(steps[2] - steps[0]).toBe(perVersion * 499);
      const other = many.f.db.prepare("SELECT * FROM knowledge_pages WHERE id = ?").get(many.pageId)!;
      copyRows(many.f.db, "knowledge_pages", other)({ id: "other", slug: "other" });
      many.f.db.prepare("UPDATE knowledge_page_versions SET page_id = 'other' WHERE version > 50").run();
      // One step more than a page alone in the table: the walk ends on the other page's first row.
      expect(countSteps(many)).toBeLessThanOrEqual(steps[1] + 1);
    });

    it("does not grow with the version total or the cursor's depth on a later page", () => {
      const small = pageWithVersions(12);
      const large = pageWithVersions(200);
      const cursorAfter = (p: typeof small, skip: number) =>
        cursorOf(listed(p.f.store.listKnowledgePageVersions(p.pageId, { limit: skip })).completeness)!;
      const later = (p: typeof small, cursor: string) => (limit: number) =>
        p.f.store.listKnowledgePageVersions(p.pageId, { cursor, limit });
      const smallCursor = cursorAfter(small, 1);
      later(small, smallCursor)(10);
      const perRow = stepsPerRow(small.f.db, later(small, smallCursor));
      const smallSteps = listSteps(small.f.db, () => later(small, smallCursor)(10));
      for (const skip of [1, 100, 188]) {
        const cursor = cursorAfter(large, skip);
        later(large, cursor)(10);
        const largeSteps = listSteps(large.f.db, () => later(large, cursor)(10));
        expect(largeSteps, `cursor after ${skip}: ${largeSteps} vs ${smallSteps}`).toBeLessThanOrEqual(
          smallSteps + perRow,
        );
      }
    });
  },
);
