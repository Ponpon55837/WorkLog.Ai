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
    // Reads the whole list the way the Web does: page numbers, or the cursor when the read hands one out (the base
    // never does, so it keeps the base behaviour).
    let cursor: string | undefined;
    for (let page = 1; ; page += 1) {
      const result = f.store.listOutstandingItems({
        projectId: owner.id,
        status: "pending",
        pageSize: 100,
        ...(cursor ? { cursor } : { page }),
      } as never) as unknown as {
        outcome: string;
        items: Array<{ id: string }>;
        pageInfo: { hasNext: boolean };
        nextCursor?: string;
      };
      if (result.outcome !== "outstanding_items") throw new Error("Unexpected list outcome.");
      if (page === 1) {
        injected = result.items[0]?.id;
        f.store.updateOutstandingItemStatus(injected!, "completed");
      }
      seen.push(...result.items.map((item) => item.id));
      cursor = result.nextCursor;
      if (!result.nextCursor && !result.pageInfo.hasNext) break;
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
