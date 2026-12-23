import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  KnowledgePageContextResult,
  KnowledgePageSection,
  ProjectDataExport,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { compareSqlText } from "../../packages/storage/src/sql-text-order.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { currentReviewToken } from "../helpers/knowledge-page-fixture.js";

// #696: every comparison of a page position with a Session follows SQLite's order, `(completed_at, id)` in BINARY
// (UTF-8 bytes). Import does not check the shape of a Session id, so ids that differ in letter case or carry non-ASCII
// characters reach the page's position.

const SLUG = "architecture";
const ITEM = "A verified fact about the fictional harbor that is long enough to be cut at the preview limit.".repeat(2);
const WORK_SUMMARY = {
  outcomes: [ITEM, ITEM],
  scope: [ITEM, ITEM],
  decisions: [ITEM, ITEM],
  verification: [ITEM, ITEM],
  nextSteps: [ITEM, ITEM],
};
const TIED = 30;
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function at(dayOfMonth: number, hour = 10): string {
  return new Date(Date.UTC(2030, 10, dayOfMonth, hour)).toISOString();
}

function sessionId(prefix: string, index: number): string {
  return `${prefix}0000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

/**
 * A written page on `target`, whose Sessions come from `source` through an import that renames their ids, so a test
 * chooses ids a finalize would never write.
 */
function importedPage() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 10, 28));
  const root = mkdtempSync(join(tmpdir(), "wi-sql-text-order-"));
  tempDirs.push(root);
  mkdirSync(join(root, "harbor"));
  const projectRoot = canonicalizeProjectRoot(join(root, "harbor"));
  const source = new WorkIntelligenceStore(":memory:");
  const target = new WorkIntelligenceStore(":memory:");
  stores.push(source, target);
  const project = source.addProject("Harbor", projectRoot);
  source.updateProject(project.id, { status: "tracked" });
  const db = (target as unknown as { db: DatabaseSync }).db;
  const renamed = new Map<string, string>();
  let finalized = 0;
  const finalize = (completedAt: string, id?: string) => {
    finalized += 1;
    const key = `s-${finalized}`;
    const result = source.finalizeSession({
      projectRoot,
      idempotencyKey: key,
      title: `Session ${key.padEnd(16, "-").slice(0, 16)}`,
      summary: `${key} summary.`,
      workSummary: WORK_SUMMARY,
      changedFiles: [],
      completedAt,
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    if (id !== undefined) renamed.set(result.session.id, id);
    return id ?? result.session.id;
  };
  const bundle = (): ProjectDataExport => {
    let text = JSON.stringify(source.exportProjectData({ type: "project", projectId: project.id }));
    for (const [from, to] of renamed) text = text.replaceAll(from, to);
    return JSON.parse(text) as ProjectDataExport;
  };
  const bring = () => {
    target.importProjectData({ bundle: bundle() });
    target.updateProject(project.id, { status: "tracked" });
  };
  const routing = finalize(at(10));
  bring();
  const sections: KnowledgePageSection[] = [
    { heading: "Routing", content: "Routes live in one file.", sourceSessionIds: [routing] },
  ];
  let saves = 0;
  const read = (): KnowledgePageContextResult => target.getKnowledgePageContext({ projectRoot, slug: SLUG });
  const saveFull = () => {
    saves += 1;
    target.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
    const context = read();
    if (context.outcome !== "knowledge_page_context" || !("mode" in context) || context.mode !== "full") {
      throw new Error("Expected a full read.");
    }
    const saved = target.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: `save-${saves}`,
      sections,
      reviewToken: context.reviewToken,
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    return new Set(context.sessions.map((session) => session.id));
  };
  const newSessionCount = () => {
    const listed = target.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error("Expected pages.");
    return listed.items.find((item) => item.slug === SLUG)!.newSessionCount;
  };
  /** The page's position: the checked cursor when it is later than the coverage, by SQL's own comparison. */
  const position = () =>
    db
      .prepare(
        `SELECT CASE WHEN s.id IS NOT NULL AND (s.completed_at, s.id) > (p.covered_through_completed_at, p.covered_through_session_id)
                THEN s.completed_at ELSE p.covered_through_completed_at END AS completedAt,
                CASE WHEN s.id IS NOT NULL AND (s.completed_at, s.id) > (p.covered_through_completed_at, p.covered_through_session_id)
                THEN s.id ELSE p.covered_through_session_id END AS id
         FROM knowledge_pages p LEFT JOIN sessions s ON s.id = p.checked_through_session_id WHERE p.slug = ?`,
      )
      .get(SLUG) as { completedAt: string; id: string };
  /** The Sessions after the page's position, in SQL's order. */
  const afterPosition = () => {
    const { completedAt, id } = position();
    return (
      db
        .prepare(
          `SELECT id FROM sessions WHERE project_id = ? AND (completed_at, id) > (?, ?) ORDER BY completed_at, id`,
        )
        .all(project.id, completedAt, id) as Array<{ id: string }>
    ).map((row) => row.id);
  };
  return {
    target,
    project,
    projectRoot,
    db,
    finalize,
    bundle,
    bring,
    read,
    saveFull,
    newSessionCount,
    position,
    afterPosition,
  };
}

// The first id of each family sorts first in SQLite's BINARY order and later in the order of a wrong comparison:
// localeCompare puts "a" before "F" before "z" and "Ā" before "é"; UTF-16 code units (`<`) put "😀" (a surrogate pair,
// 0xD83D) before U+FFFF, while UTF-8 puts U+FFFF (EF BF BF) before "😀" (F0 9F 98 80). The newest Sessions of a family
// with a `tail` take it, so a wrong comparison puts the first id inside the window's range.
const FAMILIES: ReadonlyArray<{ name: string; first: string; rest: string; tail?: string }> = [
  { name: "letter case", first: "F", rest: "a" },
  { name: "letter case, inside the window's range", first: "F", rest: "a", tail: "z" },
  { name: "é before Ā", first: "é", rest: "Ā" },
  { name: "U+FFFF before U+1F600", first: "\uFFFF", rest: "😀" },
];
const TAIL_FROM = 21;

function familyId(family: (typeof FAMILIES)[number], index: number): string {
  if (index === 0) return sessionId(family.first, index);
  return sessionId(index >= TAIL_FROM && family.tail ? family.tail : family.rest, index);
}

describe("a page position follows SQLite's text order (#696)", () => {
  for (const family of FAMILIES) {
    it(`keeps every Session a full read left out after the position, and converges (${family.name})`, () => {
      const page = importedPage();
      page.saveFull();
      const before = page.position();
      const ids = Array.from({ length: TIED }, (_, index) => page.finalize(at(13), familyId(family, index)));
      page.bring();
      const sqlOrder = page.afterPosition();
      expect(sqlOrder[0]).toBe(ids[0]);
      expect(new Set(sqlOrder)).toEqual(new Set(ids));

      const delivered = page.saveFull();
      const undelivered = ids.filter((id) => !delivered.has(id));
      expect(undelivered).toContain(ids[0]);
      expect(page.position()).toEqual(before);
      expect(page.afterPosition()).toEqual(expect.arrayContaining(undelivered));
      expect(page.newSessionCount()).toBeGreaterThanOrEqual(undelivered.length);

      const seen = new Set(delivered);
      let previous = page.position();
      for (let round = 0; round <= TIED && page.newSessionCount() > 0; round += 1) {
        const review = page.read();
        if (review.outcome !== "knowledge_page_context" || !("mode" in review) || review.mode !== "review") {
          throw new Error("Expected a review read.");
        }
        for (const session of review.sessions) seen.add(session.id);
        const last = review.sessions.filter((session) => session.reasons?.includes("new")).at(-1);
        const checked = page.target.markKnowledgePageChecked({
          projectRoot: page.projectRoot,
          slug: SLUG,
          reviewToken: review.reviewToken,
          ...(last ? { throughSessionId: last.id } : {}),
        });
        expect(checked.outcome).toBe("knowledge_page_checked");
        const now = page.position();
        expect(compareSqlText(now.completedAt, previous.completedAt) || compareSqlText(now.id, previous.id)).not.toBe(
          -1,
        );
        previous = now;
      }
      expect(page.newSessionCount()).toBe(0);
      for (const id of ids) expect(seen.has(id), id).toBe(true);
    });
  }

  for (const family of FAMILIES) {
    it(`counts new Sessions from a position inside a run of one completion time as SQL does (${family.name})`, () => {
      const page = importedPage();
      page.saveFull();
      const ids = [
        ...Array.from({ length: 10 }, (_, index) => page.finalize(at(13), familyId(family, index))),
        page.finalize(at(14), sessionId("b", 10)),
      ];
      page.bring();
      expect(page.afterPosition()).toEqual(ids);
      for (const through of [ids[0]!, ids[1]!, ids[4]!, ids[9]!]) {
        const checked = page.target.markKnowledgePageChecked({
          projectRoot: page.projectRoot,
          slug: SLUG,
          throughSessionId: through,
          reviewToken: currentReviewToken(page.target, page.projectRoot, SLUG),
        });
        expect(checked.outcome).toBe("knowledge_page_checked");
        expect(page.position().id).toBe(through);
        expect(page.newSessionCount()).toBe(page.afterPosition().length);
      }
    });
  }

  for (const [local, imported, kept] of [
    ["F", "a", "a"],
    ["a", "F", "a"],
  ] as const) {
    it(`merges an imported checked cursor of the same completion time by SQL's order (local ${local}, imported ${imported})`, () => {
      const page = importedPage();
      page.saveFull();
      const ids = { F: page.finalize(at(13), sessionId("F", 1)), a: page.finalize(at(13), sessionId("a", 2)) };
      page.bring();
      const setCursor = (id: string) =>
        page.db
          .prepare(
            `UPDATE knowledge_pages SET checked_through_session_id = ?1, covered_through_session_id = ?1,
               covered_through_completed_at = (SELECT completed_at FROM sessions WHERE id = ?1)
             WHERE slug = ?2`,
          )
          .run(id, SLUG);
      // The export is the target's own page with only the cursor changed, so the bodies match and only the cursor merges.
      const exported = page.target.exportProjectData({ type: "project", projectId: page.project.id });
      const pageRow = (exported.tables.knowledge_pages ?? []).find((row) => row.slug === SLUG)!;
      pageRow.checked_through_session_id = ids[imported];
      pageRow.covered_through_session_id = ids[imported];
      pageRow.covered_through_completed_at = at(13);
      setCursor(ids[local]);
      page.target.importProjectData({ bundle: exported, strategy: "newer-wins" });
      const cursor = page.db
        .prepare("SELECT checked_through_session_id AS id FROM knowledge_pages WHERE slug = ?")
        .get(SLUG) as { id: string };
      expect(cursor.id).toBe(ids[kept]);
    });
  }
});

