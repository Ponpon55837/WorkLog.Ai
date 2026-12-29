import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  REASON_EN,
  REASON_ZH,
  REASONS_OF_OUTCOME,
  reasonInLanguage,
} from "../../packages/storage/src/result-reason-text.js";

const SOURCE = join(import.meta.dirname, "../../packages/storage/src");
const HAN = /\p{Script=Han}/u;

/** Chinese reasons that no REST answer carries: only an MCP tool gives these outcomes. */
const MCP_ONLY = new Map([
  [
    "diagram-service.ts",
    ["這個 idempotencyKey 的圖表已作廢，這次沒有寫入。要恢復請在 Web UI 取消作廢；新的圖請用新的 key。"],
  ],
]);

interface WordedReason {
  file: string;
  outcome: string;
  /** The entries of `REASON_ZH` the reason names. */
  entries: string[];
  /** The Chinese the reason holds itself. */
  chinese: string[];
}

/** Every `reason` of an object the services answer with, found in their source. */
function wordedReasons(): WordedReason[] {
  return readdirSync(SOURCE)
    .filter((file) => file.endsWith(".ts") && file !== "result-reason-text.ts")
    .flatMap((file) => {
      const source = ts.createSourceFile(file, readFileSync(join(SOURCE, file), "utf8"), ts.ScriptTarget.Latest, true);
      const found: WordedReason[] = [];
      const visit = (node: ts.Node): void => {
        if (ts.isObjectLiteralExpression(node)) {
          const value = (name: string) =>
            node.properties.filter(ts.isPropertyAssignment).find((property) => property.name.getText(source) === name)
              ?.initializer;
          const reason = value("reason");
          const outcome = value("outcome")?.getText(source);
          if (reason && outcome) {
            found.push({
              file,
              outcome: /^"(\w+)"/.exec(outcome)?.[1] ?? outcome,
              entries: [...reason.getText(source).matchAll(/REASON_ZH\.(\w+)/g)].map((match) => match[1]!),
              chinese: [...reason.getText(source).matchAll(/["`]([^"`]*)["`]/g)]
                .map((match) => match[1]!)
                .filter((text) => HAN.test(text)),
            });
          }
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
      return found;
    });
}

describe("the fixed reason of an answer", () => {
  const reasons = wordedReasons();
  const everyListed = Object.entries(REASONS_OF_OUTCOME);

  it("is listed for the outcome its service answers with", () => {
    const worded = reasons.filter(({ entries }) => entries.length > 0);
    expect(worded.length).toBeGreaterThan(20);
    const unlisted = worded.flatMap(({ file, outcome, entries }) =>
      entries
        .filter((entry) => !REASONS_OF_OUTCOME[outcome]?.includes(entry as keyof typeof REASON_ZH))
        .map((entry) => `${file} ${outcome} ${entry}`),
    );
    expect(unlisted).toEqual([]);
  });

  it("has no Chinese outside the table but what only MCP answers with", () => {
    const outside = reasons.flatMap(({ file, chinese }) => chinese.map((text) => [file, text] as const));
    expect(outside).toEqual([...MCP_ONLY].flatMap(([file, texts]) => texts.map((text) => [file, text])));
  });

  it("belongs to an outcome, every entry of the table", () => {
    const listed = new Set<string>(everyListed.flatMap(([, entries]) => entries));
    expect(Object.keys(REASON_ZH).filter((entry) => !listed.has(entry))).toEqual([]);
  });

  it("is answered in English for every outcome, and as it is in zh-TW", () => {
    for (const [outcome, entries] of everyListed) {
      for (const entry of entries) {
        const answer = { outcome, reason: REASON_ZH[entry], kept: 1 };
        expect(reasonInLanguage(answer, "en-US")).toEqual({ outcome, reason: REASON_EN[entry], kept: 1 });
        expect(reasonInLanguage(answer, "zh-TW")).toBe(answer);
      }
    }
  });

  it("stays as it was written when a user or an Agent wrote the very same sentence", () => {
    const outcome = "metadata_backfill_request_not_ready";
    const sentence = REASON_ZH.backfillCancelledBeforeRead;
    const recorded = { outcome, reason: sentence, request: { failureReason: sentence } };
    expect(reasonInLanguage(recorded, "en-US")).toBe(recorded);
    for (const written of [
      { reason: sentence },
      { outcome: "saved", reason: sentence },
      { outcome: "rejected", reason: sentence },
      { outcome, message: sentence, request: { reason: sentence } },
    ]) {
      expect(reasonInLanguage(written, "en-US")).toEqual(written);
    }
  });
});
