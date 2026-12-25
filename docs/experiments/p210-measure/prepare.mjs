// Builds one synthetic database with its projections current: `node prepare.mjs <workDir> <XS|S|M|L>`.
// XS = 1,000, S = 5,000, M = 20,000 and L = 100,000 Sessions (packages/storage/bench/lib/synthetic-scale.mjs).
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { generateScaleDatabase, TIERS } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { projectionSettler } from "../../../packages/storage/bench/lib/settle-projections.mjs";

const ROOT = resolve(import.meta.dirname, "../../..");
TIERS.XS = { ...TIERS.S, sessions: 1_000, largestSessions: 200, knowledge: 200, largestKnowledge: 50, pages: 20 };
Object.assign(TIERS.XS, { outstanding: 500, cleanupRequests: 20, agentRequests: 20, links: 100, agentReads: 100 });

const [work, tier] = process.argv.slice(2);
mkdirSync(join(work, tier), { recursive: true });
const started = performance.now();
const { store } = await generateScaleDatabase({ tier, directory: join(work, tier), repositoryRoot: ROOT });
const settle = await projectionSettler(ROOT);
settle(store);
store.databaseHandle.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
store.close();
console.log(JSON.stringify({ tier, seconds: Math.round((performance.now() - started) / 1000) }));
