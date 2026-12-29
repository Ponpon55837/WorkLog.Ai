import { beforeEach, describe, expect, it, vi } from "vitest";
import { CHUNKS_PER_DOCUMENT } from "../../packages/storage/src/search-entries.js";
import { SearchExcerpts } from "../../packages/storage/src/search-excerpts.js";
import * as searchText from "../../packages/storage/src/search-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { indexSearch } from "../helpers/build-projections.js";

const { hasWord, splitMarkdownSections, tokenize } = searchText;
const cut = vi.hoisted(() => ({ sections: 0 }));

vi.mock("../../packages/storage/src/search-text.js", async (importOriginal) => {
  const original = await importOriginal<typeof searchText>();
  return {
    ...original,
    *splitMarkdownSections(markdown: string) {
      for (const section of original.splitMarkdownSections(markdown)) {
        cut.sections += 1;
        yield section;
      }
    },
  };
});

beforeEach(() => {
  cut.sections = 0;
});

describe("the sections of a Markdown text", () => {
  it.each([
    ["nothing", "", []],
    ["only blank lines", "\n\r\n\u3000\n", []],
    ["CRLF, kept as LF inside a section", "a\r\nb\r\n# T\r\nc\r\n", ["|a\nb", "T|# T\nc"]],
    ["a lone CR, which ends no line", "a\r# T\nb", ["|a\r# T\nb"]],
    ["a CR before a CRLF, which stays", "a\r\r\nb", ["|a\r\nb"]],
    ["a heading after a line that is one CR", "\r\n# T", ["T|# T"]],
    ["up to three spaces of any kind before a heading", "\u3000\ufeff # T\n    # code", ["T|# T\n    # code"]],
    ["headings on lines that follow each other", "# A\n## B ##\n### C", ["A|# A", "B|## B ##", "C|### C"]],
    ["a fence indented by four spaces, which is code and opens none", "    ```\n# T", ["|```", "T|# T"]],
    ["a fence never closed", "~~~~\n# in\n~~~\n# in\n```", ["|~~~~\n# in\n~~~\n# in\n```"]],
    ["a fence closed on a CRLF line", "```\r\n# in\r\n```\r\n# T", ["|```\n# in\n```", "T|# T"]],
  ])("%s", (_name, markdown, expected) => {
    expect([...splitMarkdownSections(markdown)].map(({ heading, content }) => `${heading}|${content}`)).toEqual(
      expected,
    );
  });
});

describe("whether a text has a word", () => {
  it("is what the tokenizer finds, for every code point alone and beside a letter or a mark", () => {
    const wrong: string[] = [];
    for (let code = 0; code <= 0x10ffff; code += 1) {
      const character = String.fromCodePoint(code);
      const texts = code < 0x3400 ? [character, `a${character}`, `${character}\u3099`] : [character];
      wrong.push(...texts.filter((text) => hasWord(text) !== tokenize(text).length > 0));
    }
    expect(wrong).toEqual([]);
  });
});

describe("the cutting of a column for its excerpts", () => {
  it("stops at the chunk shown, takes up from there for a later one and cuts none twice", () => {
    const store = new WorkIntelligenceStore(":memory:");
    store.updateProject(store.addProject("orchard", "/work/orchard").id, { status: "tracked" });
    const result = store.finalizeSession({
      projectRoot: "/work/orchard",
      idempotencyKey: "one",
      title: "Orchard comb",
      summary: "The siphon was calibrated.",
      handoffContent: Array.from({ length: 50 }, (_, at) => `# -\n* * *\n## Row ${at}\nThe quince ripened.`).join("\n"),
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    const db = store.databaseHandle;
    indexSearch(db);
    const { first } = db
      .prepare("SELECT walk_seq * ? + octet_length(chunks) / 17 - 50 AS first FROM search_documents")
      .get(CHUNKS_PER_DOCUMENT) as { first: number };
    const shown = new SearchExcerpts(db).document("session", result.session.id);
    // Of every two sections the first has no word.
    const steps = [3, 9, 5, 49].map((at) => {
      cut.sections = 0;
      return [shown.chunk(first + at)?.heading, cut.sections];
    });
    expect(steps).toEqual([
      ["Row 3", 8],
      ["Row 9", 12],
      ["Row 5", 0],
      ["Row 49", 80],
    ]);
    expect(shown.chunk(first + 50)).toBeUndefined();
    store.close();
  });
});
