import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StatementSync } from "node:sqlite";
import { DatabaseSync, StatementSync as Statement } from "node:sqlite";
import type { Completeness, KnowledgePageVersionListResult } from "../../packages/core/src/index.js";
import { budgetViolation } from "../../packages/storage/src/query/read-budget.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { afterEach, describe, expect, it } from "vitest";
import { copyRows, at, fixture } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

type CountedStatement = StatementSync & { stat(name: "vmStep"): number; resetStats(): void };

/** `StatementSync.stat` arrived in Node 26.8; older Node has no VM step counter. */
const VM_STEPS = typeof (Statement.prototype as Partial<CountedStatement>).stat === "function";
const LIST_STATEMENT = /SELECT v\.id, v\.version, v\.walk_seq, v\.title, v\.author, v\.created_at/;

const PAGE_LIST_INDEX_MIGRATION = 58;
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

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
    return new Proxy(statement, {
      get(target, property) {
        if (property === "all" || property === "get") return counted(property);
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

function listPlans(db: DatabaseSync, run: (cursor?: string) => KnowledgePageVersionListResult): string[] {
  const first = listed(run());
  const plans: string[] = [];
  for (const cursor of [undefined, cursorOf(first.completeness)!]) {
    const { totals } = withReadProbe(db, () => run(cursor));
    const [sql] = [...totals.bySql.keys()].filter((text) => LIST_STATEMENT.test(text));
    expect(sql).not.toContain("sections_json");
    // Unbound parameters plan as NULL; the plan does not depend on their values.
    plans.push(
      (db.prepare(`EXPLAIN QUERY PLAN ${sql!}`).all() as Array<{ detail: string }>).map((row) => row.detail).join("\n"),
    );
  }
  return plans;
}

/**
 * An analyzed 1.7 file: many pages of one to three versions and one long page, statistics taken before migration 58
 * created the list index (Database maintenance runs ANALYZE), then the upgrade that creates it.
 */
function upgradedAnalyzedFile(): { store: WorkIntelligenceStore; db: DatabaseSync; pageId: string } {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-version-plan-"));
  roots.push(root);
  const databasePath = join(root, "work-intelligence.sqlite");
  const options = { backup: { directory: join(root, "backups") } };
  let pageId: string;
  {
    const store = new WorkIntelligenceStore(databasePath, options);
    const db = (store as unknown as { db: DatabaseSync }).db;
    const projectRoot = join(root, "project");
    const project = store.addProject("Plans", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    store.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
    store.saveKnowledgePage({
      projectRoot,
      slug: "architecture",
      idempotencyKey: "page-1",
      sections: [{ heading: "Window", content: "x".repeat(2000), sourceSessionIds: [] }],
    });
    const page = db.prepare("SELECT * FROM knowledge_pages").get() as Record<string, unknown> & { id: string };
    const version = db.prepare("SELECT * FROM knowledge_page_versions").get() as Record<string, unknown>;
    const addPage = copyRows(db, "knowledge_pages", page);
    const addVersion = copyRows(db, "knowledge_page_versions", version);
    db.exec("BEGIN");
    for (let index = 0; index < 300; index += 1) {
      addPage({ id: `page-${index}`, slug: `topic-${index}`, version: 1 + (index % 3) });
      for (let number = 1; number <= 1 + (index % 3); number += 1)
        addVersion({ id: `pv-${index}-${number}`, page_id: `page-${index}`, version: number, idempotency_key: null });
    }
    for (let number = 2; number <= 30; number += 1)
      addVersion({ id: `long-${number}`, page_id: page.id, version: number, idempotency_key: null });
    db.prepare("UPDATE knowledge_pages SET version = 30 WHERE id = ?").run(page.id);
    db.exec("COMMIT");
    pageId = page.id;
    store.close();
  }
  const raw = new DatabaseSync(databasePath);
  undoMigrationsAfter(raw, PAGE_LIST_INDEX_MIGRATION - 1);
  raw.exec("ANALYZE");
  raw.close();
  const store = new WorkIntelligenceStore(databasePath, options);
  return { store, db: (store as unknown as { db: DatabaseSync }).db, pageId };
}

describe("page version list and by-ID read", () => {
  it("lists summaries without section text and resumes from the cursor", () => {
    const { f, pageId } = pageWithVersions(120);
    const first = listed(f.store.listKnowledgePageVersions(pageId, { limit: 50 }));
    expect(first.versionCount).toBe(120);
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
      // The count comes with the first page only.
      expect(next).not.toHaveProperty("versionCount");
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

  it("reads the first and later pages from the covering index alone, never a version's sections", () => {
    const { f, pageId } = pageWithVersions(200);
    for (const plan of listPlans(f.db, (cursor) =>
      f.store.listKnowledgePageVersions(pageId, cursor ? { limit: 10, cursor } : { limit: 10 }),
    )) {
      expect(plan).toMatch(/SEARCH v USING COVERING INDEX idx_knowledge_page_versions_list/);
      expect(plan).not.toMatch(/TEMP B-TREE/);
    }
  });

  it("keeps the covering index on a file whose statistics are older than the index (an analyzed 1.7 file)", () => {
    const { store, db, pageId } = upgradedAnalyzedFile();
    try {
      for (const plan of listPlans(db, (cursor) =>
        store.listKnowledgePageVersions(pageId, cursor ? { limit: 10, cursor } : { limit: 10 }),
      )) {
        expect(plan).toMatch(/SEARCH v USING COVERING INDEX idx_knowledge_page_versions_list/);
        expect(plan).not.toMatch(/TEMP B-TREE/);
      }
    } finally {
      store.close();
    }
  });

  it("counts the versions in the same snapshot as the first page it lists", () => {
    const root = mkdtempSync(join(tmpdir(), "work-intelligence-version-snapshot-"));
    roots.push(root);
    const databasePath = join(root, "work-intelligence.sqlite");
    const projectRoot = join(root, "project");
    const reader = new WorkIntelligenceStore(databasePath, { backup: { directory: join(root, "backups") } });
    const writer = new WorkIntelligenceStore(databasePath, { backup: { directory: join(root, "backups") } });
    try {
      const project = reader.addProject("Snapshot", projectRoot);
      reader.updateProject(project.id, { status: "tracked" });
      const save = (key: string) => {
        const context = writer.getKnowledgePageContext({ projectRoot, slug: "architecture" });
        if (context.outcome !== "knowledge_page_context") throw new Error(context.outcome);
        writer.saveKnowledgePage({
          projectRoot,
          slug: "architecture",
          idempotencyKey: key,
          reviewToken: context.reviewToken,
          sections: [{ heading: "Window", content: key, sourceSessionIds: [] }],
        });
      };
      reader.requestKnowledgePageUpdate({ projectRoot, slug: "architecture" });
      for (const key of ["v1", "v2", "v3"]) save(key);
      const db = (reader as unknown as { db: DatabaseSync }).db;
      const { id: pageId } = db.prepare("SELECT id FROM knowledge_pages").get() as { id: string };
      // Another process (the MCP server) saves a version right after the list statement has read its rows.
      const original = db.prepare.bind(db);
      db.prepare = ((sql: string) => {
        const statement = original(sql);
        if (!LIST_STATEMENT.test(sql)) return statement;
        return new Proxy(statement, {
          get(target, property) {
            const value: unknown = Reflect.get(target, property, target);
            if (property !== "all") return typeof value === "function" ? value.bind(target) : value;
            return (...args: never[]) => {
              const rows = target.all(...args);
              save("v4");
              return rows;
            };
          },
        });
      }) as DatabaseSync["prepare"];
      const first = listed(reader.listKnowledgePageVersions(pageId));
      delete (db as { prepare?: unknown }).prepare;
      expect(first.versions.map((v) => v.version)).toEqual([3, 2, 1]);
      expect(first.versionCount).toBe(3);
      expect(listed(reader.listKnowledgePageVersions(pageId)).versionCount).toBe(4);
    } finally {
      writer.close();
      reader.close();
    }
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
    const { totals } = withReadProbe(f.db, () => f.store.getKnowledgePageVersion({ pageId, versionId: "rv-31" }));
    const [seek] = [...totals.bySql.keys()].filter((text) => /v\.version < \?/.test(text));
    const plan = (f.db.prepare(`EXPLAIN QUERY PLAN ${seek!}`).all() as Array<{ detail: string }>)
      .map((row) => row.detail)
      .join("\n");
    expect(plan).toMatch(/SEARCH v USING COVERING INDEX idx_knowledge_page_versions_list/);
    expect(plan).not.toMatch(/TEMP B-TREE/);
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
