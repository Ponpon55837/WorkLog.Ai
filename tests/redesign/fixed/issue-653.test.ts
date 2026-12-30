// Reproduction of #653, written only against calls that exist on the base ref (3028c80a); it states what the fix promises.
import { describe, expect, it } from "vitest";
import { fixture, copyRows, at } from "../../helpers/repro-fixture.js";

describe("#653", () => {
  it("#653: select-all keeps the item that was pending when the list was first read", () => {
    const f = fixture();
    const owner = f.project("pending");
    f.finalize(owner, "o-0", { completedAt: at(1), files: ["src/a.ts"], nextSteps: ["Pending step 0"] });
    const template = f.db.prepare("SELECT * FROM outstanding_items WHERE project_id = ?").get(owner.id) as Record<
      string,
      unknown
    >;
    const add = copyRows(f.db, "outstanding_items", template);
    for (let index = 1; index < 120; index += 1)
      add({ id: `ro-${index}`, position: index, text: `Pending step ${index}`, status: "pending" });
    const seen: string[] = [];
    let injected: string | undefined;
    const complete = (firstId: string | undefined) => {
      injected = firstId;
      f.store.updateOutstandingItemStatus(firstId!, "completed", "web");
    };
    // Select-all reads the whole list: through the ID walk when the build has one, otherwise page by page as the base did.
    const walk = (f.store as unknown as { listOutstandingItemIds?: (input: object) => unknown }).listOutstandingItemIds;
    if (walk) {
      let cursor: string | undefined;
      for (let page = 1; page < 100; page += 1) {
        const result = walk.call(f.store, { projectId: owner.id, status: "pending", limit: 100, cursor }) as {
          outcome: string;
          itemIds: string[];
          completeness: { state: string; nextCursor?: string };
        };
        if (result.outcome !== "outstanding_item_ids") throw new Error("Unexpected walk outcome.");
        if (page === 1) complete(result.itemIds[0]);
        seen.push(...result.itemIds);
        if (result.completeness.state === "complete") break;
        cursor = result.completeness.nextCursor;
      }
    } else {
      for (let page = 1; ; page += 1) {
        const result = f.store.listOutstandingItems({ projectId: owner.id, status: "pending", pageSize: 100, page });
        if (result.outcome !== "outstanding_items") throw new Error("Unexpected list outcome.");
        if (page === 1) complete(result.items[0]?.id);
        seen.push(...result.items.map((item) => item.id));
        if (!result.pageInfo.hasNext) break;
      }
    }
    const stillPending = (
      f.db
        .prepare("SELECT id FROM outstanding_items WHERE project_id = ? AND status = 'pending'")
        .all(owner.id) as Array<{ id: string }>
    ).map((row) => row.id);
    expect(new Set(seen.filter((id) => id !== injected))).toEqual(new Set(stillPending));
    expect(stillPending).toHaveLength(119);
  });
});
