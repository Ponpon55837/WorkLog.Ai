import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { KnowledgePageContext } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { putBackLegacyRevisions } from "../helpers/legacy-attention-revisions.js";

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
    return result as KnowledgePageContext;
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
  const hide = () => {
    const pointer = item()!;
    store.updateAttentionPreference({
      projectId,
      kind: "knowledge_page",
      sourceId: pointer.sourceId,
      sourceRevision: pointer.sourceRevision,
      expectedRevision: pointer.preference!.revision,
      action: "hide",
    });
  };
  /** Reads and marks until nothing waits. */
  const markAll = () => {
    for (let round = 0; round < 5; round += 1) {
      const context = read();
      const last = context.sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1)?.id;
      store.markKnowledgePageChecked({
        projectRoot,
        slug: SLUG,
        reviewToken: context.reviewToken,
        ...(last ? { throughSessionId: last } : {}),
      });
    }
  };
  hide();
  expect(item()).toBeUndefined();
  return { store, finalize, item, hide, markAll, position: tied[0]!, after: tied[1]! };
}

describe("the attention revision of a Knowledge page", () => {
  it("keeps a hidden page hidden when a waiting Session it showed is rewritten", () => {
    const { store, item, after } = hiddenPage();

    store.updateSessionMetadata({ sessionId: after, changedFiles: ["src/smoker.ts"], changedFilesMode: "replace" });

    expect(item()).toBeUndefined();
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

  it("brings it back for late Sessions that take the place of as many the reader marked", () => {
    const { finalize, item, hide, markAll } = hiddenPage();
    markAll();
    for (let index = 0; index < 3; index += 1) finalize(PAST);
    hide();
    markAll();
    expect(item()).toBeUndefined();

    for (let index = 0; index < 3; index += 1) finalize(PAST);

    expect(item()).toMatchObject({ reason: "new_data", count: 3 });
  });

  it("freezes the text released versions stored when nothing waits late or at the position's instant", () => {
    const { store, finalize, hide, markAll } = hiddenPage();
    markAll();
    const later = ["2026-02-01T10:00:00.000Z", "2026-02-02T10:00:00.000Z", "2026-02-03T10:00:00.000Z"].map(finalize);
    const db = (store as unknown as { db: DatabaseSync }).db;
    const page = db
      .prepare(
        `SELECT kp.*, s.completed_at AS checked_at FROM knowledge_pages kp JOIN sessions s ON s.id = kp.checked_through_session_id`,
      )
      .get() as Record<string, string | number>;
    const { updated } = db
      .prepare(
        `SELECT MAX(COALESCE(content_updated_at, updated_at)) AS updated FROM sessions
         WHERE id IN (SELECT value FROM json_each(?))`,
      )
      .get(JSON.stringify(later)) as { updated: string };
    const kind = "knowledge_page";
    const target = { kind, sourceId: page.id, projectId: page.project_id, slug: SLUG };
    // As version 1.7.36 computes it (`attention-service.ts` there).
    const released = [
      JSON.stringify([kind, page.project_id, page.id]),
      "new_data",
      3,
      page.updated_at,
      target,
      [
        page.version,
        page.updated_at,
        { sessionId: page.checked_through_session_id, completedAt: page.checked_at },
        null,
        JSON.stringify([3, updated, later.sort().at(-1)]),
      ],
    ];

    hide();
    putBackLegacyRevisions(db);
    expect(db.prepare("SELECT source_revision AS r FROM attention_preferences").get()).toEqual({
      r: createHash("sha256").update(JSON.stringify(released)).digest("hex"),
    });
  });
});
