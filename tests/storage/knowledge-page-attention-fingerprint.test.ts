import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const SLUG = "architecture";
const PAST = "2026-01-01T10:00:00.000Z";
const TIED = "2026-01-02T10:00:00.000Z";
const LATER = "2026-01-03T10:00:00.000Z";
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A page read and marked through a Session at `TIED`, with later Sessions waiting, then hidden from attention. */
function hiddenPage() {
  const root = mkdtempSync(join(tmpdir(), "wi-page-fingerprint-"));
  tempDirs.push(root);
  mkdirSync(join(root, "apiary"));
  const projectRoot = canonicalizeProjectRoot(join(root, "apiary"));
  const store = new WorkIntelligenceStore(join(root, "work.db"));
  stores.push(store);
  const projectId = store.addProject("Apiary", projectRoot).id;
  store.updateProject(projectId, { status: "tracked" });
  let counter = 0;
  const finalize = (completedAt: string) => {
    counter += 1;
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${counter}`,
      title: `Session ${counter}`,
      summary: `Summary ${counter}.`,
      changedFiles: ["src/hive.ts"],
      verification: { status: "passed" },
      completedAt,
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const read = () => {
    const result = store.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (result.outcome !== "knowledge_page_context") throw new Error(result.outcome);
    return result;
  };
  const seed = finalize(PAST);
  store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  store.saveKnowledgePage({
    projectRoot,
    slug: SLUG,
    idempotencyKey: "first",
    reviewToken: read().reviewToken,
    sections: [{ heading: "Hive", content: "Hive rule.", sourceSessionIds: [seed] }],
  });
  const tied = [finalize(TIED), finalize(TIED)].sort();
  for (let index = 0; index < 3; index += 1) finalize(LATER);
  const marked = store.markKnowledgePageChecked({
    projectRoot,
    slug: SLUG,
    reviewToken: read().reviewToken,
    throughSessionId: tied[0]!,
  });
  if (marked.outcome !== "knowledge_page_checked") throw new Error(marked.outcome);
  const item = (view?: "suppressed") => {
    const result = store.getAttention({ projectId, kind: "knowledge_page", view, pageSize: 50 });
    if (result.outcome !== "attention") throw new Error(result.outcome);
    return result.items[0];
  };
  const pointer = item()!;
  store.updateAttentionPreference({
    projectId,
    kind: "knowledge_page",
    sourceId: pointer.sourceId,
    sourceRevision: pointer.sourceRevision,
    expectedRevision: pointer.preference!.revision,
    action: "hide",
  });
  expect(item()).toBeUndefined();
  return { store, finalize, item, position: tied[0]!, after: tied[1]! };
}

describe("the attention revision of a Knowledge page", () => {
  it("brings a hidden page back when a Session at the position's instant, after it by id, is rewritten", () => {
    const { store, item, after } = hiddenPage();

    store.updateSessionMetadata({ sessionId: after, changedFiles: ["src/smoker.ts"], changedFilesMode: "replace" });

    expect(item()).toBeDefined();
  });

  it("brings it back when a Session at that instant with a smaller id is recorded late", () => {
    // Ids are random: record into fresh pages until one lands before the position.
    for (let attempt = 0; attempt < 40; attempt += 1) {
      const { finalize, item, position } = hiddenPage();
      if (finalize(TIED) > position) continue;
      expect(item()).toBeDefined();
      return;
    }
    throw new Error("No Session sorted before the position in 40 attempts");
  });

  it("keeps it hidden when only the label of the position is gained or lost", () => {
    const { store, item } = hiddenPage();
    const db = (store as unknown as { db: DatabaseSync }).db;

    db.exec("UPDATE knowledge_pages SET checked_through_session_id = NULL");

    expect(item()).toBeUndefined();
  });
});
