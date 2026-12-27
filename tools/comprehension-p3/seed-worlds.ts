// Seeds one synthetic database per scenario with the store of the tree this file is in.
// A scenario folder is named by a hash, so a subject reads nothing of the test in the path.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../../tests/helpers/build-projections.js";
import type { World } from "./worlds.js";

export function seedWorlds(
  scenarios: Record<string, (world: World) => void | (() => void)>,
  out: string,
  only?: string[],
): void {
  for (const [name, seed] of Object.entries(scenarios)) {
    if (only && !only.includes(name)) continue;
    const dir = join(out, createHash("sha256").update(name).digest("hex").slice(0, 6));
    rmSync(dir, { recursive: true, force: true });
    const root = join(dir, "cedar-shop");
    mkdirSync(root, { recursive: true });
    const store = new WorkIntelligenceStore(join(dir, "seed.sqlite"));
    buildProjections(store);
    const project = store.addProject("Cedar Shop", root);
    store.updateProject(project.id, { status: "tracked" });
    let count = 0;
    const world: World = {
      store,
      root,
      finalize(input) {
        count += 1;
        for (const start = Date.now(); Date.now() === start;);
        const result = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `seed-${count}`,
          summary: input.title,
          verification: { status: "passed", summary: "ok" },
          ...input,
        });
        if (result.outcome !== "finalized") throw new Error(`${name}: ${result.outcome}`);
        return result.session.id;
      },
      record(input) {
        count += 1;
        for (const start = Date.now(); Date.now() === start;);
        const result = store.recordKnowledge({
          projectRoot: root,
          idempotencyKey: `seed-${count}`,
          kind: "pattern",
          ...input,
        });
        if (result.outcome !== "knowledge_recorded") throw new Error(`${name}: ${result.outcome}`);
        return result.knowledge.id;
      },
    };
    try {
      const after = seed(world);
      buildProjections(store);
      after?.();
    } catch (error) {
      console.log(name, "not seeded:", (error as Error).message);
    }
    store.close();
  }
}
