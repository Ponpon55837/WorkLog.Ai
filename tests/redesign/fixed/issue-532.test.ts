// Reproduction of #532, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { fixture, copyRows, at } from "../../helpers/repro-fixture.js";

describe("#532", () => {
  it("#532: opening a page's version list does not carry the text of every version", () => {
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
    // 50 versions, each one section of about 1,900 characters that names its own version.
    for (let version = 2; version <= 50; version += 1) {
      const content = `marker-${version}-body ${"蜂".repeat(1_900)}`;
      add({
        id: `rv-${version}`,
        page_id: page.id,
        version,
        idempotency_key: null,
        created_at: at(version),
        sections_json: JSON.stringify([{ heading: `Window ${version}`, content, sourceSessionIds: [session] }]),
      });
    }
    f.db.prepare("UPDATE knowledge_pages SET version = 50 WHERE id = ?").run(page.id);
    const listed = JSON.stringify(f.store.listKnowledgePageVersions(page.id));
    // The base answers with every version's sections (about 290 KB here).
    expect(listed).not.toMatch(/marker-\d+-body/);
    expect(Buffer.byteLength(listed, "utf8")).toBeLessThan(20_000);
  });
});
