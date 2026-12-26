// An overturn before 1.8 emptied the verdict time: migration 75 and an import give it back the overturn's own.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataImportInput } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { overturnAsListed } from "../helpers/agent-review-overturn.js";
import { asRead } from "../helpers/submit-as-read.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

interface Machine {
  path: string;
  root: string;
  store: WorkIntelligenceStore;
}

let minutes = 0;
function later(): void {
  minutes += 1;
  vi.setSystemTime(new Date(Date.UTC(2026, 9, 1, 0, minutes)));
}

const database = (machine: Machine) => (machine.store as unknown as { db: DatabaseSync }).db;

function open(path: string, root: string): Machine {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return { path, root, store };
}

function fileOf(from: Machine, to: Machine, projectId: string): ProjectDataImportInput {
  return {
    bundle: from.store.exportProjectData({ type: "project", projectId }),
    strategy: "newer-wins",
    remap: [{ from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) }],
  };
}

const TIMES = `SELECT (SELECT review_status || ' ' || coalesce(reviewed_at, 'never') FROM session_decisions) AS decision,
  (SELECT status || ' ' || coalesce(decided_at, 'never') FROM knowledge_candidates) AS candidate`;
const times = (machine: Machine) => database(machine).prepare(TIMES).get() as { decision: string; candidate: string };
const statuses = (machine: Machine) => {
  const read = times(machine);
  return [read.decision.split(" ")[0], read.candidate.split(" ")[0]];
};

/** Two machines holding an Agent's rejections; `a` then overturns both and keeps what 1.7.36 stored. */
function world() {
  vi.useFakeTimers({ toFake: ["Date"] });
  minutes = 0;
  later();
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-overturned-")));
  tempDirs.push(parent);
  const [a, b] = ["a", "b"].map((name) => {
    const root = join(parent, name);
    mkdirSync(root);
    return open(join(parent, `${name}.sqlite`), root);
  }) as [Machine, Machine];
  const projectId = a.store.addProject("Overturns", a.root).id;
  a.store.updateProject(projectId, { status: "tracked" });
  const finalized = a.store.finalizeSession({
    projectRoot: a.root,
    idempotencyKey: "overturns",
    title: "Overturns",
    summary: "Synthetic.",
    workSummary: {
      outcomes: ["o"],
      scope: [],
      decisions: [{ text: "Keep the old pump", origin: "agent_autonomous" }],
      verification: [],
      nextSteps: [],
    },
  });
  if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
  a.store.requestKnowledgeCandidates(a.root);
  const context = a.store.getKnowledgeCandidateContext({ projectRoot: a.root });
  if (context.outcome !== "knowledge_candidate_context") throw new Error(context.outcome);
  a.store.submitKnowledgeCandidates({
    requestId: context.request?.id as string,
    candidates: [
      {
        sourceSessionId: finalized.session.id,
        kind: "decision",
        title: "Pump",
        body: "Body",
        rationale: "Why",
      },
    ],
  });
  a.store.requestAgentReview({ projectRoot: a.root, idempotencyKey: "review" });
  const review = a.store.getAgentReviewContext({ projectRoot: a.root });
  if (review.outcome !== "agent_review_context") throw new Error(review.outcome);
  later();
  a.store.submitAgentReviewVerdicts(
    asRead(a.store, {
      requestId: review.request.id,
      idempotencyKey: "verdicts",
      complete: true,
      verdicts: review.items.map((item) => ({
        itemKind: item.itemKind as "decision",
        itemId: item.id,
        verdict: "reject" as const,
        reason: "No.",
      })),
    }),
  );
  later();
  b.store.importProjectData(fileOf(a, b, projectId));
  b.store.updateProject(projectId, { status: "tracked" });
  later();
  for (const item of review.items) {
    const answer = overturnAsListed(a.store, database(a), {
      projectRoot: a.root,
      itemKind: item.itemKind,
      itemId: item.id,
    });
    expect(answer.outcome).toBe("agent_review_overturned");
  }
  database(a).exec(
    `UPDATE session_decisions SET reviewed_at = NULL; UPDATE knowledge_candidates SET decided_at = NULL`,
  );
  return { a, b, projectId };
}

/** Closes a machine with migration 75 not yet applied, and opens it again. */
function upgrade(machine: Machine): Machine {
  database(machine).exec("DELETE FROM schema_migrations WHERE version = 75");
  machine.store.close();
  stores.splice(stores.indexOf(machine.store), 1);
  return open(machine.path, machine.root);
}

const OVERTURNED = ["pending", "proposed"];

describe("an overturn whose time 1.7.36 emptied", () => {
  it("survives the upgrade of both machines and imports both ways", () => {
    const made = world();
    const a = upgrade(made.a);
    const b = upgrade(made.b);
    for (let round = 0; round < 2; round += 1) {
      later();
      b.store.importProjectData(fileOf(a, b, made.projectId));
      later();
      a.store.importProjectData(fileOf(b, a, made.projectId));
    }
    expect(statuses(a)).toEqual(OVERTURNED);
    expect(statuses(b)).toEqual(OVERTURNED);
    expect(times(b)).toEqual(times(a));
  });

  it("is given its time when a file from before the upgrade is imported", () => {
    const { a, b, projectId } = world();
    const old = fileOf(a, b, projectId);
    expect(old.bundle.tables.session_decisions[0]?.reviewed_at).toBeNull();
    const upgraded = upgrade(b);
    later();
    upgraded.store.importProjectData(old);
    expect(statuses(upgraded)).toEqual(OVERTURNED);
    expect(times(upgraded).decision).not.toContain("never");
    expect(times(upgraded).candidate).not.toContain("never");
  });

  it("gets the same time when the migration runs again", () => {
    const once = upgrade(world().a);
    const first = times(once);
    expect(first.decision).not.toContain("never");
    expect(first.candidate).not.toContain("never");
    expect(times(upgrade(once))).toEqual(first);
  });
});
