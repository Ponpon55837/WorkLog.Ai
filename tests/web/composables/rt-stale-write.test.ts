/*
 * Red team of #747: what the web app sends and says when an answer was lost or part of a batch is gone. The server here
 * keeps the few rules of the real one that matter (one id is stored once). `it.fails` marks a finding that still stands.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeRecord, ProjectListRecord, UpdateKnowledgeByPersonInput } from "@work-intelligence/core";
import { useKnowledgeActions } from "../../../apps/web/src/composables/useKnowledge.js";
import { useOutstandingItemsStore } from "../../../apps/web/src/stores/outstanding-items.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { withGone } from "../../../apps/web/src/utils/outstanding-message.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";

const showToast = vi.hoisted(() => vi.fn());
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast }) }));

let harness: ReturnType<typeof createStoreHarness>;
beforeEach(() => showToast.mockReset());
afterEach(async () => harness.cleanup());

const said = () => showToast.mock.calls.map(([text]) => text as string);

describe("a write whose answer was lost, after somebody undid it", () => {
  const item = {
    ...{ id: "k-1", projectId: "p-1", kind: "gotcha", title: "Gate", body: "Dawn.", status: "active" },
    ...{ tags: [], references: [], appliesTo: [], updatedAt: "2030-01-01T00:00:00.000Z" },
  } as unknown as KnowledgeRecord;
  let stored: KnowledgeRecord;
  let lose: boolean;

  beforeEach(() => {
    stored = item;
    lose = true;
    const ids = new Set<string>();
    harness = createStoreHarness(({ method, body }) => {
      if (method === "GET") return {};
      const { operationId, status, body: words } = body as UpdateKnowledgeByPersonInput;
      if (ids.has(operationId!))
        return jsonResponse({ outcome: "knowledge_updated", duplicate: true, knowledge: stored });
      ids.add(operationId!);
      stored = { ...stored, ...(status ? { status } : {}), ...(words ? { body: words } : {}) };
      if (!lose) return jsonResponse({ outcome: "knowledge_updated", knowledge: stored });
      lose = false;
      throw new TypeError("The answer never came.");
    });
    vi.spyOn(useProjectsStore(), "projects", "get").mockReturnValue([
      { id: "p-1", name: "Orchard", rootPath: "/orchard" } as ProjectListRecord,
    ]);
  });

  it("archived again from the record shown active: it is archived, or nobody is told it was", async () => {
    const { setKnowledgeStatus } = useKnowledgeActions();
    await setKnowledgeStatus(item, "archived");
    expect(stored.status).toBe("archived");
    stored = item;
    showToast.mockReset();
    await setKnowledgeStatus(item, "archived");
    if (stored.status !== "archived") expect(said().join()).not.toContain(t("knowledge.knowledgeArchived"));
  });

  it("saved again: it is stored, or the editor stays open with the draft", async () => {
    const editor = useKnowledgeActions();
    editor.openKnowledgeEditor(item);
    editor.knowledgeEditorForm.value.body = "Mine.";
    await editor.saveKnowledge();
    expect(editor.knowledgeEditorOpen.value).toBe(true);
    stored = item;
    await editor.saveKnowledge();
    expect(stored.body === "Mine." || editor.knowledgeEditorOpen.value).toBe(true);
  });
});

describe("all open items, sent in batches", () => {
  const items = Array.from({ length: 250 }, (_, index) => ({ id: `i-${index}`, version: `v-${index}` }));
  const complete = () =>
    useOutstandingItemsStore().batchUpdateStatusInChunks({ items, status: "completed", expectedStatus: "pending" });
  /** The two refusals of the real API: those gone first, and only without them those that changed. */
  function serve(gone: string[], changed: string[], failing?: number) {
    let call = 0;
    harness = createStoreHarness(({ method, body }) => {
      if (method === "GET") return {};
      if ((call += 1) === failing) throw new TypeError("The answer never came.");
      const { itemIds } = body as { itemIds: string[] };
      const [missing, moved] = [gone, changed].map((ids) => itemIds.filter((id) => ids.includes(id)));
      if (missing!.length)
        return jsonResponse({ error: "Gone.", code: "invalid_input", details: { invalidItemIds: missing } }, 400);
      if (moved!.length) {
        const details = { invalidItemIds: moved, items: moved!.map((id) => ({ id, text: id, version: "new" })) };
        return jsonResponse({ error: "Outstanding item changed.", code: "conflict", details }, 409);
      }
      return {
        outcome: "outstanding_items_updated",
        updatedItemIds: itemIds,
        items: itemIds.map((id) => ({ id, version: "new" })),
        duplicate: false,
      };
    });
  }

  it("skips exactly the ones that changed and does the rest", async () => {
    serve([], ["i-3", "i-120"]);
    const result = await complete();
    expect(result.updated).toHaveLength(248);
    expect(result.skippedItemIds).toEqual(["i-3", "i-120"]);
    expect(result.failure).toBeUndefined();
  });

  it("does the rest too when one is gone and another changed", async () => {
    serve(["i-3"], ["i-4"]);
    const result = await complete();
    expect(result.failure).toBeUndefined();
    expect(result.updated).toHaveLength(248);
    expect(result.changedItems.map(({ id }) => id)).toEqual(["i-4"]);
  });

  it("tells the ones that are gone from the ones somebody changed", async () => {
    serve(["i-3", "i-5"], ["i-4"]);
    const result = await complete();
    expect(result.gone).toBe(2);
    const counts = { updated: result.updated.length, skipped: result.skippedItemIds.length };
    const message = t("outstanding.updatedAndSkipped", counts);
    expect(withGone(message, result.gone)).toBe(t("outstanding.someGone", { message, count: 2 }));
    expect(withGone(message, 0)).toBe(message);
  });

  it("keeps what earlier batches stored when one of them fails, and says it failed", async () => {
    serve([], [], 2);
    const result = await complete();
    expect(result.updated).toHaveLength(100);
    expect(result.failure).toBeDefined();
  });
});
