/* node run-mutants.mjs : every wrong version must turn a history red; the two named equivalent must stay green. */
import { spawn } from "node:child_process";
import { availableParallelism } from "node:os";
import { fileURLToPath, URL } from "node:url";

const RED = [
  "add-only", "no-requery", "stats-count-broad", "rename-new-name-only", "stats-count-renames", "same-key-twice",
  "ignore-text", "k-changed-only", "truncate-at-k", "count-distinct", "keep-voided", "key-one-nfc", "head-utf16",
  "confirmed-as-text", "status-in-sql",
];
const GREEN = ["added-first", "netted"];
const script = fileURLToPath(new URL("./run-history.mjs", import.meta.url));
const run = (fault) =>
  new Promise((resolve) => {
    const bits = fault === "ignore-text" ? "3" : "48";
    const histories = GREEN.includes(fault) ? "12" : "40";
    const child = spawn(process.execPath, [script, "--fault", fault, "--histories", histories, "--bits", bits]);
    let output = "";
    child.stdout.on("data", (data) => (output += data));
    child.on("close", (code) => resolve({ fault, code, output }));
  });
const waiting = [...GREEN, ...RED];
let wrong = 0;
await Promise.all(
  Array.from({ length: Math.max(1, availableParallelism() - 1) }, async () => {
    while (waiting.length > 0) {
      const { fault, code, output } = await run(waiting.shift());
      const good = GREEN.includes(fault) ? code === 0 : code === 1 && output.startsWith("seed");
      wrong += Number(!good);
      const [where, error] = output.split("\n");
      console.log(`${good ? "ok   " : "WRONG"} ${fault}: ${code === 0 ? "green" : `red, ${where} | ${error}`}`);
    }
  }),
);
process.exitCode = wrong ? 1 : 0;
