import { describe, expect, it } from "vitest";
import { stripFencedCodeBlocks } from "../../packages/storage/src/handoff-parser.js";
import { splitMarkdownSections } from "../../packages/storage/src/search-text.js";

/** A Markdown text whose `## inside` is code and whose `## after` is a heading. */
const DOCUMENTS = [
  ["a longer fence holding a shorter one", ["````md", "```", "## inside", "````", "## after"]],
  ["the other fence character inside", ["```", "~~~", "## inside", "```", "## after"]],
  ["a closing fence longer than the opening", ["~~~", "## inside", "~~~~~  ", "## after"]],
] as const;

describe("fenced code blocks", () => {
  it.each(DOCUMENTS)("end only where they end: %s", (_name, lines) => {
    const markdown = ["## before", ...lines].join("\n");
    expect([...splitMarkdownSections(markdown)].map((section) => section.heading)).toEqual(["before", "after"]);
    const visible = stripFencedCodeBlocks(markdown);
    expect(visible).toContain("## after");
    expect(visible).not.toContain("## inside");
  });
});

describe("lines that look like fences and are not", () => {
  it.each([
    ["text after a closing fence", ["```", "``` not the end", "## inside", "```", "## after"]],
    ["a backtick in the text of an opening backtick line", ["``` a`b", "## after"]],
  ])("by CommonMark: %s", (_name, lines) => {
    const markdown = ["## before", ...lines].join("\n");
    expect([...splitMarkdownSections(markdown)].map((section) => section.heading)).toEqual(["before", "after"]);
    const visible = stripFencedCodeBlocks(markdown);
    expect(visible).toContain("## after");
    expect(visible).not.toContain("## inside");
  });
});
