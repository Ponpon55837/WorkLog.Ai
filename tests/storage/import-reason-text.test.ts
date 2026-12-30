import { describe, expect, it } from "vitest";
import type { ProjectDataImportPreview } from "../../packages/core/src/index.js";
import { conflictsInLanguage } from "../../packages/storage/src/index.js";
import { IMPORT_REASON_EN, IMPORT_REASON_ZH } from "../../packages/storage/src/import-reason-text.js";
import { PROJECT_DATA_REFERENCES } from "../../packages/storage/src/project-data-references.js";

type Conflicts = Pick<ProjectDataImportPreview, "conflictDetails" | "conflictGroups">;

const CHINESE = /[\p{Script=Han}，。：；（）「」、]/u;
const names = Object.keys(IMPORT_REASON_ZH) as (keyof typeof IMPORT_REASON_ZH)[];

function previewSaying(reason: string): Conflicts {
  return {
    conflictDetails: [{ table: "sessions", id: "one", reason, category: "content" }],
    conflictGroups: [{ table: "sessions", reason, category: "content", count: 1, sampleIds: ["one"] }],
  };
}

function inEnglish(reason: string): string {
  const { conflictDetails, conflictGroups } = conflictsInLanguage(previewSaying(reason), "en-US");
  expect(conflictGroups[0]!.reason).toBe(conflictDetails[0]!.reason);
  return conflictDetails[0]!.reason;
}

describe("why an import leaves a row out, in each language", () => {
  it("has one English sentence for each Chinese one", () => {
    for (const name of names) {
      expect(inEnglish(IMPORT_REASON_ZH[name]), name).toBe(IMPORT_REASON_EN[name]);
      expect(IMPORT_REASON_EN[name]).not.toMatch(CHINESE);
      // A name such as "Agent" or "supersedes" stays in a Chinese sentence; an English sentence beside it does not.
      expect(IMPORT_REASON_ZH[name]).not.toMatch(/[a-z]+ [a-z]+ [a-z]+/i);
    }
    expect(new Set(Object.values(IMPORT_REASON_EN)).size).toBe(names.length);
  });

  it("begins no sentence with another, so joined sentences divide in one way", () => {
    const sentences = Object.values(IMPORT_REASON_ZH);
    for (const sentence of sentences)
      expect(sentences.filter((other) => other.startsWith(sentence))).toEqual([sentence]);
  });

  it("translates a reason joined of several sentences", () => {
    for (const first of names) {
      for (const second of names) {
        expect(inEnglish(IMPORT_REASON_ZH[first] + IMPORT_REASON_ZH[second])).toBe(
          `${IMPORT_REASON_EN[first]} ${IMPORT_REASON_EN[second]}`,
        );
      }
    }
  });

  it("knows every reason of the reference list", () => {
    const known = new Set<string>(Object.values(IMPORT_REASON_ZH));
    const reasons = PROJECT_DATA_REFERENCES.flatMap(({ travels, unavailable, agree }) => [
      travels,
      unavailable,
      ...agree.map(({ reason }) => reason),
    ]).filter((reason) => reason !== undefined);
    expect(reasons.length).toBeGreaterThan(50);
    expect(reasons.filter((reason) => !known.has(reason))).toEqual([]);
  });

  it("gives a Chinese reader the preview as it is, and changes nothing but the reasons", () => {
    const preview = previewSaying(IMPORT_REASON_ZH.contentDiffers);
    const before = structuredClone(preview);
    expect(conflictsInLanguage(preview, "zh-TW")).toBe(preview);
    expect(conflictsInLanguage(preview, "en-US")).toEqual(previewSaying(IMPORT_REASON_EN.contentDiffers));
    expect(preview).toEqual(before);
  });
});
