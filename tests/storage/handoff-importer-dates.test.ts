import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { discoverHandoffCandidates, handoffCompletedAt } from "../../packages/storage/src/handoff-importer.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// The handoff importer reads its Session time through `readInstant` (plan K2, r7i H1, r7j I10): a recorded date that
// is not on the calendar, or a modified time outside UTC years 0000–9999, skips the file with a reason that quotes
// the date; the idempotency lookup runs first, so a file already imported stays "already imported".

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

function handoff(date: string): string {
  return `# Fictional orchard handoff\n\nStatus: complete\nRecorded date: ${date}\n\n## Summary\nPruned the synthetic cache.\n`;
}

function trackedProject(): { store: WorkIntelligenceStore; root: string; directory: string } {
  const root = makeTemporaryDirectory("work-intelligence-handoff-dates-");
  tempDirs.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Fictional orchard project", root);
  store.updateProject(project.id, { status: "tracked" });
  const directory = join(root, ".openspec", "handoffs");
  mkdirSync(directory, { recursive: true });
  return { store, root, directory };
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("handoff Session times", () => {
  it("takes a calendar recorded date at noon UTC, and otherwise the modified time when it is an instant", () => {
    const modified = new Date("2026-09-14T08:30:00.000Z");
    expect(handoffCompletedAt(modified, "2026-09-14")).toEqual({ completedAt: "2026-09-14T12:00:00.000Z" });
    expect(handoffCompletedAt(modified)).toEqual({ completedAt: "2026-09-14T08:30:00.000Z" });
  });

  it("skips a recorded date that is not on the calendar and quotes it", () => {
    const skipped = handoffCompletedAt(new Date("2026-09-14T08:30:00.000Z"), "2026-02-30");
    expect(skipped).toMatchObject({ reason: "invalid_date" });
    expect("detail" in skipped && skipped.detail).toContain('"2026-02-30"');
  });

  it("skips a modified time past year 9999 and names it", () => {
    const skipped = handoffCompletedAt(new Date(Date.UTC(10_000, 0, 1)));
    expect(skipped).toMatchObject({ reason: "invalid_date" });
    expect("detail" in skipped && skipped.detail).toContain("+010000-01-01T00:00:00.000Z");
  });

  it("lists an unreadable date as skipped, with nothing imported", () => {
    const { store, root, directory } = trackedProject();
    writeFileSync(join(directory, "never.md"), handoff("2026-02-30"), "utf8");

    expect(discoverHandoffCandidates(root).candidates[0]).toMatchObject({
      decision: "excluded",
      reason: "invalid_date",
    });
    const preview = store.previewHandoffImport({ projectRoot: root });
    expect("items" in preview && preview.items[0]).toMatchObject({ decision: "excluded", reason: "invalid_date" });
    expect("items" in preview && preview.items[0]?.detail).toContain('"2026-02-30"');
    const result = store.importHandoffs({ projectRoot: root, sourcePaths: [".openspec/handoffs/never.md"] });
    expect(result).toMatchObject({ outcome: "imported", imported: [], failures: [] });
    expect("skipped" in result && result.skipped.map((item) => item.reason)).toEqual(["invalid_date"]);
  });

  it("looks up an imported handoff before deciding on its date", () => {
    const { store, root, directory } = trackedProject();
    writeFileSync(join(directory, "done.md"), handoff("2026-09-14"), "utf8");
    const first = store.importHandoffs({ projectRoot: root, sourcePaths: [".openspec/handoffs/done.md"] });
    expect("imported" in first && first.imported).toHaveLength(1);
    writeFileSync(join(directory, "done.md"), handoff("2026-02-30"), "utf8");

    const preview = store.previewHandoffImport({ projectRoot: root });
    expect("items" in preview && preview.items[0]).toMatchObject({ decision: "already_imported" });
    const again = store.importHandoffs({ projectRoot: root, sourcePaths: [".openspec/handoffs/done.md"] });
    expect(again).toMatchObject({ outcome: "imported", imported: [], failures: [] });
  });
});
