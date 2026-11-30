import { describe, expect, it } from "vitest";
import {
  formatKnowledgePageDraftText,
  mergeKnowledgePageDraft,
  splitSourceIds,
  type KnowledgePageMergeDraft,
  type KnowledgePageMergeSnapshot,
  type MergedKnowledgePageSection,
} from "../../../apps/web/src/utils/knowledge-page-merge.js";

function section(heading: string, content: string, ...ids: string[]): KnowledgePageMergeSnapshot["sections"][number] {
  return { heading, content, sourceSessionIds: ids };
}

function snapshot(title: string, ...sections: KnowledgePageMergeSnapshot["sections"]): KnowledgePageMergeSnapshot {
  return { title, sections };
}

function draftOf(
  base: KnowledgePageMergeSnapshot,
  edit?: (draft: KnowledgePageMergeDraft) => void,
): KnowledgePageMergeDraft {
  const draft: KnowledgePageMergeDraft = {
    title: base.title,
    sections: base.sections.map((item, baseIndex) => ({
      heading: item.heading,
      content: item.content,
      sources: item.sourceSessionIds.join("\n"),
      baseIndex,
    })),
  };
  edit?.(draft);
  return draft;
}

function merged(result: ReturnType<typeof mergeKnowledgePageDraft>) {
  if (result.kind !== "merged") throw new Error("expected a merged result");
  return result;
}

function headings(sections: MergedKnowledgePageSection[]): string[] {
  return sections.map((item) => item.heading);
}

const base = snapshot("Page", section("Alpha", "a body", "s1"), section("Beta", "b body", "s2"));

