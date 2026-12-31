// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { BACKFILL_REQUEST_LIMIT } from "../../../apps/web/src/stores/metadata-backfill.js";
import { loadCatalog, locale, t } from "../../../apps/web/src/i18n/index.js";
import { listCount } from "../../../apps/web/src/utils/list-count.js";
import { METADATA_BACKFILL_SOURCE_LIMIT } from "../../../packages/storage/src/metadata-backfill-service.js";

const sentences = { part: "knowledge.agentReviewPagesListed", maybe: "knowledge.agentReviewPagesMaybeMore" } as const;

describe("how long a list is", () => {
  beforeAll(() => loadCatalog(locale.value));

  it.each([
    ["none", 0, 0],
    ["one", 1, 1],
    ["exactly the rows listed", 12, 12],
  ])("gives the total and no sentence for %s", (_case, listed, total) => {
    expect(listCount({ listed, total, complete: false }, sentences)).toEqual({ count: total, note: "" });
  });

  it.each([
    [12, 13, "12", "13"],
    [500, 1_234_567, "500", "1,234,567"],
  ])("says that %i of %i are listed", (listed, total, shown, count) => {
    expect(listCount({ listed, total, complete: false }, sentences)).toEqual({
      count: total,
      note: t("knowledge.agentReviewPagesListed", { shown, count }),
    });
  });

  it("gives no number for a total nobody knows, neither 0 nor the rows listed", () => {
    for (const total of [undefined, null]) {
      expect(listCount({ listed: 0, total, complete: false }, sentences)).toEqual({ count: undefined, note: "" });
      expect(listCount({ listed: 12, total, complete: false }, sentences)).toEqual({
        count: undefined,
        note: t("knowledge.agentReviewPagesMaybeMore", { shown: "12" }),
      });
    }
  });

  it("counts the rows of a list that is known to be whole", () => {
    expect(listCount({ listed: 3, total: undefined, complete: true }, sentences)).toEqual({ count: 3, note: "" });
  });
});

it("says of a backfill request what the server takes", () => {
  expect(BACKFILL_REQUEST_LIMIT).toBe(METADATA_BACKFILL_SOURCE_LIMIT);
});

/** Lists the web holds whole, or that count what the reader chose; any other number has to come from `listCount`. */
const WHOLE: Record<string, string> = {
  "ArchitectureDiagram.vue diagram.nodes": "one diagram, read whole",
  "ArchitectureDiagram.vue layout.nodes": "the nodes drawn, said beside how many the diagram has",
  "AttentionBox.vue entry.preview": "taken from the total of its group: the rest of it",
  "GraphTimelineBox.vue days": "the days of the period",
  "BackupSection.vue backups": "every backup file of the folder",
  "BackupSection.vue importPreview.autoRemaps": "one import preview, read whole",
  "ChangedItemsNotice.vue items": "the items of the refused save",
  "HandoffImportDialog.vue item.changedFiles": "one handoff file, read whole",
  "ImportHistoryDisclosure.vue importHistory.items": "says itself that only the latest are shown",
  "AgentReviewRequestBox.vue pageRows": "progress of the pages listed; the sentence below says how many there are",
  "AttentionDetail.vue answer.request.sourceSessionIds": "one request, read whole",
  "AgentReadsBox.vue read.knowledgeIds": "one read, whole",
  "KnowledgeCandidateRequests.vue request.sourceSessionIds": "one request, read whole",
  "KnowledgeEditorDialog.vue undecided": "differences left to decide",
  "KnowledgeFork.vue fork.rules": "every rule of the fork",
  "KnowledgePageDiff.vue section.addedSourceIds": "one version, read whole",
  "KnowledgePageDiff.vue section.removedSourceIds": "one version, read whole",
  "KnowledgePageSources.vue sessionIds": "one page, read whole",
  "KnowledgePages.vue ordered": "the pages of the scope, read whole",
  "KnowledgePages.vue rows": "the pages of the scope, read whole",
  "KnowledgePending.vue selectedIds": "what the reader chose",
  "KnowledgeReader.vue item.references": "one record, read whole",
  "OutstandingCleanupPanel.vue selectedIds": "what the reader chose",
  "OutstandingCleanupPanel.vue itemIds": "what the reader chose",
  "OutstandingItemsBox.vue items": "what the reader chose",
  "OutstandingItemsBox.vue updated": "what a save changed",
  "OutstandingItemsBox.vue selectedIds": "what the reader chose",
  "ProjectExportSection.vue chosenIds": "what the reader chose",
  "ProjectExportSection.vue projects": "every project",
  "ReportBlockEditor.vue original.sourceSessionIds": "one block, read whole",
  "ReportSourceNotices.vue notice.sessionIds": "one notice, read whole",
  "ReportWorksRest.vue others.rest": "folded rows; the heading above has the total and the left out are named",
  "SessionAgentReads.vue sessionReads.items": "says itself that only the latest are shown",
  "SessionPanel.vue files": "one work, read whole",
  "SessionPanelActivity.vue detail.diagrams": "one work, read whole",
  "SessionPanelActivity.vue detail.evidence": "one work, read whole",
  "SessionPanelActivity.vue liveDecisions": "one work, read whole",
  "SessionPanelActivity.vue retiredDecisions": "one work, read whole",
  "SessionPanelHistory.vue detail.events": "one work, read whole",
  "SessionPanelHistory.vue detail.verificationHistory": "one work, read whole",
  "SessionPanelHistory.vue detail.voidHistory": "one work, read whole",
  "SynthesisBlock.vue block.sourceSessionIds": "one block, read whole",
  "SynthesisCard.vue summary.sourceSessionIds": "one report, read whole",
  "SynthesisPresentation.vue notice.sessionIds": "one notice, read whole",
  "SynthesisPresentation.vue state.hidden": "one report, read whole",
  "ThreadsBoard.vue rows": "with the folded ones added",
  "UsageBreakdowns.vue modelItems": "every model of the scan",
  "UsageBreakdowns.vue operationRows": "every operation of the scan",
  "UsageComposition.vue rows": "the fixed token kinds",
  "UsageControls.vue controls.manualFolders": "what the reader added",
  "UsageShared.vue sharedRows": "every shared folder of the scan",
};

/** A length written as a count or a total: `:count="x.length"`, `count: x.length`, `{{ x.length }}`. */
const LENGTH_AS_COUNT =
  /(?::(?:count|total)="|\b(?:count|total|visible|length)\b: |\{\{\s*)[^"{},]*?([\w.!]+)\.length(?:\s*\+\s*([\w.!]+)\.length)?(?![\w\s]*[>?])/g;

it("writes no length of a list as its count, but of those known to be whole", () => {
  const folder = join(import.meta.dirname, "../../../apps/web/src/components/domain");
  const found = readdirSync(folder)
    .filter((name) => name.endsWith(".vue"))
    .flatMap((name) =>
      [...readFileSync(join(folder, name), "utf8").matchAll(LENGTH_AS_COUNT)].flatMap(([, ...lists]) =>
        lists.filter(Boolean).map((list) => `${name} ${list!.replaceAll("!", "").replace(".value", "")}`),
      ),
    );
  expect([...new Set(found)].sort()).toEqual(Object.keys(WHOLE).sort());
});
