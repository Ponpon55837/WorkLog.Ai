/* The rows of the write retry contract for a project and what the web keeps of it. */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { isAttentionItemGroup, type UpdateAttentionPreference } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { spawnBounded } from "./bounded-process.js";
import { expectOutcome, session, type Flow, type World } from "./write-retry-flows.js";

function initGit(folder: string): void {
  const result = spawnBounded("git", ["init", "--quiet", folder], {});
  if (result.status !== 0) throw new Error(result.stderr);
}

/** A tracked project in a folder of a checkout that is not its own. */
function shedInCheckout(world: World): { id: string; checkout: string } {
  const checkout = join(world.directory, "yard");
  const folder = join(checkout, "shed");
  mkdirSync(folder, { recursive: true });
  initGit(checkout);
  const { id } = world.store.addProject("Fictional shed", folder);
  world.store.updateProject(id, { status: "tracked" });
  return { id, checkout };
}

function reminder(world: World, action: UpdateAttentionPreference["action"]): UpdateAttentionPreference {
  const attention = expectOutcome(
    world.store.getAttention({
      projectId: world.projectId,
      kind: "decision",
      ...(action === "restore" ? { view: "suppressed" as const } : {}),
    }),
    "attention",
  );
  const item = attention.items[0]!;
  if (isAttentionItemGroup(item)) throw new Error("Expected one decision, got a group.");
  return {
    projectId: world.projectId,
    kind: item.kind,
    sourceId: item.sourceId,
    sourceRevision: item.sourceRevision,
    expectedRevision: item.preference?.revision ?? 0,
    action,
  };
}

const reminderFlow = (name: string, action: UpdateAttentionPreference["action"]): Flow => ({
  name,
  prepare: (world) => {
    session(world, "source");
    if (action === "restore") world.store.updateAttentionPreference(reminder(world, "hide"));
    const input = reminder(world, action);
    return {
      send: (store) => store.updateAttentionPreference(input),
      stored: { outcome: "attention_preference" },
      again: { refusedWith: "conflict" },
    };
  },
});

/** A call that answers the project (or its Git source), and the same when it is sent again. */
function onProject(
  name: string,
  prepare: (world: World) => (store: WorkIntelligenceStore) => unknown,
  stored: Record<string, unknown>,
  againWrites?: readonly string[],
): Flow {
  return { name, prepare: (world) => ({ send: prepare(world), stored, again: stored, againWrites }) };
}

export const PROJECT_FLOWS: readonly Flow[] = [
  onProject(
    "add a project",
    (world) => {
      const root = join(world.directory, "meadow");
      mkdirSync(root, { recursive: true });
      return (store) => store.addProject("Fictional meadow", root);
    },
    { name: "Fictional meadow" },
  ),
  onProject(
    "update a project",
    (world) => (store) => store.updateProject(world.projectId, { name: "Fictional grove", status: "paused" }),
    { name: "Fictional grove", status: "paused" },
    ["change_revisions", "projects", "record_changes"],
  ),
  onProject(
    "move a project",
    (world) => {
      session(world, "source");
      const root = join(world.directory, "grove");
      mkdirSync(root, { recursive: true });
      return (store) => store.updateProjectLocation(world.projectId, root, true);
    },
    { name: "Fictional orchard" },
  ),
  onProject(
    "grant a checkout to a project",
    (world) => {
      const { id, checkout } = shedInCheckout(world);
      return (store) => store.setProjectCheckoutRoot(id, checkout);
    },
    { name: "Fictional shed" },
  ),
  onProject(
    "take a checkout back from a project",
    (world) => {
      const { id, checkout } = shedInCheckout(world);
      // `prepare` cannot wait for Git, so the grant to take back is seeded as a row.
      world.store.databaseHandle.prepare("UPDATE projects SET git_checkout_root = ? WHERE id = ?").run(checkout, id);
      return (store) => store.setProjectCheckoutRoot(id, null);
    },
    { name: "Fictional shed" },
  ),
  onProject(
    "follow a project's worktrees",
    (world) => {
      initGit(world.root);
      return (store) => store.setProjectFollowWorktrees(world.projectId, true);
    },
    { name: "Fictional orchard" },
  ),
  reminderFlow("snooze a reminder", "snooze"),
  reminderFlow("hide a reminder", "hide"),
  reminderFlow("restore a reminder", "restore"),
  {
    name: "prune the history of work summary updates",
    prepare: (world) => {
      const { id } = session(world, "source");
      world.store.updateSessionWorkSummary(
        { sessionId: id, idempotencyKey: "old", mode: "patch", workSummary: { nextSteps: ["Paint"] } },
        "agent",
      );
      // Only rows an older version wrote still hold the summaries this removes.
      world.store.databaseHandle.exec(`UPDATE session_work_summary_updates SET previous_work_summary_json = '{"a":1}'`);
      const later = new Date(Date.UTC(2040, 0, 1));
      return {
        send: (store) => ({ pruned: store.pruneWorkSummaryUpdateHistory(later) }),
        stored: { pruned: 1 },
        again: { pruned: 0 },
      };
    },
  },
];
