import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { pagesHeld, pagesTruth } from "../helpers/knowledge-page-truth.js";
import { settle } from "../helpers/session-paths-world.js";

// Two processes on one file (#659): what one writes while the other reads or saves a page is never lost to its state.

const SLUG = "architecture";
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "wi-page-state-two-"));
  directories.push(root);
  const projectRoot = join(root, "apiary");
  mkdirSync(projectRoot);
  const open = () => {
    const store = new WorkIntelligenceStore(join(root, "work.db"));
    stores.push(store);
    return store;
  };
  const [here, there] = [open(), open()];
  const project = here.addProject("Apiary", projectRoot);
  here.updateProject(project.id, { status: "tracked" });
  here.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  const finalize = (store: WorkIntelligenceStore, key: string) => {
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `${key} summary.`,
      workSummary: { outcomes: [`${key} outcome`], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/hive.ts"],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result.session.id;
  };
  const read = (store: WorkIntelligenceStore) => {
    const result = store.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (result.outcome !== "knowledge_page_context") throw new Error(result.outcome);
    return result;
  };
  const save = (store: WorkIntelligenceStore, key: string, source: string, reviewToken: string) =>
    store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key,
      sections: [{ heading: "Hive", content: `Hive ${key}.`, sourceSessionIds: [source] }],
      reviewToken,
    }).outcome;
  const agrees = () => {
    settle(here.databaseHandle, KNOWLEDGE_PAGE_STATE, 50);
    expect(pagesHeld(here.databaseHandle)).toEqual(pagesTruth(here.databaseHandle));
  };
  return { here, there, project, finalize, read, save, agrees };
}

describe("the state of a Knowledge page with two processes", () => {
  it("keeps an earlier Session that another process brings in while the page is read, and counts it after the save", () => {
    const { here, there, project, finalize, read, save, agrees } = setup();
    const source = finalize(here, "source");
    finalize(here, "second");
    const db = here.databaseHandle;
    const prepare = db.prepare.bind(db);
    let armed = true;
    db.prepare = ((sql: string) => {
      if (armed && sql.includes("FROM knowledge_pages WHERE project_id")) {
        armed = false;
        const early = finalize(there, "early");
        there.databaseHandle
          .prepare("UPDATE sessions SET completed_at = '2020-01-01T00:00:00.000Z' WHERE id = ?")
          .run(early);
      }
      return prepare(sql);
    }) as typeof db.prepare;
    const token = read(here).reviewToken;
    db.prepare = prepare;
    expect(armed).toBe(false);

    expect(save(here, "v1", source, token)).toBe("knowledge_page_saved");

    agrees();
    expect(here.listKnowledgePagesByCursor({ projectId: project.id })).toMatchObject({
      items: [{ newSessionCount: 1, lateSessionCount: 1 }],
    });
  });

  it("refuses the second of two saves from the same version and holds the first", () => {
    const { here, there, project, finalize, read, save, agrees } = setup();
    const source = finalize(here, "source");
    expect(save(here, "v1", source, read(here).reviewToken)).toBe("knowledge_page_saved");
    finalize(here, "next");
    const [mine, theirs] = [read(here).reviewToken, read(there).reviewToken];

    expect(save(there, "theirs", source, theirs)).toBe("knowledge_page_saved");
    expect(save(here, "mine", source, mine)).toBe("version_conflict");

    agrees();
    expect(here.listKnowledgePagesByCursor({ projectId: project.id })).toMatchObject({
      items: [{ version: 2, newSessionCount: 0 }],
      totals: { pages: 1, waiting: 0 },
    });
  });
});
