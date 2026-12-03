// Reproduction of #655, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { fixture, copyRows, at } from "../../helpers/repro-fixture.js";

describe("#655", () => {
  it("#655: lists every version of a page, not only the newest 50", () => {
    const f = fixture();
    const owner = f.project("versions");
    const session = f.finalize(owner, "v-0", { completedAt: at(1), files: ["src/page.ts"] });
    f.store.requestKnowledgePageUpdate({ projectRoot: owner.root, slug: "architecture" });
    const saved = f.store.saveKnowledgePage({
      projectRoot: owner.root,
      slug: "architecture",
      idempotencyKey: "page-1",
      sections: [{ heading: "Window", content: "Window page content.", sourceSessionIds: [session] }],
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
    const page = f.db.prepare("SELECT * FROM knowledge_pages WHERE project_id = ?").get(owner.id) as { id: string };
    const template = f.db.prepare("SELECT * FROM knowledge_page_versions WHERE page_id = ?").get(page.id) as Record<
      string,
      unknown
    >;
    const add = copyRows(f.db, "knowledge_page_versions", template);
    for (let version = 2; version <= 60; version += 1)
      add({ id: `rv-${version}`, page_id: page.id, version, idempotency_key: null, created_at: at(version) });
    f.db.prepare("UPDATE knowledge_pages SET version = 60 WHERE id = ?").run(page.id);
    // Reads the way a client does: the first call, then the cursor while the read says it is partial. The base ignores a
    // cursor because it has none and lists the versions as a bare array, so this keeps the base behaviour (one call,
    // newest 50). The branch embeds the first page as `versions: { items, completeness }`.
    type Completeness = { state?: string; nextCursor?: string };
    type Listed = { outcome?: string; versions: unknown[] | { items: unknown[]; completeness?: Completeness } };
    type Summaries = { versions: unknown[]; completeness?: Completeness };
    const first = f.store.listKnowledgePageVersions(page.id) as unknown as Listed;
    expect(first.outcome).not.toBe("not_found");
    const embedded = Array.isArray(first.versions) ? { items: first.versions } : first.versions;
    const versions = [...embedded.items];
    let completeness = embedded.completeness;
    const lister = f.store as unknown as {
      listVersionSummaries?: (input: { pageId: string; cursor: string }) => Summaries;
    };
    for (let guard = 0; completeness?.state === "partial" && completeness.nextCursor && guard < 20; guard += 1) {
      const next = lister.listVersionSummaries!({ pageId: page.id, cursor: completeness.nextCursor });
      versions.push(...next.versions);
      completeness = next.completeness;
    }
    expect(versions).toHaveLength(60);
  });
});
