/*
 * Upgrades a copy of the fixture with this checkout and settles every projection, then checkpoints it.
 * `node upgrade.mjs --work=<directory> --tier=S` reads `<work>/<tier>/fixture.json` and writes `<work>/<tier>/new.sqlite`.
 */
import console from "node:console";
import { copyFileSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL, URL } from "node:url";
import { projectionSettler } from "../../../packages/storage/bench/lib/settle-projections.mjs";

const option = (name) => process.argv.slice(2).find((argument) => argument.startsWith(`--${name}=`))?.slice(name.length + 3);
const root = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
const work = join(resolve(option("work")), option("tier"));
const fixture = JSON.parse(readFileSync(join(work, "fixture.json"), "utf8"));
const target = join(work, "new.sqlite");
copyFileSync(fixture.databasePath, target);
const { WorkIntelligenceStore } = await import(pathToFileURL(join(root, "packages/storage/dist/index.js")).href);
const begun = performance.now();
const store = new WorkIntelligenceStore(target);
store.syncSearchIndex?.();
(await projectionSettler(root))(store);
store.close();
const database = new DatabaseSync(target);
database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
database.close();
console.log(JSON.stringify({ tier: option("tier"), ms: Math.round(performance.now() - begun), bytes: statSync(target).size }));
