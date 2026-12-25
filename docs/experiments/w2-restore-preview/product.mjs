// The built product (`pnpm build` first), with four named points added to the restore in memory, so that a check can be
// put at each of them and another writer can be let in at each of them. No product file is written.
import { registerHooks } from "node:module";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { join, resolve } from "node:path";
import process from "node:process";

export const PRODUCT_ROOT = resolve(
  process.env.WI_PRODUCT_ROOT ?? join(fileURLToPath(new URL(".", import.meta.url)), "../../.."),
);
const url = (path) => pathToFileURL(join(PRODUCT_ROOT, path)).href;
const BACKUP = url("packages/storage/dist/backup.js");

/** [the product's text, what stands there instead]; each must occur once, or the experiment no longer fits the product. */
const POINTS = [
  [
    "const remapped = buildCopy(source, staging, options.remap ?? [], options.initializeStaging);",
    (text) => `options.at?.("before-copy"); ${text} options.at?.("after-copy");`,
  ],
  [
    "const kept = options.targetMustBeNew ? undefined : takeAside(name);",
    (text) => `options.at?.("under-lock", name); ${text} options.at?.("moved-aside", name, kept);`,
  ],
];

registerHooks({
  load(target, context, next) {
    const loaded = next(target, context);
    if (target !== BACKUP) return loaded;
    let source = String(loaded.source);
    for (const [text, replace] of POINTS) {
      if (source.split(text).length !== 2) throw new Error(`the restore no longer holds: ${text}`);
      source = source.replace(text, () => replace(text));
    }
    return { ...loaded, source };
  },
});

export const storage = await import(url("packages/storage/dist/index.js"));
export const { readChangeRevisions, restoreDatabase, backupDatabase, inspectDatabaseBackup } = await import(BACKUP);
export const { PROJECT_DATA_TABLES } = await import(url("packages/core/dist/index.js"));
export const { stagingDirectoryOwner } = await import(url("packages/shared/dist/database-path.js"));
