import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { tokenize } from "../../packages/storage/src/search-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

/** A Japanese long vowel mark and marks that no normalization folds into their letter (Thai, Devanagari). */
const WORDS = [
  ["サーバー", ["サー", "ーバ", "バー"]],
  ["ﾃﾞｰﾀ", ["デー", "ータ"]],
  ["ที่นี่", ["ที่นี่"]],
  ["हिन्दी", ["हिन्दी"]],
] as const;
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

describe("words with a long vowel mark or combining marks", () => {
  it.each(WORDS)("stay whole: %s", (word, tokens) => {
    expect(tokenize(word)).toEqual(tokens);
  });

  it("are found by the search that indexed them", () => {
    const root = mkdtempSync(join(tmpdir(), "wi-marks-"));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    cleanups.push(
      () => rmSync(root, { recursive: true, force: true }),
      () => store.close(),
    );
    const project = store.addProject("Synthetic Marks", root);
    store.updateProject(project.id, { status: "tracked" });
    for (const [index, [word]] of WORDS.entries()) {
      store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `marks-${index}`,
          kind: "gotcha",
          title: `Fictional ${word} note`,
          body: "Synthetic body.",
        },
        "agent",
      );
    }
    for (const [word] of WORDS) {
      const found = store.searchKnowledgeForAgent({ projectRoot: root, q: word });
      if (found.outcome !== "knowledge") throw new Error("Expected Knowledge.");
      expect([word, found.items.map((item) => item.title)]).toEqual([word, [`Fictional ${word} note`]]);
    }
  });

  it("need half their pairs to match, as other CJK words do", () => {
    const root = mkdtempSync(join(tmpdir(), "wi-marks-"));
    const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
    cleanups.push(
      () => rmSync(root, { recursive: true, force: true }),
      () => store.close(),
    );
    store.updateProject(store.addProject("Synthetic Marks", root).id, { status: "tracked" });
    store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: "one-pair",
        kind: "gotcha",
        title: "サーカス",
        body: "Synthetic body.",
      },
      "agent",
    );

    const found = store.recall({ projectRoot: root, q: "サーバー" });
    if (found.outcome !== "recall") throw new Error(found.outcome);
    expect(found.termHits).toEqual([{ term: "サーバー", count: 0 }]);
  });
});
