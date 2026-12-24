// node --import mutate.mjs?patch=<name> …: loads the product with one rule changed, in memory only. Every replaced text
// must be there exactly once, so a patch that no longer fits stops the process instead of testing nothing.
import { registerHooks } from "node:module";
import process from "node:process";
import { URL } from "node:url";

const VERDICT = 'return "rewrite";\n        return "differs";';
const PRINT_COLUMN = 'db.exec("ALTER TABLE sessions ADD COLUMN request_fingerprint TEXT;");';
const RECORDED = "record.run(migration.version, migration.name, nowIso());";
const OUTER =
  'try {\n            db.exec("ROLLBACK");\n        }\n        catch {\n            // Keep the original error.\n        }\n        abandon(afterCommit);';
const NESTED = 'db.exec("ROLLBACK TO nested_write");';

/** An upgrade that archives the Knowledge `ids` selects, as a migration of the chain rule could do it. */
const archives = (ids) => [
  [
    "schema-migrations.js",
    PRINT_COLUMN,
    `${PRINT_COLUMN} db.exec("UPDATE knowledge SET status = 'archived' WHERE status = 'active' AND id IN (${ids})");`,
  ],
];
const REPLACED =
  "SELECT b.supersedes_id FROM knowledge b JOIN knowledge a ON a.id = b.supersedes_id WHERE b.status = 'active'";

/** name -> [file of packages/storage/dist, the text, what takes its place] */
const PATCHES = {
  "finished-without-print-replays": [
    [
      "store.js",
      VERDICT,
      'return "rewrite";\n        return (stored.fingerprint ?? null) === null ? "replay" : "differs";',
    ],
  ],
  "empty-print-replays": [
    [
      "store.js",
      "if (stored.fingerprint === fingerprint)",
      "if (stored.fingerprint === null || stored.fingerprint === fingerprint)",
    ],
  ],
  "upgrade-fills-print": [
    [
      "schema-migrations.js",
      PRINT_COLUMN,
      `${PRINT_COLUMN} db.exec("UPDATE sessions SET request_fingerprint = 'sha256:' || id");`,
    ],
  ],
  "failure-is-committed": [
    ["sqlite-transaction.js", OUTER, OUTER.replace("ROLLBACK", "COMMIT")],
    ["sqlite-transaction.js", NESTED, ""],
  ],
  "nested-failure-is-kept": [["sqlite-transaction.js", NESTED, ""]],
  "failure-is-remembered": [
    [
      "session-record-service.js",
      "insertVerificationUpdate(sessionId, source, previous, resulting, createdAt) {",
      `insertVerificationUpdate(sessionId, source, previous, resulting, createdAt) {
        const seen = (globalThis.seenVerifications ??= new Set());
        if (seen.has(sessionId + JSON.stringify(resulting))) return;
        seen.add(sessionId + JSON.stringify(resulting));`,
    ],
  ],
  "write-in-two-parts": [
    [
      "server-facts.js",
      "export function insertEvent(db, sessionId, event, fallbackOccurredAt) {",
      'export function insertEvent(db, sessionId, event, fallbackOccurredAt) { db.exec("COMMIT"); db.exec("BEGIN IMMEDIATE");',
    ],
  ],
  "upgrade-trusts-old-events": [
    ["schema-migrations.js", "ADD COLUMN origin TEXT DEFAULT 'unverified'", "ADD COLUMN origin TEXT DEFAULT 'server'"],
  ],
  "upgrade-confirms-old-commits": [
    [
      "schema-migrations.js",
      PRINT_COLUMN,
      `${PRINT_COLUMN} db.exec("UPDATE sessions SET checkout = 'main' WHERE commit_sha IS NOT NULL");`,
    ],
  ],
  "same-commit-confirms": [
    ["git-facts.js", "return same ? held : {", "return same ? { ...held, checkout: 'main' } : {"],
  ],
  "chain-keeps-one-branch": archives(
    "SELECT a.id FROM knowledge a JOIN knowledge b ON b.supersedes_id = a.supersedes_id AND b.id > a.id",
  ),
  "chain-ignores-cycles": archives(`${REPLACED} AND a.project_id = b.project_id`),
  "chain-ignores-projects": archives(`${REPLACED} AND a.project_id <> b.project_id`),
  // Not a wrong version: the rule an import applies, applied once to every row that is there.
  "chain-rule-at-upgrade": [
    [
      "schema-migrations.js",
      PRINT_COLUMN,
      `${PRINT_COLUMN}
      const every = db.prepare("SELECT id FROM knowledge").all().map(({ id }) => id);
      for (const id of supersededKnowledge(db, every))
        db.prepare("UPDATE knowledge SET status = 'archived' WHERE id = ?").run(id);`,
    ],
    [
      "schema-migrations.js",
      "export const SCHEMA_MIGRATION_VERSIONS",
      'import { supersededKnowledge } from "./knowledge-service.js";\nexport const SCHEMA_MIGRATION_VERSIONS',
    ],
  ],
  "migrations-commit-alone": [
    ["schema-migrations.js", RECORDED, `${RECORDED} db.exec("COMMIT"); db.exec("BEGIN IMMEDIATE");`],
  ],
  // Not a wrong version: the process ends itself after migration WI_STOP_AFTER, as if it were killed there.
  "stop-after-migration": [
    [
      "schema-migrations.js",
      RECORDED,
      `${RECORDED} if (migration.version === Number(process.env.WI_STOP_AFTER)) process.kill(process.pid, "SIGKILL");`,
    ],
  ],
};

const names = new URL(import.meta.url).searchParams.get("patch").split(",");
const patches = names.flatMap((name) => PATCHES[name] ?? []);
if (names.some((name) => !PATCHES[name])) {
  console.error(`No patch is named ${names.join(", ")}.`);
  process.exit(2);
}
registerHooks({
  load(url, context, next) {
    const loaded = next(url, context);
    const own = patches.filter(([file]) => url.endsWith(`/packages/storage/dist/${file}`));
    if (own.length === 0) return loaded;
    let source = String(loaded.source);
    for (const [file, from, to] of own) {
      if (source.split(from).length !== 2) {
        console.error(`The text a patch replaces is not in ${file} exactly once.`);
        process.exit(2);
      }
      source = source.replace(from, () => to);
    }
    return { ...loaded, source };
  },
});
