import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "./build-projections.js";

/** The forms a finalize takes, by what it writes. */
export const SHAPES = ["minimal", "whole", "continuing", "rewriting"] as const;
export type Shape = (typeof SHAPES)[number];

const START_KEY = "retry-rewriting";
const PAGE = "architecture";
const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour)).toISOString();

const diagram = (label: string) => ({
  kind: "architecture" as const,
  formatVersion: 1 as const,
  title: "Fictional flow",
  source: JSON.stringify({ version: 1, nodes: [{ id: "shed", label }], edges: [] }),
});

const work = (nextSteps: string[], decisions: NonNullable<FinalizeSessionInput["workSummary"]>["decisions"] = []) => ({
  outcomes: ["Fictional outcome"],
  scope: ["src"],
  decisions,
  verification: ["Fictional check"],
  nextSteps,
});

function finalized(store: WorkIntelligenceStore, input: FinalizeSessionInput): string {
  const result = store.finalizeSession(input);
  if (result.outcome !== "finalized") throw new Error(`Could not finalize ${input.idempotencyKey}: ${result.outcome}`);
  return result.session.id;
}

function rule(store: WorkIntelligenceStore, projectRoot: string, name: string): string {
  const result = store.recordKnowledge(
    {
      projectRoot,
      idempotencyKey: name,
      kind: "gotcha",
      title: `Rule ${name}`,
      body: `Fictional rule ${name}.`,
      appliesTo: [`src/${name}.ts`],
    },
    "agent",
  );
  if (result.outcome !== "knowledge_recorded") throw new Error(`Could not record ${name}: ${result.outcome}`);
  return result.knowledge.id;
}

/** A page that has reviewed every Session so far, so the next one can say it maintained the page. */
function reviewedPage(store: WorkIntelligenceStore, projectRoot: string, source: string): void {
  store.requestKnowledgePageUpdate({ projectRoot, slug: PAGE });
  const read = store.getKnowledgePageContext({ projectRoot, slug: PAGE });
  if (read.outcome !== "knowledge_page_context") throw new Error(`Could not read ${PAGE}: ${read.outcome}`);
  const saved = store.saveKnowledgePage({
    projectRoot,
    slug: PAGE,
    idempotencyKey: PAGE,
    reviewToken: read.reviewToken,
    sections: [{ heading: "Shed", content: "The fictional shed.", sourceSessionIds: [source] }],
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(`Could not save ${PAGE}: ${saved.outcome}`);
}

function requests(projectRoot: string, seeded: { source: string; other: string; items: string[]; rules: string[] }) {
  const request = (shape: Shape, rest: Partial<FinalizeSessionInput>): FinalizeSessionInput => ({
    projectRoot,
    idempotencyKey: `retry-${shape}`,
    title: `Fictional ${shape} work`,
    summary: `Fictional ${shape} work is done.`,
    ...rest,
  });
  const everyPart: Partial<FinalizeSessionInput> = {
    workSummary: work(
      ["Fictional step one", "Fictional step two"],
      [
        { text: "Fictional choice of the user", origin: "user_requested" },
        { text: "Fictional choice of the Agent", origin: "agent_autonomous" },
      ],
    ),
    verification: { status: "passed", summary: "Fictional checks passed.", gaps: ["Fictional phone not run"] },
    changedFiles: ["src/a.ts", "src/b.ts"],
    changedFileChanges: [{ path: "src/a.ts", status: "modified" }],
    changedFilesProvenance: [{ path: "src/b.ts", sources: ["agent"], references: ["Fictional note"] }],
    git: { branch: "main", dirty: false },
    events: [{ type: "note", summary: "Fictional note" }],
    handoffContent: "# Fictional handoff\n\nStatus: complete\n",
    diagrams: [diagram("Fictional shed")],
    agentModel: "fiction-model",
    externalSessionId: "external",
  };
  return {
    minimal: request("minimal", { workSummary: work([]), changedFiles: [], verification: { status: "not_run" } }),
    whole: request("whole", {
      ...everyPart,
      parentSessionId: seeded.source,
      relatedSessionIds: [seeded.other],
      resolvedOutstandingItemIds: [seeded.items[0]!],
      supersededOutstandingItemIds: [seeded.items[1]!],
      appliedKnowledgeIds: [seeded.rules[0]!],
      contradictedKnowledgeIds: [seeded.rules[1]!],
      maintainedKnowledgePages: [PAGE],
    }),
    continuing: request("continuing", {
      workSummary: work([]),
      verification: { status: "passed" },
      changedFiles: ["src/a.ts"],
      parentSessionId: seeded.source,
      resolvedOutstandingItemIds: seeded.items,
    }),
    rewriting: request("rewriting", everyPart),
  } satisfies Record<Shape, FinalizeSessionInput>;
}

/** One database with what the requests build on, copied for each attempt, so that every attempt starts from the same bytes. */
export class RetryBase {
  public readonly requests: Record<Shape, FinalizeSessionInput>;
  private readonly directory = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-retry-")));
  private readonly template = join(this.directory, "template.sqlite");
  private copies = 0;

  public constructor() {
    const root = join(this.directory, "orchard");
    mkdirSync(root);
    const store = new WorkIntelligenceStore(this.template);
    try {
      store.updateProject(store.addProject("Fictional orchard", root).id, { status: "tracked" });
      const seed = (key: string, hour: number, nextSteps: string[]) =>
        finalized(store, {
          projectRoot: root,
          idempotencyKey: key,
          title: `Seed ${key}`,
          summary: `Seed ${key} summary.`,
          completedAt: at(hour),
          workSummary: work(nextSteps),
          changedFiles: ["src/a.ts"],
          verification: { status: "passed" },
        });
      const source = seed("source", 1, ["Fictional open item", "Another fictional open item"]);
      const other = seed("other", 2, []);
      const items = store.listOutstandingItems({ projectRoot: root });
      if (!("items" in items)) throw new Error("Could not list the seeded items.");
      const rules = [rule(store, root, "applied"), rule(store, root, "contradicted")];
      reviewedPage(store, root, source);
      finalized(store, {
        projectRoot: root,
        idempotencyKey: START_KEY,
        title: "Fictional start",
        summary: "Fictional work starts.",
        workSummary: work(
          ["Water the trees", "Paint the fence", "Mend the gate"],
          [{ text: "Fictional early choice", origin: "agent_autonomous" }],
        ),
        verification: { status: "in_progress" },
        handoffContent: "# Fictional start\n",
        diagrams: [diagram("Fictional plan")],
      });
      buildProjections(store);
      this.requests = requests(root, { source, other, items: items.items.map((item) => item.id), rules });
    } finally {
      store.close();
    }
  }

  /** The path of a fresh copy. */
  public copy(): string {
    this.copies += 1;
    const path = join(this.directory, `copy-${this.copies}.sqlite`);
    copyFileSync(this.template, path);
    return path;
  }

  public remove(): void {
    rmSync(this.directory, { recursive: true, force: true });
  }
}
