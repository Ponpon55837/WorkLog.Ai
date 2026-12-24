// The product's synthetic database, with only the Sessions at full size. The generator is used as it is: the tier is
// a copy in memory whose other tables are small, and the store it closes with leaves the search index alone. What a
// Session row holds stays the generator's (`--verify-fixture` in measure.mjs compares the columns this experiment reads).
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { TIERS, generateScaleDatabase, mulberry32 } from "../../../packages/storage/bench/lib/synthetic-scale.mjs";
import { repositoryRoot } from "./product.mjs";

/** `sessions` draws from the shared generator before every table made small here, so its rows do not change. */
function sessionsOnly(spec) {
  const few = { knowledge: spec.projects, largestKnowledge: 1, pages: spec.projects, versions: 1 };
  const none = { cleanupRequests: 1, agentRequests: 1, agentReads: 1, events: 1, wideEvents: 1 };
  return { ...spec, ...few, ...none, outstanding: spec.projects, links: spec.projects };
}

/** A stand-in for the built storage package whose store does not index for search: 38 s of 52 s at L. */
function storageWithoutIndexing(directory) {
  const dist = join(directory, "packages", "storage", "dist");
  mkdirSync(dist, { recursive: true });
  const real = pathToFileURL(join(repositoryRoot, "packages", "storage", "dist", "index.js")).href;
  writeFileSync(
    join(dist, "index.js"),
    `import { WorkIntelligenceStore as Store } from ${JSON.stringify(real)};
export class WorkIntelligenceStore extends Store { syncSearchIndex() {} getRelatedWork() {} }\n`,
  );
  return directory;
}

export async function generate(tier, directory, { full = false } = {}) {
  const spec = TIERS[tier];
  const root = full ? repositoryRoot : storageWithoutIndexing(join(directory, "shim"));
  if (!full) TIERS[tier] = sessionsOnly(spec);
  try {
    const made = await generateScaleDatabase({ tier, directory: join(directory, tier), repositoryRoot: root });
    made.store.close();
    return { file: made.databasePath, projects: made.refs.projects.map(({ id }) => id) };
  } finally {
    TIERS[tier] = spec;
  }
}

/** A hash of what the experiment reads of every copied Session, in completion order; ids name the project by number. */
export function sessionsHash({ file, projects }) {
  const database = new DatabaseSync(file);
  const hash = createHash("sha256");
  const rows = database.prepare(`SELECT id, project_id, completed_at, started_at, voided_at, verification_json,
    length(changed_files_json) AS size FROM sessions WHERE id LIKE 's-%' ORDER BY completed_at, id`);
  for (const row of rows.iterate())
    hash.update(JSON.stringify([...Object.values(row), projects.indexOf(row.project_id)].toSpliced(1, 1)));
  database.close();
  return hash.digest("hex");
}

const MINUTE = 60_000;

/**
 * The generator gives no Session a start and every one the same passed verification, so nothing would ever be in
 * progress and no status would differ. Fixed-seed starts (5 minutes to 8 hours, evenly on a log scale; 2% none, 1%
 * after the completion) and statuses (10% failed, 10% passed with a gap, 10% none) are laid over the copies.
 */
export function addStartsAndStatuses(database) {
  const random = mulberry32(20_261_224);
  const rows = database.prepare("SELECT rowid, completed_at, verification_json FROM sessions ORDER BY rowid").all();
  const update = database.prepare("UPDATE sessions SET started_at = ?, verification_json = ? WHERE rowid = ?");
  database.exec("BEGIN IMMEDIATE");
  for (const { rowid, completed_at, verification_json } of rows) {
    const kind = random();
    const lasted = Math.round(5 * MINUTE * 96 ** random());
    const offset = kind < 0.02 ? undefined : kind < 0.03 ? -lasted : lasted;
    const started = offset === undefined ? null : new Date(Date.parse(completed_at) - offset).toISOString();
    const status = random();
    const given = JSON.parse(verification_json);
    const verification =
      status < 0.1
        ? { ...given, status: "failed" }
        : status < 0.2
          ? { ...given, status: "passed", gaps: ["one"] }
          : given;
    update.run(started, status < 0.3 && status >= 0.2 ? null : JSON.stringify(verification), rowid);
  }
  database.exec("COMMIT");
}
