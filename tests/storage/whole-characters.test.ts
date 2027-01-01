import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { windowExcerpt } from "../../packages/storage/src/excerpt-window.js";
import { toAgentReport, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { excerptAround } from "../../packages/storage/src/search-text.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/** A lone half of a surrogate pair, which is not a character. */
const BROKEN = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const FACE = "\u{1F600}";
const TEXTS = [FACE.repeat(8), `a${FACE.repeat(8)}`];

describe("cutting text that holds characters of two code units", () => {
  it("never keeps half of one", () => {
    for (let limit = 2; limit <= 9; limit += 1) {
      for (const text of TEXTS) {
        expect(excerptAround(text, [], limit)).not.toMatch(BROKEN);
        expect(excerptAround(`${text} needle ${text}`, ["needle"], limit)).not.toMatch(BROKEN);
        expect(excerptAround(`${text} needle ${text}`, ["needle"], 20, limit)).not.toMatch(BROKEN);
      }
    }
  });
});

describe("the other bounds on text a reader sees", () => {
  it("keeps whole characters at the head of an excerpt window", () => {
    for (let limit = 2; limit <= 9; limit += 1) {
      for (const text of TEXTS) expect(windowExcerpt(text, [], limit).text).not.toMatch(BROKEN);
    }
  });

  it("keeps whole characters in a pending decision's title and a report source preview", () => {
    const directory = makeTemporaryDirectory("wi-characters-");
    const root = join(directory, "project");
    mkdirSync(root);
    const store = new WorkIntelligenceStore(":memory:");
    try {
      const projectId = store.addProject("Orchard", root).id;
      store.updateProject(projectId, { status: "tracked" });
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: "faces",
        title: `a${FACE.repeat(80)}`,
        summary: `a${FACE.repeat(150)}`,
        completedAt: "2026-07-01T12:00:00.000Z",
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [{ text: `a${FACE.repeat(600)}`, origin: "agent_autonomous" }],
          verification: [],
          nextSteps: [],
        },
      });

      const attention = store.getAttention({ projectId, kind: "decision" });
      if (attention.outcome !== "attention") throw new Error(attention.outcome);
      expect(attention.items).toHaveLength(1);
      expect(shownReminders(attention.items)[0]!.title).not.toMatch(BROKEN);

      const sources = store.getReportSources({ language: "zh-TW", period: "day", date: "2026-07-01" });
      if (sources.outcome !== "report_sources") throw new Error(sources.outcome);
      const page = JSON.stringify(toAgentReport(sources, 24_000, store.sessionSources()));
      expect(page).toContain('"truncatedFields":["title","summary"]');
      expect(page).not.toMatch(/\\ud[89ab]/i);
    } finally {
      store.close();
    }
  });
});
