import { describe, expect, it } from "vitest";
import { filenamePart, reportMarkdownText } from "../../packages/core/src/index.js";

describe("reportMarkdownText", () => {
  it("keeps HTML, links, tables and leading markers as text", () => {
    expect(reportMarkdownText("<script>&</script>")).toBe("&lt;script&gt;&amp;&lt;/script&gt;");
    expect(reportMarkdownText("[a](b) | *c* _d_ `e` #f")).toBe("\\[a\\]\\(b\\) \\| \\*c\\* \\_d\\_ \\`e\\` \\#f");
    expect(reportMarkdownText("- one\n=\n~~~")).toBe("\\- one\n\\=\n\\~\\~\\~");
    expect(reportMarkdownText("1. one\nkeep ~~old~~ 2. text\n3.5")).toBe("1\\. one\nkeep \\~\\~old\\~\\~ 2. text\n3.5");
  });
});

describe("filenamePart", () => {
  it("leaves only letters, digits, CJK and hyphens", () => {
    expect(filenamePart("../泊位 A/B ⚓.md", "page")).toBe("泊位-A-B-md");
    expect(filenamePart("a".repeat(80), "page")).toHaveLength(60);
    expect(filenamePart("../..", "page")).toBe("page");
  });
});