describe("mergeKnowledgePageDraft", () => {
  it("keeps both edits when each side changes a different section", () => {
    const latest = snapshot("Page", section("Alpha", "a edited", "s1"), section("Beta", "b body", "s2"));
    const draft = draftOf(base, (d) => {
      d.sections[1]!.content = "b mine";
    });
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(result.conflicts).toBe(0);
    expect(result.sections.map((item) => item.content)).toEqual(["a edited", "b mine"]);
    expect(result.sections.map((item) => item.baseIndex)).toEqual([0, 1]);
    expect(result.identicalToLatest).toBe(false);
  });

  it("reports a conflict when both sides edit the same body differently", () => {
    const latest = snapshot("Page", section("Alpha", "theirs", "s1"), section("Beta", "b body", "s2"));
    const draft = draftOf(base, (d) => {
      d.sections[0]!.content = "mine";
    });
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(result.conflicts).toBe(1);
    expect(result.sections[0]).toMatchObject({ content: "mine", contentConflict: { mine: "mine", latest: "theirs" } });
  });

  it("accepts an identical edit without a conflict", () => {
    const latest = snapshot("Page", section("Alpha", "same", "s1"), section("Beta", "b body", "s2"));
    const draft = draftOf(base, (d) => {
      d.sections[0]!.content = "same";
    });
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(result.conflicts).toBe(0);
    expect(result.identicalToLatest).toBe(true);
  });

  it("merges the page title field by field", () => {
    const mineOnly = merged(
      mergeKnowledgePageDraft(
        base,
        draftOf(base, (d) => void (d.title = "Mine")),
        snapshot("Page", ...base.sections),
      ),
    );
    expect(mineOnly).toMatchObject({ title: "Mine", conflicts: 0 });
    const theirsOnly = merged(mergeKnowledgePageDraft(base, draftOf(base), snapshot("Theirs", ...base.sections)));
    expect(theirsOnly).toMatchObject({ title: "Theirs", conflicts: 0, identicalToLatest: true });
    const both = merged(
      mergeKnowledgePageDraft(
        base,
        draftOf(base, (d) => void (d.title = "Mine")),
        snapshot("Theirs", ...base.sections),
      ),
    );
    expect(both).toMatchObject({ title: "Mine", conflicts: 1, titleConflict: { mine: "Mine", latest: "Theirs" } });
  });

  it("merges a sources-only change with a body change on the other side", () => {
    const latest = snapshot("Page", section("Alpha", "a edited", "s1"), section("Beta", "b body", "s2"));
    const draft = draftOf(base, (d) => {
      d.sections[0]!.sources = "s1\ns9";
    });
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(result.conflicts).toBe(0);
    expect(result.sections[0]).toMatchObject({ content: "a edited", sources: ["s1", "s9"] });
  });

  it("conflicts when both sides change the source set differently and ignores source order", () => {
    const latest = snapshot("Page", section("Alpha", "a body", "s1", "s3"), section("Beta", "b body", "s2"));
    const draft = draftOf(base, (d) => {
      d.sections[0]!.sources = "s9 s1";
    });
    expect(merged(mergeKnowledgePageDraft(base, draft, latest)).sections[0]?.sourcesConflict).toEqual({
      mine: ["s9", "s1"],
      latest: ["s1", "s3"],
    });
    const reordered = draftOf(base, (d) => {
      d.sections[0]!.sources = "s1";
    });
    expect(merged(mergeKnowledgePageDraft(base, reordered, latest)).conflicts).toBe(0);
  });

  it("combines a rename on one side with a body edit on the other", () => {
    const latest = snapshot("Page", section("Alpha", "a edited", "s1"), section("Beta", "b body", "s2"));
    const draft = draftOf(base, (d) => {
      d.sections[0]!.heading = "Alpha renamed";
    });
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(result.conflicts).toBe(0);
    expect(result.sections[0]).toMatchObject({ heading: "Alpha renamed", content: "a edited" });
  });

  it("flags a section I edited that the latest version deleted", () => {
    const latest = snapshot("Page", section("Alpha", "a body", "s1"));
    const draft = draftOf(base, (d) => {
      d.sections[1]!.content = "b mine";
    });
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(result.conflicts).toBe(1);
    expect(result.sections[1]).toMatchObject({
      heading: "Beta",
      content: "b mine",
      structureConflict: "deletedInLatest",
      baseIndex: null,
    });
  });

  it("drops a section the latest version deleted when I left it alone", () => {
    const latest = snapshot("Page", section("Alpha", "a body", "s1"));
    const result = merged(mergeKnowledgePageDraft(base, draftOf(base), latest));
    expect(headings(result.sections)).toEqual(["Alpha"]);
    expect(result.conflicts).toBe(0);
  });

  it("flags a section I deleted that the latest version edited", () => {
    const latest = snapshot("Page", section("Alpha", "a body", "s1"), section("Beta", "b theirs", "s2"));
    const draft = draftOf(base, (d) => void d.sections.splice(1, 1));
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(result.conflicts).toBe(1);
    expect(result.sections[1]).toMatchObject({
      content: "b theirs",
      structureConflict: "deletedInDraft",
      baseIndex: 1,
    });
  });

  it("drops a section I deleted when the latest version did not touch it", () => {
    const draft = draftOf(base, (d) => void d.sections.splice(1, 1));
    const result = merged(mergeKnowledgePageDraft(base, draft, base));
    expect(headings(result.sections)).toEqual(["Alpha"]);
    expect(result.conflicts).toBe(0);
  });

  it("keeps a section added only in the latest version and tags it", () => {
    const latest = snapshot("Page", ...base.sections, section("Gamma", "g body", "s3"));
    const draft = draftOf(base, (d) => {
      d.sections[0]!.content = "a mine";
    });
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(headings(result.sections)).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(result.sections[2]).toMatchObject({ fromLatest: true, baseIndex: 2 });
  });

  it("keeps a section I added after its predecessor", () => {
    const latest = snapshot("Page", section("Alpha", "a body", "s1"), section("Beta", "b theirs", "s2"));
    const draft = draftOf(base, (d) => {
      d.sections.splice(1, 0, { heading: "New", content: "n", sources: "s5", baseIndex: null });
    });
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(headings(result.sections)).toEqual(["Alpha", "New", "Beta"]);
    expect(result.sections[1]).toMatchObject({ baseIndex: null, fromLatest: false });
    const first = draftOf(base, (d) => {
      d.sections.unshift({ heading: "First", content: "n", sources: "s5", baseIndex: null });
    });
    expect(headings(merged(mergeKnowledgePageDraft(base, first, latest)).sections)).toEqual(["First", "Alpha", "Beta"]);
  });

  it("falls back to manual comparison when headings are duplicated", () => {
    const twin = snapshot("Page", section("Alpha", "one", "s1"), section(" alpha ", "two", "s2"));
    expect(mergeKnowledgePageDraft(twin, draftOf(twin), twin).kind).toBe("manual");
    const draft = draftOf(base, (d) => {
      d.sections[1]!.heading = "ALPHA";
    });
    expect(mergeKnowledgePageDraft(base, draft, base).kind).toBe("manual");
  });

  it("falls back to manual comparison when my added heading collides with one added in the latest version", () => {
    const latest = snapshot("Page", ...base.sections, section("Gamma", "theirs", "s3"));
    const draft = draftOf(base, (d) => {
      d.sections.push({ heading: "gamma", content: "mine", sources: "s4", baseIndex: null });
    });
    expect(mergeKnowledgePageDraft(base, draft, latest).kind).toBe("manual");
  });

  it("takes my order when only I reordered", () => {
    const latest = snapshot(
      "Page",
      section("Alpha", "a body", "s1"),
      section("Beta", "b body", "s2"),
      section("Gamma", "g", "s3"),
    );
    const draft = draftOf(base, (d) => void d.sections.reverse());
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(headings(result.sections)).toEqual(["Beta", "Alpha", "Gamma"]);
    expect(result.orderNote).toBe(false);
  });

  it("uses the latest order and notes it when both sides reordered", () => {
    const orig = snapshot("Page", section("Alpha", "a", "s1"), section("Beta", "b", "s2"), section("Gamma", "c", "s3"));
    const latest = snapshot("Page", orig.sections[2]!, orig.sections[0]!, orig.sections[1]!);
    const draft = draftOf(orig, (d) => void d.sections.reverse());
    const result = merged(mergeKnowledgePageDraft(orig, draft, latest));
    expect(headings(result.sections)).toEqual(["Gamma", "Alpha", "Beta"]);
    expect(result.orderNote).toBe(true);
    expect(result.conflicts).toBe(0);
  });

  it("ignores whitespace-only differences", () => {
    const latest = snapshot("Page", section("Alpha", "a body", "s1"), section("Beta", "b body", "s2"));
    const draft = draftOf(base, (d) => {
      d.sections[0]!.content = "  a body \n";
      d.sections[1]!.heading = " Beta ";
      d.title = " Page ";
    });
    const result = merged(mergeKnowledgePageDraft(base, draft, latest));
    expect(result.conflicts).toBe(0);
    expect(result.identicalToLatest).toBe(true);
  });

  it("reports when nothing of mine remains", () => {
    const latest = snapshot("Page", section("Alpha", "a edited", "s1"), section("Beta", "b body", "s2"));
    const result = merged(mergeKnowledgePageDraft(base, draftOf(base), latest));
    expect(result.identicalToLatest).toBe(true);
  });
});

describe("knowledge page draft text", () => {
  it("splits source ids on whitespace and commas", () => {
    expect(splitSourceIds("s1, s2\ns1，s3")).toEqual(["s1", "s2", "s3"]);
  });

  it("lists the title, then each section with its body and sources", () => {
    const text = formatKnowledgePageDraftText("Page", [{ heading: "Alpha", content: "body", sources: "s1\ns2" }]);
    expect(text).toBe("# Page\n\n## 1. Alpha\n\nbody\n\nSources: s1, s2");
  });
});
