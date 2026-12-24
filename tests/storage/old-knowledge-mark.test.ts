// A mark 1.7.36 stored without moving the item's version conflicts between two machines until one of them edits it.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

let minutes = 0;
function later(): void {
  minutes += 1;
  vi.setSystemTime(new Date(Date.UTC(2026, 9, 1, 0, minutes)));
}

describe("a Knowledge item marked before 1.8 without a new version", () => {
  it.each(["confirm", "edit"] as const)("converges once one machine does a 1.8 %s", (action) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    later();
    const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-old-mark-")));
    tempDirs.push(parent);
    const [a, b] = ["a", "b"].map((name) => {
      const root = join(parent, name);
      mkdirSync(root);
      const store = new WorkIntelligenceStore(join(parent, `${name}.sqlite`));
      stores.push(store);
      return { root, store };
    }) as [{ root: string; store: WorkIntelligenceStore }, { root: string; store: WorkIntelligenceStore }];
    const projectId = a.store.addProject("Marks", a.root).id;
    a.store.updateProject(projectId, { status: "tracked" });
    const recorded = a.store.recordKnowledge({
      projectRoot: a.root,
      idempotencyKey: "rule",
      kind: "pattern",
      title: "Rule",
      body: "Synthetic.",
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    const knowledgeId = recorded.knowledge.id;
    const merge = (from: typeof a, into: typeof a) => {
      later();
      const result = into.store.importProjectData({
        bundle: from.store.exportProjectData({ type: "project", projectId }),
        strategy: "newer-wins",
        remap: [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(into.root) }],
      });
      if (result.outcome !== "project_data_imported") throw new Error(JSON.stringify(result));
      return result.conflicts.knowledge ?? 0;
    };
    merge(a, b);
    // As 1.7.36 stored it: the mark written, updated_at left where it was.
    (a.store as unknown as { db: DatabaseSync }).db
      .prepare("UPDATE knowledge SET review_json = ? WHERE id = ?")
      .run(JSON.stringify({ reason: "contradicted", at: new Date().toISOString() }), knowledgeId);
    expect(merge(a, b)).toBeGreaterThan(0);

    later();
    const changed = a.store.updateKnowledge({
      projectRoot: a.root,
      knowledgeId,
      ...(action === "confirm" ? { confirm: true } : { title: "Rule, edited" }),
    });
    expect(changed.outcome).toBe("knowledge_updated");
    expect(merge(a, b)).toBe(0);
    expect(merge(b, a)).toBe(0);
    const read = (machine: typeof a) =>
      (machine.store as unknown as { db: DatabaseSync }).db
        .prepare("SELECT title, updated_at, review_json, last_confirmed_at FROM knowledge")
        .all();
    expect(read(b)).toEqual(read(a));
  });
});
