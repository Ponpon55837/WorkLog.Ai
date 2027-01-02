/*
 * Two tabs and an Agent writing in turn, judged by `model.ts`. A longer run, or one segment again:
 *
 *   RT_SEGMENTS=6000 RT_SEED=1 npx vitest run --config packages/storage/vitest.config.ts tests/storage/rt-stale-write/interleave.test.ts
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../../packages/storage/src/index.js";
import { interleave, type Tally } from "./model.js";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.js";

const SEGMENTS = Number(process.env.RT_SEGMENTS ?? 200);
const FIRST_SEED = Number(process.env.RT_SEED ?? 1);
const STEPS = 16;
/** Segments on one database, whose reads grow with what the earlier ones left. */
const PER_DATABASE = 40;

it(
  "stores a write exactly when what it rests on is as the screen showed it, and never twice",
  { timeout: 600_000 },
  () => {
    const directory = makeTemporaryDirectory("rt-stale-write-");
    const tally: Tally = {};
    try {
      for (let done = 0; done < SEGMENTS; done += PER_DATABASE) {
        const store = new WorkIntelligenceStore(":memory:");
        try {
          for (let segment = done; segment < Math.min(done + PER_DATABASE, SEGMENTS); segment += 1) {
            const root = join(directory, `orchard-${segment}`);
            mkdirSync(root);
            const { id: projectId } = store.addProject(`Fictional orchard ${segment}`, root);
            store.updateProject(projectId, { status: "tracked" });
            interleave({ store, root, projectId, directory }, FIRST_SEED + segment, STEPS, tally);
          }
        } finally {
          store.close();
        }
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
    if (process.env.RT_SEGMENTS)
      process.stdout.write(`${SEGMENTS} segments from seed ${FIRST_SEED}: ${JSON.stringify(tally)}\n`);
    // Each of the four cases came up, so agreeing says something.
    for (const kind of ["first: stored", "first: nothing", "sent again: nothing", "refused, sent again: nothing"])
      expect(tally[kind], kind).toBeGreaterThan(0);
  },
);
