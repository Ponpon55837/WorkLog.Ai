import { useQueryCache } from "@pinia/colada";
import { defineStore } from "pinia";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rereadAfter, shownAfter, useWrite, WRITES } from "../../../apps/web/src/stores/api-write.js";
import { queryKeys } from "../../../apps/web/src/stores/query-keys.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";

const useProbe = defineStore("probe", () => ({
  write: useWrite("updateKnowledge", { send: (send, id: string) => send(id, { projectRoot: "/orchard" }) }),
}));

type Key = readonly string[];
const writes = Object.keys(WRITES) as (keyof typeof WRITES)[];
const under = (key: Key, prefix: readonly unknown[]) => prefix.every((part, index) => key[index] === part);

/** What no write of the web app changes. */
const SHOWS_NO_RECORD: Key[] = [
  queryKeys.app.health,
  // Rows of a version are never rewritten.
  queryKeys.knowledge.pageVersion,
  // Read of an uploaded file, before it is imported.
  queryKeys.projects.importDifferences,
];

function leaves(node: object): Key[] {
  return Array.isArray(node) ? [node as Key] : Object.values(node).flatMap(leaves);
}

describe("what is read again after a write", () => {
  it("names every query that shows a record, in at least one kind", () => {
    const shown = writes.flatMap((write) => shownAfter(write)).filter(({ exact }) => !exact);
    const left = leaves(queryKeys).filter(
      (key) =>
        key !== queryKeys.projects.list &&
        !SHOWS_NO_RECORD.includes(key) &&
        !shown.some((filter) => under(key, filter.key)),
    );
    expect(left).toEqual([]);
  });

  it("asks for each query once", () => {
    for (const write of writes) {
      const keys = shownAfter(write).map(({ key }) => key.join());
      expect(new Set(keys).size, write).toBe(keys.length);
    }
  });

  it.each([
    "updateKnowledge",
    "batchUpdateOutstandingItemStatus",
    "reviewSessionDecision",
    "updateKnowledgePage",
  ] as const)("%s reads the detail on Today again, not only its list", (write) => {
    const keys = shownAfter(write).map(({ key }) => key);
    expect(keys).toEqual(expect.arrayContaining([queryKeys.attention.list, queryKeys.attention.detail]));
  });

  // What is worked out from a record of another kind than the one the query lists.
  it.each([
    ["updateOutstandingItemStatus", "whether a decision is done", queryKeys.sessionDecisions.list],
    ["updateSessionTitle", "when each project was last updated", queryKeys.projects.list],
    ["updateSessionTitle", "what waits for an Agent review", queryKeys.agentReview.root],
    ["updateSessionTitle", "whether a convention is in doubt", queryKeys.knowledge.conventions],
    ["updateSessionTitle", "whether a rule of a fork is in doubt", queryKeys.knowledge.fork],
    ["updateSessionTitle", "what a project's export holds", queryKeys.projects.dataExport],
    ["updateSessionTitle", "which work lacks details", queryKeys.projects.metadataBackfillPreview],
    ["updateSessionTitle", "whether a report still stands on its work", queryKeys.reportPresentation],
    ["updateKnowledge", "when each project was last updated", queryKeys.projects.list],
    ["updateKnowledge", "what a project's export holds", queryKeys.projects.dataExport],
    ["updateKnowledge", "what voiding a work touches", queryKeys.sessions.voidImpact],
    ["decideKnowledgeCandidate", "what voiding a work touches", queryKeys.sessions.voidImpact],
    ["updateKnowledge", "which work to link has Knowledge", queryKeys.sessions.linkCandidates],
    ["updateKnowledgePage", "the pages themselves, which work is counted on too", queryKeys.knowledge.pages],
    ["updateKnowledgePage", "what waits for an Agent review", queryKeys.agentReview.root],
    ["updateKnowledgePage", "what a project's export holds", queryKeys.projects.dataExport],
    ["updateKnowledgePage", "what voiding a work touches", queryKeys.sessions.voidImpact],
    ["createProject", "what a project's export holds", queryKeys.projects.dataExport],
    ["deleteReportSummary", "how the report is shown", queryKeys.reportPresentation],
    ["deleteReportSummary", "what voiding a work touches", queryKeys.sessions.voidImpact],
    ["updateProjectLocation", "the Knowledge of the folder it is in", queryKeys.knowledge.list],
    ["deleteSession", "which handoffs an import passes over", queryKeys.projects.handoffImportPreview],
  ] as const)("%s reads again %s", (write, _what, key) => {
    expect(shownAfter(write).map((shown) => shown.key)).toContain(key);
  });
});

describe("the one exit of a write", () => {
  let harness: ReturnType<typeof createStoreHarness>;
  afterEach(async () => harness.cleanup());

  const ANSWERS: [string, () => unknown][] = [
    ["stored", () => ({ outcome: "knowledge_updated" })],
    ["refused with an outcome", () => ({ outcome: "version_conflict" })],
    ["refused with an error", () => jsonResponse({ error: "Changed.", code: "conflict" }, 409)],
    [
      "lost",
      () => {
        throw new TypeError("The answer never came.");
      },
    ],
  ];

  it.each(ANSWERS)("reads what shows the record again when it is %s", async (_name, answer) => {
    harness = createStoreHarness(({ method }) => (method === "GET" ? {} : answer()));
    const { write } = useProbe();
    const invalidate = vi.spyOn(useQueryCache(), "invalidateQueries");
    await write.mutateAsync("k-1").catch(() => undefined);
    expect(invalidate.mock.calls.map(([filter]) => filter)).toEqual(shownAfter("updateKnowledge"));
  });

  it("does not turn a stored write into a failure when a read after it fails", async () => {
    harness = createStoreHarness(() => ({}));
    const cache = useQueryCache();
    vi.spyOn(cache, "invalidateQueries").mockRejectedValue(new Error("offline"));
    await expect(rereadAfter(cache, "updateKnowledge")).resolves.toBeUndefined();
  });
});
