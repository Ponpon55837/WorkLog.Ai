/* Prints the statements an `overview.mjs --probe` run or an `agent.mjs` run recorded: `node show.mjs <json> [min ms]` */
import console from "node:console";
import { readFileSync } from "node:fs";
import process from "node:process";

const [file, least = "3"] = process.argv.slice(2);
const { statements } = JSON.parse(readFileSync(file, "utf8"));
for (const [path, entry] of Object.entries(statements)) {
  if (entry.ms < Number(least)) continue;
  console.log(`\n## ${path}: ${entry.ms} ms, SQL ${entry.sqlMs} ms`);
  for (const s of entry.statements.filter((s) => s.ms >= Number(least)).slice(0, 8)) console.log(`${s.ms} ms, ${s.calls}x, ${s.rows} rows: ${s.sql.slice(0, 420)}`);
}
