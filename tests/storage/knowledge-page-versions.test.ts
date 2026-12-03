import type { Completeness } from "../../packages/core/src/index.js";
import { describe, expect, it } from "vitest";
import { copyRows, at, fixture } from "../helpers/repro-fixture.js";

function cursorOf(completeness: Completeness): string | undefined {
  return "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function pageWithVersions(count: number) {
  const f = fixture();
  const owner = f.project("versions");
  const session = f.finalize(owner, "v-0", { completedAt: at(1), files: ["src/page.ts"] });
  f.store.requestKnowledgePageUpdate({ projectRoot: owner.root, slug: "architecture" });
  f.store.saveKnowledgePage({
    projectRoot: owner.root,
    slug: "architecture",
    idempotencyKey: "page-1",
    sections: [{ heading: "Window", content: "x".repeat(2000), sourceSessionIds: [session] }],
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
  return { f, owner, pageId: page.id, session };
}

describe("page version list and by-ID read", () => {
  it("lists summaries without section text and resumes from the cursor", () => {
    const { f, pageId } = pageWithVersions(120);
    const first = f.store.listVersionSummaries({ pageId, limit: 50 });
    if (first.outcome !== "knowledge_page_version_list") throw new Error(first.outcome);
    expect(first.versionCount).toBe(120);
    expect(first.versions).toHaveLength(50);
    expect(first.versions[0]).toMatchObject({ version: 120, sectionCount: 1 });
    expect(first.versions[0]!.contentChars).toBeGreaterThan(2000);
    expect(JSON.stringify(first.versions)).not.toContain("xxxxxxxx");
    expect(first.versions.map((v) => v.version)).toEqual(Array.from({ length: 50 }, (_, i) => 120 - i));
    const seen = [...first.versions];
    let state = first.completeness;
    for (let cursor = cursorOf(state); cursor !== undefined; cursor = cursorOf(state)) {
      const next = f.store.listVersionSummaries({ pageId, cursor, limit: 100 });
      if (next.outcome !== "knowledge_page_version_list") throw new Error(next.outcome);
      // The count comes with the first page only.
      expect(next).not.toHaveProperty("versionCount");
      seen.push(...next.versions);
      state = next.completeness;
    }
    expect(seen.map((v) => v.version)).toEqual(Array.from({ length: 120 }, (_, i) => 120 - i));
  });

  it("continues the full read from its own cursor", () => {
    const { f, pageId } = pageWithVersions(60);
    const full = f.store.listKnowledgePageVersions(pageId);
    if (full.outcome !== "knowledge_page_versions") throw new Error(full.outcome);
    expect(full.versions.items).toHaveLength(50);
    const cursor = cursorOf(full.versions.completeness);
    if (cursor === undefined) throw new Error("expected partial");
    const rest = f.store.listVersionSummaries({ pageId, cursor });
    if (rest.outcome !== "knowledge_page_version_list") throw new Error(rest.outcome);
    expect(rest.versions.map((v) => v.version)).toEqual([10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
    expect(rest.completeness.state).toBe("complete");
  });

  it("reports not_found for an unknown page and invalid_cursor for a bad cursor", () => {
    const { f, pageId } = pageWithVersions(60);
    const full = f.store.listKnowledgePageVersions(pageId);
    if (full.outcome !== "knowledge_page_versions") throw new Error("setup");
    const other = f.store.listVersionSummaries({ pageId: "00000000-0000-0000-0000-000000000000" });
    expect(other.outcome).toBe("not_found");
    const wrong = f.store.listVersionSummaries({ pageId, cursor: "not-a-cursor" });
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
    expect(f.store.listVersionSummaries({ pageId }).outcome).not.toBe("knowledge_page_version_list");
    expect(f.store.getKnowledgePageVersion({ pageId, versionId: "rv-2" }).outcome).not.toBe("knowledge_page_version");
  });

  it("refuses a cursor whose version row was renumbered by an import", () => {
    const { f, pageId } = pageWithVersions(60);
    const full = f.store.listKnowledgePageVersions(pageId);
    const cursor = full.outcome === "knowledge_page_versions" ? cursorOf(full.versions.completeness) : undefined;
    if (cursor === undefined) throw new Error("expected partial");
    // The row the cursor stood on (version 11) now carries another number.
    f.db.prepare("UPDATE knowledge_page_versions SET version = 1000 WHERE page_id = ? AND version = 11").run(pageId);
    expect(f.store.listVersionSummaries({ pageId, cursor })).toMatchObject({
      outcome: "invalid_cursor",
      reason: "version_renumbered",
    });
  });
});
