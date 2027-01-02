// The computers of one person that keep one Knowledge page, each reached through its store and the files it exports.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, expect, vi } from "vitest";
import type { KnowledgePageContext, KnowledgePageSection, ProjectDataExport } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importChoosing } from "./import-choices.js";
import { makeTemporaryDirectory } from "./temporary-directory.js";

export const SLUG = "architecture";
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

export const section = (
  heading: string,
  sourceSessionIds: string[],
  content = `${heading} rule.`,
): KnowledgePageSection => ({
  heading,
  content,
  sourceSessionIds,
});
export const at = (hour: number, minute = 0) => new Date(Date.UTC(2030, 0, 1, hour, minute)).toISOString();

/** Machines of one person: the same folder, one database each, one clock. */
export function setup() {
  const root = makeTemporaryDirectory("wi-import-progress-");
  tempDirs.push(root);
  mkdirSync(join(root, "apiary"));
  const projectRoot = canonicalizeProjectRoot(join(root, "apiary"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse(at(12)));
  const tick = () => vi.advanceTimersByTime(1000);
  let counter = 0;

  function machine(from?: ProjectDataExport) {
    const store = new WorkIntelligenceStore(join(root, `${(counter += 1)}.db`));
    stores.push(store);
    const db = (store as unknown as { db: DatabaseSync }).db;
    if (from) {
      store.importProjectData({ bundle: from });
    } else {
      store.addProject("Apiary", projectRoot);
    }
    const projectId = (db.prepare("SELECT id FROM projects").get() as { id: string }).id;
    store.updateProject(projectId, { status: "tracked" });
    const finalize = (files: string[] | undefined, completedAt: string) => {
      tick();
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: `session-${(counter += 1)}`,
        title: `Session ${counter}`,
        summary: "Synthetic.",
        ...(files ? { changedFiles: files } : {}),
        completedAt,
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
      tick();
      return result.session.id;
    };
    const read = (slug = SLUG) => {
      tick();
      const result = store.getKnowledgePageContext({ projectRoot, slug });
      if (result.outcome !== "knowledge_page_context") throw new Error(result.outcome);
      return result as KnowledgePageContext;
    };
    const mark = (context = read(), slug = SLUG) => {
      tick();
      const through = context.sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1)?.id;
      store.markKnowledgePageChecked({
        projectRoot,
        slug,
        reviewToken: context.reviewToken,
        ...(through ? { throughSessionId: through } : {}),
      });
    };
    const drain = (slug = SLUG) => {
      const given = new Set<string>();
      for (let round = 0; round < 20; round += 1) {
        const context = read(slug);
        const waiting = context.sessions.filter(({ reasons }) => reasons?.some((r) => r === "new" || r === "late"));
        if (waiting.length === 0) break;
        for (const { id } of waiting) given.add(id);
        mark(context, slug);
      }
      return given;
    };
    const save = (input: Record<string, unknown>, slug = SLUG) => {
      tick();
      const result = store.saveKnowledgePage({
        projectRoot,
        slug,
        idempotencyKey: `save-${(counter += 1)}`,
        ...input,
      });
      if (result.outcome !== "knowledge_page_saved") throw new Error(result.outcome);
    };
    const create = (sections: KnowledgePageSection[], slug = SLUG) => {
      store.requestKnowledgePageUpdate({ projectRoot, slug, title: slug, question: `What is ${slug}?` });
      save({ reviewToken: read(slug).reviewToken, sections }, slug);
      mark(read(slug), slug);
    };
    const state = () => {
      const found = store.listKnowledgePages({ projectRoot });
      if (found.outcome !== "knowledge_pages") throw new Error(found.outcome);
      const page = found.items.find((item) => item.slug === SLUG)!;
      return `${page.status}/${page.newSessionCount}`;
    };
    const dump = () => {
      tick();
      return JSON.parse(JSON.stringify(store.exportProjectData({ projectIds: [projectId] }))) as ProjectDataExport;
    };
    const load = (bundle: ProjectDataExport, strategy: "merge" | "newer-wins" = "newer-wins") => {
      tick();
      const result = importChoosing(store, { bundle, strategy });
      if (result.outcome !== "project_data_imported") throw new Error(result.outcome);
      return result;
    };
    const row = (slug = SLUG) =>
      db
        .prepare(
          `SELECT version, covered_through_completed_at AS c, covered_through_session_id AS i,
             checked_through_session_id AS k, reviewed_through_revision AS r, review_basis_json AS w,
             sections_json AS s FROM knowledge_pages WHERE slug = ?`,
        )
        .get(slug) as {
        version: number;
        c: string;
        i: string | null;
        k: string | null;
        r: number;
        w: string | null;
        s: string;
      };
    const setFiles = (sessionId: string, changedFiles: string[]) => {
      tick();
      store.updateSessionMetadata({ sessionId, changedFiles, changedFilesMode: "replace" });
    };
    const link = (sessionId: string, relatedSessionId: string, linked = true) => {
      tick();
      store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked }, "agent");
    };
    const remove = (sessionId: string) => {
      tick();
      store.setSessionVoid({ sessionId, voided: true, reason: "Fixture." });
      store.deleteSession(sessionId);
    };
    const revision = () => (db.prepare("SELECT data_revision AS r FROM change_revisions").get() as { r: number }).r;
    return {
      store,
      db,
      finalize,
      read,
      mark,
      drain,
      save,
      create,
      state,
      dump,
      load,
      row,
      setFiles,
      link,
      remove,
      revision,
    };
  }

  /** A machine with a page of two sections, A citing a Session of src/a.ts and B one of src/b.ts. */
  const written = (bFiles: string[] | undefined = ["src/b.ts"]) => {
    const left = machine();
    const a = left.finalize(["src/a.ts"], at(10));
    const b = left.finalize(bFiles, at(10, 1));
    left.create([section("A", [a]), section("B", [b])]);
    return { left, a, b };
  };
  return { machine, written, tick, projectRoot };
}

/** Importing the same file again writes nothing. */
export function again(target: ReturnType<ReturnType<typeof setup>["machine"]>, bundle: ProjectDataExport) {
  const before = [target.row(), target.revision()];
  target.load(bundle);
  expect([target.row(), target.revision()]).toEqual(before);
}
