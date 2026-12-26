// The product's synthetic database with starts and verification states: the generator gives no Session a start and every
// one the same verification, so nothing would cross a day and no state would differ. The generator itself is not
// changed. `full: false` keeps only the Sessions at full size (the other tables small, no search index).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TIERS, generateScaleDatabase, mulberry32 } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";

function sessionsOnly(spec) {
  const few = { knowledge: spec.projects, largestKnowledge: 1, pages: spec.projects, versions: 1 };
  const none = { cleanupRequests: 1, agentRequests: 1, agentReads: 1, events: 1, wideEvents: 1 };
  return { ...spec, ...few, ...none, outstanding: spec.projects, links: spec.projects };
}

/** A repository root whose storage package is the build at `dist`; without `full`, its store skips the search index. */
function rootOf(dist, directory, full) {
  const out = join(directory, "root", "packages", "storage", "dist");
  mkdirSync(join(out, "projector"), { recursive: true });
  const real = pathToFileURL(join(dist, "index.js")).href;
  writeFileSync(
    join(out, "index.js"),
    `${full ? `export * from ${JSON.stringify(real)};` : ""}
import { WorkIntelligenceStore as Store } from ${JSON.stringify(real)};
export class WorkIntelligenceStore extends Store { ${full ? "" : "syncSearchIndex() {} getRelatedWork() {}"} }\n`,
  );
  const projector = pathToFileURL(join(dist, "projector", "projector.js")).href;
  writeFileSync(join(out, "projector", "projector.js"), `export * from ${JSON.stringify(projector)};\n`);
  return join(directory, "root");
}

export async function generate(tier, directory, dist, full = false) {
  const spec = TIERS[tier];
  if (!full) TIERS[tier] = sessionsOnly(spec);
  try {
    const made = await generateScaleDatabase({
      tier,
      directory: join(directory, tier),
      repositoryRoot: rootOf(dist, directory, full),
    });
    made.store.close();
    return { file: made.databasePath, projects: made.refs.projects.map(({ id }) => id) };
  } finally {
    TIERS[tier] = spec;
  }
}

const MINUTE = 60_000;
const STATES = [
  { status: "failed" },
  { status: "passed", gaps: ["one"] },
  null,
  { status: "in_progress" },
  { status: "not_run" },
];

/** Starts: 5 minutes to 8 hours on a log scale; 2% none, 1% after the completion, 0.5% one to ten days. */
export function addStartsAndStates(database) {
  const random = mulberry32(20_261_226);
  const rows = database.prepare("SELECT rowid, completed_at, verification_json FROM sessions ORDER BY rowid").all();
  const update = database.prepare("UPDATE sessions SET started_at = ?, verification_json = ? WHERE rowid = ?");
  database.exec("BEGIN IMMEDIATE");
  for (const { rowid, completed_at, verification_json } of rows) {
    const kind = random();
    const short = Math.round(5 * MINUTE * 96 ** random());
    const lasted = kind < 0.03 ? -short : kind < 0.035 ? Math.round(1440 * MINUTE * 10 ** random()) : short;
    const started = kind < 0.02 ? null : new Date(Date.parse(completed_at) - lasted).toISOString();
    const state = Math.floor(random() * 10);
    const given = state < 5 ? STATES[state] : JSON.parse(verification_json);
    update.run(started, given === null ? null : JSON.stringify(given), rowid);
  }
  database.exec("COMMIT; PRAGMA wal_checkpoint(TRUNCATE)");
}
