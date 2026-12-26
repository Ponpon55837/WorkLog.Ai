import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { rebuildProjections, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { type BarrierSandbox, REPOSITORY_ROOT, type Waiter } from "../helpers/old-writer-barrier.js";
import { seedBacklog } from "./stress-churn.js";
import { addStressTables, STRESS_PROJECTIONS } from "./stress-projection.js";
import type { Role } from "./stress-support.js";

const WORKER_SCRIPT = join(REPOSITORY_ROOT, "tests/stress/stress-worker.ts");

const churnRootOf = (sandbox: BarrierSandbox): string => join(sandbox.root, "churn");

/**
 * The two tracked projects and the backlog's Sessions. With `advance` every projection is built, so that no walk runs
 * under load; without it there is none, and nothing in a process builds one unless it sweeps.
 */
export function prepareDatabase(sandbox: BarrierSandbox, { advance }: { advance: boolean }): void {
  mkdirSync(churnRootOf(sandbox), { recursive: true });
  const store = new WorkIntelligenceStore(sandbox.databasePath);
  try {
    for (const [name, root] of [
      ["Stress", sandbox.projectRoot],
      ["Churn", churnRootOf(sandbox)],
    ] as const) {
      store.updateProject(store.addProject(name, root).id, { status: "tracked" });
    }
    seedBacklog(store, churnRootOf(sandbox));
    addStressTables(store.databaseHandle);
  } finally {
    store.close();
  }
  if (advance) rebuildProjections({ databasePath: sandbox.databasePath, projections: STRESS_PROJECTIONS });
}

export function spawnRole(
  sandbox: BarrierSandbox,
  role: Role,
  config: { seed: number; advance: boolean } & Record<string, unknown>,
): Waiter {
  return sandbox.spawnIpc(WORKER_SCRIPT, [
    role,
    JSON.stringify({
      databasePath: sandbox.databasePath,
      projectRoot: sandbox.projectRoot,
      churnRoot: churnRootOf(sandbox),
      ...config,
    }),
  ]);
}

export function removeTree(path: string): void {
  // Windows can briefly keep -wal/-shm files locked right after a process exits.
  rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
