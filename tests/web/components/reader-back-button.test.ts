import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const source = resolve(import.meta.dirname, "../../../apps/web/src");
const files = readdirSync(source, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".vue"));

/** The words that name the way from a record back to its list, wherever a phone shows the record alone. */
const BACK_LABEL = /t\(["'](?:\w+\.backToList|reports\.backToChapters|manage\.list)["']\)/g;

describe("the way back from a record", () => {
  it("is drawn by ReaderBackButton wherever it is named", () => {
    const drawn: string[] = [];
    const other: string[] = [];
    for (const file of files) {
      const text = readFileSync(join(source, file), "utf8");
      for (const match of text.matchAll(BACK_LABEL)) {
        // The element the name belongs to is the last one opened before it.
        const tag = [...text.slice(0, match.index).matchAll(/<([A-Z]\w*)/g)].at(-1)?.[1];
        (tag === "ReaderBackButton" ? drawn : other).push(`${file.replaceAll("\\", "/")} ${tag}`);
      }
    }
    expect(other).toEqual([]);
    expect(drawn.length).toBeGreaterThan(0);
  });
});
