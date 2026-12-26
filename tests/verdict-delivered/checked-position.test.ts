// #698 G3, already settled on the base ref: a page's checked position cannot pass what the read delivered.
import { expect, it } from "vitest";
import { fixture } from "../helpers/repro-fixture.js";

it("refuses to mark Session 80 as checked with the token of a read that sent fewer", () => {
  const f = fixture();
  const owner = f.project("page");
  const at = (n: number) => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();
  const first = f.finalize(owner, "s0", { completedAt: at(0), files: ["src/a.ts"] });
  const asked = f.store.requestKnowledgePageUpdate({ projectRoot: owner.root, slug: "architecture" });
  expect(asked.outcome).toBe("knowledge_page_update_requested");
  const token = (reviewOnly: boolean) => {
    const read = f.store.getKnowledgePageContext({ projectRoot: owner.root, slug: "architecture", reviewOnly });
    if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
    return { token: (read as unknown as { reviewToken: string }).reviewToken, text: JSON.stringify(read) };
  };
  const saved = f.store.saveKnowledgePage({
    projectRoot: owner.root,
    slug: "architecture",
    idempotencyKey: "first",
    reviewToken: token(false).token,
    sections: [{ heading: "Build", content: "Uses pears.", sourceSessionIds: [first] }],
  });
  expect(saved.outcome).toBe("knowledge_page_saved");
  const ids = Array.from({ length: 80 }, (_, n) =>
    f.finalize(owner, `long ${n} ${"title ".repeat(30)}`, { completedAt: at(n + 1), files: [`src/${n}.ts`] }),
  );
  const read = token(true);
  const delivered = ids.filter((id) => read.text.includes(id)).length;
  expect(delivered).toBeLessThan(80);
  const mark = (throughSessionId: string, reviewToken?: string) =>
    f.store.markKnowledgePageChecked({
      projectRoot: owner.root,
      slug: "architecture",
      throughSessionId,
      reviewToken,
    } as never);
  expect(mark(ids[79]!, read.token)).toMatchObject({ outcome: "invalid_cursor", code: "past_read" });
  expect(mark(ids[79]!)).toMatchObject({ outcome: "invalid_review_token" });
});