describe("compareSqlText", () => {
  const VALUES = [
    "",
    "a",
    "A",
    "ab",
    "aB",
    "F",
    "f",
    "Z",
    "é",
    "é",
    "Ā",
    "",
    "￿",
    "😀",
    "😀a",
    "a😀",
    "2030-11-13T10:00:00.000Z",
    "2030-11-13T10:00:00.001Z",
  ];

  function sqliteSigns(): number[] {
    const db = new DatabaseSync(":memory:");
    try {
      const statement = db.prepare("SELECT (? > ?) - (? < ?) AS sign");
      return VALUES.flatMap((left) =>
        VALUES.map((right) => (statement.get(left, right, left, right) as { sign: number }).sign),
      );
    } finally {
      db.close();
    }
  }

  const signs = (compare: (left: string, right: string) => number) =>
    VALUES.flatMap((left) => VALUES.map((right) => Math.sign(compare(left, right))));

  it("orders every pair as SQLite's BINARY collation does", () => {
    expect(signs(compareSqlText)).toEqual(sqliteSigns());
  });

  it("rejects the comparisons it replaces: localeCompare and UTF-16 code units", () => {
    expect(signs((left, right) => left.localeCompare(right))).not.toEqual(sqliteSigns());
    expect(signs((left, right) => (left < right ? -1 : left > right ? 1 : 0))).not.toEqual(sqliteSigns());
  });
});
