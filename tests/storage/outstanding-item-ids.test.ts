import { describe, expect, it } from "vitest";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";

type Ids = ReturnType<ReturnType<typeof fixture>["store"]["listOutstandingItemIds"]>;

function seed(count: number) {
  const f = fixture();
  const owner = f.project("ids");
  const sessionId = f.finalize(owner, "o-0", {
    completedAt: at(1),
    files: ["src/a.ts"],
    nextSteps: ["Pending step 0"],
  });
  const template = f.db.prepare("SELECT * FROM outstanding_items WHERE project_id = ?").get(owner.id) as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "outstanding_items", template);
  for (let index = 1; index < count; index += 1)
    add({
      id: `ri-${String(index).padStart(4, "0")}`,
      position: index,
      text: `Pending step ${index}`,
      status: "pending",
    });
  return { f, owner, sessionId };
}

function walk(
  f: ReturnType<typeof fixture>,
  input: Record<string, unknown>,
  limit: number,
  between?: (page: number, ids: string[]) => void,
): string[] {
  const all: string[] = [];
  let cursor: string | undefined;
  for (let page = 1; page < 500; page += 1) {
    const result: Ids = f.store.listOutstandingItemIds({ ...input, cursor, limit } as never);
    if (result.outcome !== "outstanding_item_ids") throw new Error(`Unexpected outcome ${result.outcome}.`);
    all.push(...result.itemIds);
    between?.(page, result.itemIds);
    if (result.completeness.state === "complete") break;
    cursor = (result.completeness as { nextCursor: string }).nextCursor;
  }
  return all;
}

describe("outstanding item ID walk", () => {
  it("returns every item that kept matching when items are completed between pages (#653)", () => {
    const { f, owner } = seed(120);
    let completed: string | undefined;
    const ids = walk(f, { projectId: owner.id, status: "pending" }, 100, (page, firstPage) => {
      if (page === 1) {
        completed = firstPage[0];
        f.store.updateOutstandingItemStatus(completed!, "completed", "web");
      }
    });
    const stillPending = (
      f.db
        .prepare("SELECT id FROM outstanding_items WHERE project_id = ? AND status = 'pending'")
        .all(owner.id) as Array<{ id: string }>
    ).map((row) => row.id);
    expect(stillPending).toHaveLength(119);
    expect(ids.filter((id) => id !== completed).sort()).toEqual(stillPending.sort());
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("is ordered by item ID, so a page boundary never depends on session order or position", () => {
    const { f, owner } = seed(30);
    const ids = walk(f, { projectId: owner.id }, 7);
    expect(ids).toEqual([...ids].sort());
    expect(ids).toHaveLength(30);
  });

  it("applies the list filters: status, closer, dates and the project", () => {
    const { f, owner } = seed(10);
    const other = f.project("other");
    f.finalize(other, "x-0", { completedAt: at(1), files: [], nextSteps: ["Elsewhere"] });
    f.store.updateOutstandingItemStatus("ri-0001", "completed", "web");
    expect(walk(f, { projectId: owner.id, status: "completed" }, 5)).toEqual(["ri-0001"]);
    expect(walk(f, { projectId: owner.id, status: "completed", closedBy: ["user"] }, 5)).toEqual(["ri-0001"]);
    expect(walk(f, { projectId: owner.id, status: "completed", closedBy: ["later_session"] }, 5)).toEqual([]);
    expect(walk(f, { projectId: owner.id, from: "2030-01-01" }, 5)).toEqual([]);
    expect(walk(f, {}, 5)).toHaveLength(10);
    expect(walk(f, { projectRoot: owner.root }, 5)).toHaveLength(9);
  });

  it("leaves out items of voided Sessions and of a project that is no longer tracked", () => {
    const { f, owner, sessionId } = seed(5);
    const other = f.project("second");
    f.finalize(other, "y-0", { completedAt: at(1), files: [], nextSteps: ["Other step"] });
    f.db.prepare("UPDATE outstanding_items SET source_session_id = ? WHERE id = 'ri-0002'").run(sessionId);
    f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at(5), sessionId);
    expect(walk(f, { projectId: owner.id }, 10)).toEqual([]);
    f.store.updateProject(other.id, { status: "paused" } as never);
    const skipped = f.store.listOutstandingItemIds({ projectId: other.id });
    expect(skipped.outcome).toBe("skipped");
    expect(walk(f, {}, 10)).toEqual([]);
  });

  it("lists items held by a pending cleanup request: a person selecting all still sees what the request protects", () => {
    const { f, owner } = seed(4);
    const request = f.store.createOutstandingCleanupRequest({ projectId: owner.id, idempotencyKey: "held-1" } as never);
    expect((request as { outcome: string }).outcome).toBe("outstanding_cleanup_request_created");
    expect(walk(f, { projectId: owner.id }, 10)).toHaveLength(4);
  });

  it("refuses a cursor made for another filter and a cursor that is not one", () => {
    const { f, owner } = seed(12);
    const page = f.store.listOutstandingItemIds({ projectId: owner.id, limit: 5 });
    if (page.outcome !== "outstanding_item_ids" || page.completeness.state !== "partial")
      throw new Error("Expected a partial page.");
    const cursor = (page.completeness as { nextCursor: string }).nextCursor;
    expect(f.store.listOutstandingItemIds({ projectId: owner.id, status: "completed", cursor }).outcome).toBe(
      "invalid_cursor",
    );
    expect(f.store.listOutstandingItemIds({ projectId: owner.id, cursor: "not-a-cursor" }).outcome).toBe(
      "invalid_cursor",
    );
    expect(f.store.listOutstandingItemIds({ projectId: owner.id, cursor }).outcome).toBe("outstanding_item_ids");
  });

  it("keeps the batch update's expectedStatus protection and names the stale IDs", () => {
    const { f, owner } = seed(6);
    const ids = walk(f, { projectId: owner.id }, 10);
    f.store.updateOutstandingItemStatus(ids[0]!, "not_needed", "web");
    const result = f.store.batchUpdateOutstandingItemStatus({
      itemIds: ids,
      status: "completed",
      expectedStatus: "pending",
    });
    expect(result).toMatchObject({ outcome: "rejected", reason: "status_conflict", invalidItemIds: [ids[0]] });
    const retry = f.store.batchUpdateOutstandingItemStatus({
      itemIds: ids.slice(1),
      status: "completed",
      expectedStatus: "pending",
    });
    expect(retry).toMatchObject({ outcome: "outstanding_items_updated", updatedItemIds: ids.slice(1) });
  });
});
