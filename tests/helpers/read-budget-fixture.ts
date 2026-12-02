import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

export const READ_BUDGET_PAGE_SIZE = 10;

/**
 * Every read of a project row returns its root path, so a root under the platform's temp directory (/tmp on Linux,
 * /var/folders/… on macOS) would make the measured bytes differ by platform. The project root is padded to this
 * length on every platform, so the probe measures the same bytes everywhere.
 */
export const READ_BUDGET_ROOT_LENGTH = 96;

export interface ReadBudgetFixture {
  store: WorkIntelligenceStore;
  root: string;
  projectId: string;
  newestSessionId: string;
  close(): void;
}

export interface ReadBudgetPath {
  name: string;
  items: number;
  run(fixture: ReadBudgetFixture): unknown;
}

export const KNOWN_UNBOUNDED_PATHS: readonly (ReadBudgetPath & { phase: number })[] = [
  {
    name: "knowledge.list",
    items: READ_BUDGET_PAGE_SIZE,
    phase: 3,
    run: ({ store, projectId }) => store.searchKnowledge({ projectId, page: 1, pageSize: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "knowledge.search.compact",
    items: READ_BUDGET_PAGE_SIZE,
    phase: 3,
    run: ({ store, projectId }) =>
      store.searchKnowledgeCompactForAgent({ projectId, query: "hive", limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "knowledgePages.list",
    items: READ_BUDGET_PAGE_SIZE,
    phase: 3,
    run: ({ store }) => store.listKnowledgePages({}),
  },
];

export const READ_BUDGET_PATHS: readonly ReadBudgetPath[] = [
  {
    name: "sessions.list",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) =>
      store.listSessionsPage({ projectId, trackedOnly: true, page: 1, pageSize: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "sessions.cursor",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) =>
      store.listSessionsByCursor({ projectId, trackedOnly: true }, { limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "sessions.cursor (all projects, voided only)",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store }) =>
      store.listSessionsByCursor({ trackedOnly: true, voided: "only" }, { limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "sessions.cursor (all projects, one Agent)",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store }) =>
      store.listSessionsByCursor({ trackedOnly: true, agentClient: "codex" }, { limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "sessions.cursor (all projects, commit)",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store }) =>
      store.listSessionsByCursor({ trackedOnly: true, commitSha: "abcdef1" }, { limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "outstanding.ids",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) => store.listOutstandingItemIds({ projectId, limit: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "outstanding.list",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) => store.listOutstandingItems({ projectId, page: 1, pageSize: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "agentReads.list",
    items: READ_BUDGET_PAGE_SIZE,
    run: ({ store, projectId }) => store.listAgentReads({ projectId, page: 1, pageSize: READ_BUDGET_PAGE_SIZE }),
  },
  {
    name: "session.detail",
    items: 1,
    run: ({ store, newestSessionId }) => store.getSessionDetail(newestSessionId),
  },
];

/** Builds one tracked project whose history size is `history` Sessions, with Knowledge, Outstanding items and Agent reads in proportion. */
export function createReadBudgetFixture(history: number): ReadBudgetFixture {
  const base = mkdtempSync(join(tmpdir(), "wi-rb-"));
  const padding = READ_BUDGET_ROOT_LENGTH - base.length - 1;
  if (padding < 1) throw new Error(`The temp directory ${base} is longer than the fixed project root length.`);
  const root = join(base, "r".repeat(padding));
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Apiary", root);
  store.updateProject(project.id, { status: "tracked" });
  let newestSessionId = "";
  for (let index = 0; index < history; index += 1) {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `budget-${index}`,
      title: `Hive session ${index}`,
      summary: `Tended frame ${index} of the apiary.`,
      completedAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
      workSummary: {
        outcomes: [`Outcome ${index}`],
        scope: [`src/hive-${index % 20}.ts`],
        decisions: [],
        verification: ["pnpm test passed"],
        nextSteps: index % 2 === 0 ? [`Inspect frame ${index}`] : [],
      },
      changedFiles: [`src/hive-${index % 20}.ts`, `src/frame-${index % 40}/index.ts`],
      verification: { status: "passed", summary: "synthetic" },
      events: [
        {
          type: "execution",
          summary: `Step ${index}`,
          occurredAt: new Date(Date.UTC(2026, 0, 1, 0, 0, index)).toISOString(),
        },
      ],
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    newestSessionId = result.session.id;
  }
  for (let index = 0; index < Math.max(1, Math.floor(history / 3)); index += 1) {
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `budget-knowledge-${index}`,
      kind: "gotcha",
      title: `Hive knowledge ${index}`,
      body: "Synthetic hive knowledge body.",
      appliesTo: [`src/hive-${index % 20}.ts`],
    });
    store.recordAgentRead({ tool: "work_recall", projectId: project.id, result: { outcome: "recall" } });
  }
  for (let index = 0; index < Math.max(1, Math.floor(history / 4)); index += 1) {
    store.requestKnowledgePageUpdate({
      projectRoot: root,
      slug: `hive-page-${index}`,
      title: `Hive page ${index}`,
      question: `What should be known about hive ${index}?`,
    });
  }
  return {
    store,
    root,
    projectId: project.id,
    newestSessionId,
    close() {
      store.close();
      rmSync(base, { recursive: true, force: true });
    },
  };
}
