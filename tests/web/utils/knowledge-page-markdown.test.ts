import { beforeAll, describe, expect, it } from "vitest";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { knowledgePageMarkdown } from "../../../apps/web/src/utils/knowledge-page-markdown.js";

type Input = Parameters<typeof knowledgePageMarkdown>[0];

function input(overrides: Partial<Input> = {}): Input {
  return {
    projectName: "Harbor",
    slug: "mooring-notes",
    title: "泊位筆記",
    question: "How do we moor?",
    version: 2,
    isCurrent: true,
    author: "agent",
    savedAt: "2030-01-02T00:00:00.000Z",
    exportedAt: "2030-01-03T00:00:00.000Z",
    sections: [{ heading: "Routine", content: "Tie the bow line.", sourceSessionIds: ["s-1"] }],
    sourceTitles: new Map([["s-1", "Fictional source one"]]),
    ...overrides,
  };
}

beforeAll(async () => {
  await loadCatalog("zh-TW");
  locale.value = "zh-TW";
});

describe("knowledgePageMarkdown", () => {
  it("writes the given version's title, sections in order and their own sources", () => {
    const old = knowledgePageMarkdown(
      input({
        title: "Old title",
        version: 1,
        isCurrent: false,
        sections: [
          { heading: "Second first", content: "舊版內容", sourceSessionIds: ["s-old"] },
          { heading: "Then this", content: "資料不足", sourceSessionIds: [] },
        ],
      }),
    ).content;
    const current = knowledgePageMarkdown(input()).content;

    expect(old.startsWith("# Old title\n\n- ")).toBe(true);
    expect(old).toContain(t("knowledge.exportOlderVersion", { version: 1 }));
    expect(old.indexOf("## Second first")).toBeLessThan(old.indexOf("## Then this"));
    expect(old).toContain("舊版內容\n\n" + t("knowledge.exportSources"));
    expect(old).toContain("資料不足");
    expect(old).toContain(`- \`s-old\` — ${t("knowledge.exportSourceUnreadable")}`);
    expect(old).not.toContain("Tie the bow line");
    expect(old).not.toContain("Fictional source one");
    expect(current).toContain(t("knowledge.exportVersion", { version: 2 }));
    expect(current).not.toContain("舊版");
    expect(current).not.toContain("s-old");
    expect(current.endsWith("- `s-1` — Fictional source one\n")).toBe(true);
  });

  it("keeps an item's own leading number as text", () => {
    const { content } = knowledgePageMarkdown(
      input({ sections: [{ heading: "H", content: "- 1. bow\n\n1. 2. stern\n\n3) spring", sourceSessionIds: [] }] }),
    );

    expect(content).toContain("- 1\\. bow");
    expect(content).toContain("1. 2\\. stern");
  });

  it("keeps paragraphs apart and lists as lists, with a list's own numbers", () => {
    const content = [
      "第一段。",
      "第二段。",
      "* 甲",
      "- 乙",
      "3. three",
      "4) four",
      "9. nine",
      "2030. a year",
      "3.5 release",
      "",
      "",
      "尾段",
    ].join("\r\n");
    const out = knowledgePageMarkdown(input({ sections: [{ heading: "H", content, sourceSessionIds: [] }] })).content;

    expect(out).toContain(
      "## H\n\n第一段。\n\n第二段。\n\n- 甲\n- 乙\n\n3. three\n4. four\n\n9\\. nine\n\n2030\\. a year\n\n3.5 release\n\n尾段\n",
    );
    expect(out).not.toContain(t("knowledge.exportSources"));
  });

  it("writes Markdown and HTML characters as text", () => {
    const out = knowledgePageMarkdown(
      input({
        projectName: "A|B",
        title: "# *T* <script>\nnext",
        question: "[q](u)",
        sections: [
          {
            heading: "_h_ (x)",
            content: "<script>alert(1)</script>\n---\n===\n- # in list\n| a |",
            sourceSessionIds: ["s-1", "od`d"],
          },
        ],
        sourceTitles: new Map([["s-1", "<b>bold</b>"]]),
      }),
    ).content;

    expect(out).not.toContain("<");
    expect(out).toContain("# \\# \\*T\\* &lt;script&gt; next\n");
    expect(out).toContain("A\\|B");
    expect(out).toContain("\\[q\\]\\(u\\)");
    expect(out).toContain("## \\_h\\_ \\(x\\)");
    expect(out).toContain("\\---\n\n\\===\n\n- \\# in list\n\n\\| a \\|");
    expect(out).toContain("- `s-1` — &lt;b&gt;bold&lt;/b&gt;");
    expect(out).toContain("- od\\`d — ");
  });

  it("names the file from the slug and version without path characters", () => {
    expect(knowledgePageMarkdown(input()).filename).toBe("knowledge-page-mooring-notes-v2.md");
    expect(knowledgePageMarkdown(input({ slug: "../a b/⚓", version: 7 })).filename).toBe("knowledge-page-a-b-v7.md");
    expect(knowledgePageMarkdown(input({ slug: "🌊" })).filename).toBe("knowledge-page-page-v2.md");
  });
});
