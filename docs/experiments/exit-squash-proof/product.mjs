// Loads the built product (packages/storage/dist) as named variants, in memory only: "stepwise" is the product as it is,
// "squash" is the product with its migrations 47..75 replaced by the one in squash.mjs, and a mutant is either of them
// with one text replaced. A replaced text must be there exactly once, so a patch that no longer fits stops the process.
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { MUTANTS } from "./mutants.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
export const ROOT = resolve(here, "..", "..", "..");
export const DIST = process.env.SQUASH_PROOF_DIST ?? join(ROOT, "packages", "storage", "dist");
const DIST_URL = pathToFileURL(join(DIST, "/")).href;
const SQUASH_URL = pathToFileURL(join(here, "squash.mjs")).href;
/** The number the squash takes unless a variant names another; see README, question D. */
export const SQUASH_VERSION = 75;
/** The released schema: rows up to it are the ledger the squash must not touch. */
export const RELEASED = 46;

function once(source, text, replacement, where) {
  const count = source.split(text).length - 1;
  if (count !== 1) throw new Error(`${where}: expected the text once, found it ${count} times: ${text.slice(0, 90)}`);
  return source.replace(text, () => replacement);
}

/** What squash.mjs is given: functions of schema-migrations.js that the real squash would keep and call. */
const KEPT = [
  "stampedTableSql",
  "voidAuditStampTriggersSql",
  "projectDataRevisionTriggersSql",
  "beforeStoredTimes",
  "afterStoredTimes",
  "instantTriggersSql",
  "LIST_MEMBERSHIP_SQL",
  "addMissingListRows",
  "archiveBehindSuperseding",
  "citesForeignSessionSql",
  "FOREIGN_SESSION_CITATIONS_SQL",
  "legacyReportRequest",
  "legacyReportReplacements",
  "reportGroupParameters",
  "REPORT_GROUP_COLUMNS",
];

/** schema-migrations with the squash in place of 47..75: the built file, or (typed) the source itself. */
export function squashed(source, version, { from = SQUASH_URL, typed = false } = {}) {
  let text = `import { squashMigration as squashMigrationOf } from ${JSON.stringify(from)};\n${source}`;
  const type = typed ? ": SchemaMigration[]" : "";
  text = once(text, `const MIGRATIONS${type} = [`, `const STEPWISE_MIGRATIONS${type} = [`, "schema-migrations.js");
  text = once(
    text,
    "export const LATEST_SCHEMA_VERSION =",
    `const MIGRATIONS${type} = [...STEPWISE_MIGRATIONS.filter((migration) => migration.version <= ${RELEASED}),
      squashMigrationOf(${version}, { ${KEPT.join(", ")} })];\nexport const LATEST_SCHEMA_VERSION =`,
    "schema-migrations.js",
  );
  return once(
    text,
    "const STORED_TIMES_MIGRATION_VERSION = 57;",
    `const STORED_TIMES_MIGRATION_VERSION = ${version};`,
    "schema-migrations.js",
  );
}

const RESTORES = "for (const name of namedReadIndexesToRestore(schemaObjects(db))) {";

registerHooks({
  resolve(specifier, context, next) {
    const found = next(specifier, context);
    const variant = context.parentURL && new URL(context.parentURL).searchParams.get("variant");
    const bare = found.url.split("?")[0];
    if (!variant || !(bare.startsWith(DIST_URL) || bare === SQUASH_URL)) return found;
    return { ...found, url: `${bare}?variant=${encodeURIComponent(variant)}` };
  },
  load(url, context, next) {
    const loaded = next(url, context);
    const variant = url.startsWith("file:") && new URL(url).searchParams.get("variant");
    if (!variant) return loaded;
    const [kind, version, mutant] = variant.split(":");
    const file = url.split("?")[0].split("/").at(-1);
    let source = String(loaded.source);
    if (kind === "upto" && file === "schema-migrations.js")
      source = once(
        once(source, "const MIGRATIONS = [", "const EVERY_MIGRATION = [", file),
        "export const LATEST_SCHEMA_VERSION =",
        `const MIGRATIONS = EVERY_MIGRATION.filter((migration) => migration.version <= ${Number(version)});\nexport const LATEST_SCHEMA_VERSION =`,
        file,
      );
    if (kind === "squash" && file === "schema-migrations.js") source = squashed(source, Number(version));
    // The product puts a missing index that a read names back after the migrations, so a file alone cannot show that a
    // migration forgot one. This only writes down which ones it put back.
    if (file === "database-initialization.js")
      // An early development build asked for the indexes of its own time only.
      source = once(
        source,
        RESTORES,
        kind === "upto" ? "for (const name of []) {" : `${RESTORES} globalThis.squashProofRestored.push(name);`,
        file,
      );
    for (const [where, text, replacement] of mutant ? MUTANTS[mutant].patches : [])
      if (where === file) source = once(source, text, replacement, `${mutant} in ${file}`);
    return { ...loaded, source };
  },
});

export const STEPWISE = "stepwise";
/** The indexes the last upgrade's final step put back (see `load` above); a right squash leaves it none. */
export const restoredIndexes = (globalThis.squashProofRestored = []);
export const squashOf = (version = SQUASH_VERSION, mutant = "") => `squash:${version}:${mutant}`;

/** The product as a development build whose last migration was `version`. */
export const upTo = (version) => `upto:${version}:`;

export function load(variant, file = "database-initialization.js") {
  return import(`${DIST_URL}${file}?variant=${encodeURIComponent(variant)}`);
}
