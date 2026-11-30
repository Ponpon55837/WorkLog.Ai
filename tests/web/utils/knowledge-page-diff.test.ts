import { describe, expect, it } from "vitest";
import { diffKnowledgePages, diffLines } from "../../../apps/web/src/utils/knowledge-page-diff.js";

const section = (heading: string, content: string, ids: string[] = []) => ({
  heading,
  content,
  sourceSessionIds: ids,
});

describe("diffLines", () => {
  it("marks added, removed and unchanged lines", () => {
    expect(diffLines("a\nb\nc", "a\nx\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "removed", text: "b" },
      { kind: "added", text: "x" },
      { kind: "same", text: "c" },
      { kind: "added", text: "d" },
    ]);
  });

  it("treats empty text as no lines", () => {
    expect(diffLines("", "")).toEqual([]);
    expect(diffLines("", "a")).toEqual([{ kind: "added", text: "a" }]);
    expect(diffLines("a", "")).toEqual([{ kind: "removed", text: "a" }]);
  });
});

describe("diffKnowledgePages", () => {
  it("reports identical versions as unchanged", () => {
    const sections = [section("Overview", "one\ntwo", ["s1"])];
    const diff = diffKnowledgePages(sections, sections);
    expect(diff).toMatchObject({ added: 0, removed: 0, changed: 0 });
    expect(diff.sections[0]).toMatchObject({ status: "unchanged", lines: [] });
  });

  it("detects added, removed and changed sections", () => {
    const diff = diffKnowledgePages(
      [section("Overview", "old line", ["s1"]), section("Gone", "bye", ["s2"])],
      [section("Overview", "new line", ["s1"]), section("Fresh", "hello\nworld", ["s3"])],
    );
    expect([diff.added, diff.removed, diff.changed]).toEqual([1, 1, 1]);
    expect(diff.sections.map((item) => [item.heading, item.status])).toEqual([
      ["Overview", "changed"],
      ["Fresh", "added"],
      ["Gone", "removed"],
    ]);
    expect(diff.sections[1]!.addedSourceIds).toEqual(["s3"]);
    expect(diff.sections[2]!.removedSourceIds).toEqual(["s2"]);
  });

  it("flags a source-only change as changed with no line diff", () => {
    const diff = diffKnowledgePages([section("A", "same", ["s1", "s2"])], [section("A", "same", ["s2", "s3"])]);
    expect(diff.sections[0]).toMatchObject({
      status: "changed",
      lines: [],
      addedSourceIds: ["s3"],
      removedSourceIds: ["s1"],
    });
    expect(diff.changed).toBe(1);
  });

  it("handles empty sections and empty pages", () => {
    expect(diffKnowledgePages([], [])).toEqual({
      sections: [],
      added: 0,
      removed: 0,
      changed: 0,
      moved: 0,
      titleChange: null,
      order: null,
      identical: true,
    });
    const diff = diffKnowledgePages([section("A", "")], [section("A", "text")]);
    expect(diff.sections[0]).toMatchObject({ status: "changed", lines: [{ kind: "added", text: "text" }] });
  });

  it("pairs duplicate headings in order", () => {
    const diff = diffKnowledgePages([section("A", "1"), section("A", "2")], [section("A", "1"), section("A", "3")]);
    expect(diff.sections.map((item) => item.status)).toEqual(["unchanged", "changed"]);
  });

  describe("order and title (issue #537)", () => {
    const apply = section("套用更新", "step a", ["s1"]);
    const backup = section("備份", "step b", ["s2"]);
    const titles = (previous: string, current: string) => ({ previous, current });

    it("reports a pure swap as moved, not identical and not as deleted plus added", () => {
      const diff = diffKnowledgePages([apply, backup], [backup, apply], titles("Runbook", "Runbook"));
      expect(diff).toMatchObject({ added: 0, removed: 0, changed: 0, identical: false, titleChange: null });
      expect(diff.order).toEqual({ before: ["套用更新", "備份"], after: ["備份", "套用更新"], ambiguous: false });
      expect(diff.moved).toBe(1);
      expect(diff.sections.map((item) => [item.heading, item.status, item.moved])).toEqual([
        ["備份", "unchanged", false],
        ["套用更新", "unchanged", true],
      ]);
    });

    it("reports a title-only rename as not identical", () => {
      const diff = diffKnowledgePages([backup, apply], [backup, apply], titles("Runbook", "Release Runbook"));
      expect(diff.titleChange).toEqual({ before: "Runbook", after: "Release Runbook" });
      expect(diff).toMatchObject({ identical: false, moved: 0, order: null, changed: 0 });
    });

    it("reports a body edit as one changed section", () => {
      const edited = section("套用更新", "step a rewritten", ["s1"]);
      const diff = diffKnowledgePages([backup, apply], [backup, edited], titles("Release Runbook", "Release Runbook"));
      expect(diff).toMatchObject({ added: 0, removed: 0, changed: 1, moved: 0, identical: false });
    });

    it("does not mark sections as moved when one is prepended", () => {
      const diff = diffKnowledgePages([apply, backup], [section("新", "n"), apply, backup], titles("P", "P"));
      expect(diff).toMatchObject({ added: 1, moved: 0, order: null });
      expect(diff.sections.some((item) => item.moved)).toBe(false);
    });

    it("marks only the minimal set when one section jumps over several", () => {
      const [a, b, c, d] = ["A", "B", "C", "D"].map((heading) => section(heading, heading));
      const diff = diffKnowledgePages([a!, b!, c!, d!], [d!, a!, b!, c!], titles("P", "P"));
      expect(diff.sections.filter((item) => item.moved).map((item) => item.heading)).toEqual(["D"]);
    });

    it("is identical only when sections, order and title all match", () => {
      expect(diffKnowledgePages([apply, backup], [apply, backup], titles("P", "P")).identical).toBe(true);
      expect(diffKnowledgePages([apply, backup], [apply, backup]).identical).toBe(true);
    });

    it("states an order change without blaming a section when headings repeat", () => {
      const a1 = section("A", "1");
      const a2 = section("A", "2");
      const b = section("B", "b");
      const diff = diffKnowledgePages([a1, b, a2], [b, a1, a2], titles("P", "P"));
      expect(diff.identical).toBe(false);
      expect(diff.moved).toBe(0);
      expect(diff.sections.some((item) => item.moved)).toBe(false);
      expect(diff.order).toEqual({ before: ["A", "B", "A"], after: ["B", "A", "A"], ambiguous: true });
    });

    it("keeps rename, move and edit visible together", () => {
      const edited = section("備份", "step b rewritten", ["s2"]);
      const diff = diffKnowledgePages([apply, backup], [edited, apply], titles("Runbook", "Release Runbook"));
      expect(diff).toMatchObject({ changed: 1, moved: 1, identical: false });
      expect(diff.titleChange).toEqual({ before: "Runbook", after: "Release Runbook" });
      expect(diff.sections.map((item) => [item.heading, item.status, item.moved])).toEqual([
        ["備份", "changed", false],
        ["套用更新", "unchanged", true],
      ]);
    });
  });
});
