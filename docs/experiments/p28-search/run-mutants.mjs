/* node run-mutants.mjs : each wrong version of the spec's table runs in a process of its own under `timeout 120`; every one must be red. */
import { spawn } from "node:child_process";
import { fileURLToPath, URL } from "node:url";

const at = (name) => fileURLToPath(new URL(name, import.meta.url));
const NODE26 = Number(process.versions.node.split(".")[0]) >= 26;
const history = (...rest) => [at("run-history.mjs"), "--seed", "1", "--histories", "5", "--steps", "200", ...rest];
const RUNS = [
  ["control", history(), false],
  ...["miss-delete", "miss-insert", "keep-voided", "forget-events", "forget-project-inputs", "repeated-paths", "no-chunk-limit"].map((fault) => [fault, history("--fault", fault), true]),
  ["no-rowid-reset", history("--fault", "no-rowid-reset"), NODE26],
  ...["newer-as-current", "read-while-rebuilding", "catch-up-rebuilds", "behind-as-complete", "skips-of-every-project", "no-fact-check"].map((fault) => [`reader: ${fault}`, history("--reader-fault", fault), true]),
  ["reader: catch-up-in-transaction", [at("run-cases.mjs"), "behind:"], true, { READER_FAULT: "catch-up-in-transaction" }],
  ["reader: waits-for-lock", [at("run-cases.mjs"), "behind:"], true, { READER_FAULT: "waits-for-lock" }],
  ["reader: null-skip-missed", [at("run-cases.mjs"), "bad stored"], true, { READER_FAULT: "null-skip-missed" }],
  ...["table left out of DERIVED_TABLES", "fingerprint", "fields", "search_dirty kept", "full-text table kept"].map((name) => [`static: ${name}`, [at("run-static.mjs"), name], true]),
  ["static: control", [at("run-static.mjs")], false],
];
let wrong = 0;
await Promise.all([0, 1, 2, 3].map(async () => {
  while (RUNS.length > 0) {
    const [name, args, red, env] = RUNS.shift();
    let output = "";
    const code = await new Promise((resolve) => {
      const child = spawn("timeout", ["120", process.execPath, ...args], { env: { ...process.env, ...env } });
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (data) => (output += data));
      child.on("close", resolve);
    });
    const good = (code !== 0) === red && code !== 124;
    if (!good) wrong += 1;
    const why = /^\w*(?:Error|RangeError).*$/mu.exec(output)?.[0] ?? "";
    console.log(`${good ? "ok   " : "WRONG"} ${name}: ${code === 0 ? "green" : code === 124 ? "timeout" : "red"} ${why.slice(0, 160)}`);
  }
}));
process.exitCode = wrong ? 1 : 0;
