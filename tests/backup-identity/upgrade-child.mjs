// One upgrade in a process of its own, killed at the n-th step (0: not killed). Prints the number of steps.
import console from "node:console";
import process from "node:process";
import { pathToFileURL } from "node:url";
import { arm, fault } from "./faults.mjs";
const [dist, databasePath, directory, at] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(`${dist}/${file}`).href);
const { openDatabaseConnection } = await load("database-connection.js");
const { initializeWorkIntelligenceDatabase } = await load("database-initialization.js");
const db = openDatabaseConnection(databasePath);
arm({ at: Number(at), fire: Number(at) > 0 ? () => process.kill(process.pid, "SIGKILL") : undefined });
let answer = "upgraded";
try {
  initializeWorkIntelligenceDatabase(db, databasePath, { directory });
} catch (error) {
  answer = `${error.code}: ${error.message}`;
}
console.log(JSON.stringify({ steps: fault.count, answer }));
db.close();
