import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";

/** More Sessions than a page of the timeline, more threads than a page of their list, and one long thread. */
export interface LongHistory {
  /** Sessions in the long thread's chain, the voided ones included. */
  chain?: number;
  threads?: number;
  alone?: number;
}

const MINUTE = 60_000;

/**
 * A made-up history in the database file of a server of its own: a tracked project, a paused one whose records no
 * screen counts, voided Sessions in both the long thread and the rest, and all three kinds of waiting Knowledge.
 */
export function seedLongHistory(
  database: string,
  { chain = 205, threads = 24, alone = 420 }: LongHistory = {},
): { projectId: string; root: string } {
  const store = new WorkIntelligenceStore(database, { backup: { directory: `${database}-backups` } });
  const newest = Date.now() - MINUTE;
  const addProject = (name: string) => {
    const root = join(dirname(database), name.replaceAll(" ", "-"));
    mkdirSync(root, { recursive: true });
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root };
  };
  const shown = addProject("Fictional harbour");
  const hidden = addProject("Fictional cove");
  let serial = 0;
  const record = (
    title: string,
    minutesAgo: number,
    { root = shown.root, after, failed = false, files = [] as string[], decisions = 0, voided = false } = {} as {
      root?: string;
      after?: string;
      failed?: boolean;
      files?: string[];
      decisions?: number;
      voided?: boolean;
    },
  ): string => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `long-history-${serial++}`,
      title,
      summary: `Fictional summary of ${title}.`,
      changedFiles: files,
      verification: { status: failed ? "failed" : "passed" },
      completedAt: new Date(newest - minutesAgo * MINUTE).toISOString(),
      ...(after ? { parentSessionId: after } : {}),
      ...(decisions > 0
        ? {
            workSummary: {
              outcomes: [],
              scope: [],
              decisions: Array.from({ length: decisions }, (_, at) => ({
                text: `Fictional choice ${at + 1}`,
                origin: "agent_autonomous" as const,
              })),
              verification: [],
              nextSteps: [],
            },
          }
        : {}),
    });
    if (saved.outcome !== "finalized") throw new Error(`Could not save ${title}: ${saved.outcome}.`);
    if (voided) store.setSessionVoid({ sessionId: saved.session.id, voided: true, reason: "Fictional." });
    return saved.session.id;
  };
  try {
    let last: string | undefined;
    for (let step = 1; step <= chain; step += 1)
      last = record(`Pier step ${step}`, 20_000 + (chain - step) * 2, {
        after: last,
        failed: step % 40 === 2,
        voided: step % 50 === 7,
      });
    for (let at = 0; at < threads; at += 1) {
      const first = record(`Lantern ${at} sketch`, 15_000 + at * 7);
      record(`Lantern ${at} wiring`, 10_000 + at * 7, { after: first });
    }
    for (let at = 0; at < alone; at += 1) record(`Buoy check ${at}`, 5 + at * 11, { voided: at % 30 === 9 });
    for (let at = 0; at < 9; at += 1) record(`Cove check ${at}`, 3 + at * 11, { root: hidden.root });
    store.updateProject(hidden.id, { status: "paused" });

    for (let at = 0; at < 3; at += 1)
      store.recordKnowledge(
        {
          projectRoot: shown.root,
          idempotencyKey: `long-history-stale-${at}`,
          kind: "pattern",
          title: `Fictional habit ${at}`,
          body: "A made-up habit about the pier.",
          appliesTo: [`docks/habit-${at}.md`],
        },
        "agent",
      );
    const source = record("Pier rules", 4, { decisions: 5 });
    const asked = store.requestKnowledgeCandidates(shown.root);
    if (asked.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
    store.submitKnowledgeCandidates({
      requestId: asked.request.id,
      candidates: [1, 2].map((at) => ({
        sourceSessionId: asked.request.sourceSessionIds[0] ?? source,
        kind: "gotcha" as const,
        title: `Fictional candidate ${at}`,
        body: `Made-up candidate body ${at}.`,
        rationale: "Fixture.",
      })),
    });
    // Later than the Knowledge, so what it says about these files may no longer hold.
    record("Pier repainted", -2, { files: [0, 1, 2].map((at) => `docks/habit-${at}.md`) });
    return { projectId: shown.id, root: shown.root };
  } finally {
    store.close();
  }
}
