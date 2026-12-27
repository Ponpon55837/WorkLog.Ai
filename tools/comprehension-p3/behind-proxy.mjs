// The real MCP server whose path index falls behind between the reads and the first verdict submission, as when another
// Session finalizes work meanwhile: `behind-proxy.mjs <stay|recover> <tree> <projectRoot>`. With `recover` the index
// catches up again once that submission is answered.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [mode, tree, root] = process.argv.slice(2);
const SUBMIT = "work_submit_agent_review_verdicts";
const HOLDS = {
  checkpoint: "BEFORE UPDATE ON projection_state WHEN NEW.name = 'session_paths'",
  paths: "BEFORE INSERT ON session_paths",
};
const { WorkIntelligenceStore } = await import(pathToFileURL(join(tree, "packages/storage/dist/index.js")));

function withStore(action) {
  const store = new WorkIntelligenceStore(process.env.WORK_INTELLIGENCE_DB);
  try {
    action(store);
  } finally {
    store.close();
  }
}

function fallBehind(store) {
  for (const [name, when] of Object.entries(HOLDS))
    store.databaseHandle.exec(`CREATE TRIGGER comprehension_hold_${name} ${when} BEGIN SELECT RAISE(IGNORE); END`);
  const result = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "meanwhile",
    title: "商品頁文案調整",
    summary: "商品頁文案調整",
    changedFiles: ["web/product/Copy.vue"],
    verification: { status: "passed", summary: "ok" },
  });
  if (result.outcome !== "finalized") throw new Error(result.outcome);
}

function catchUpAgain(store) {
  for (const name of Object.keys(HOLDS)) store.databaseHandle.exec(`DROP TRIGGER comprehension_hold_${name}`);
  // A read catches the index up here, so the server's next write finds it complete.
  store.getFileHistory({ projectRoot: root, paths: ["web/product/Copy.vue"] });
}

const child = spawn(process.execPath, [join(tree, "apps/mcp/dist/index.js")], { stdio: ["pipe", "pipe", "inherit"] });
/** A call of the submission that the server has not yet answered as refused may still be the first it really gets. */
let behind = false;
let refused = false;

createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (!behind && JSON.parse(line).params?.arguments?.operation === SUBMIT) {
      behind = true;
      withStore(fallBehind);
    }
    child.stdin.write(`${line}\n`);
  })
  .on("close", () => child.stdin.end());
createInterface({ input: child.stdout }).on("line", (line) => {
  if (!refused && line.includes("index_behind") && JSON.parse(line).result?.content) {
    refused = true;
    if (mode === "recover") withStore(catchUpAgain);
  }
  process.stdout.write(`${line}\n`);
});
child.on("exit", (code) => process.exit(code ?? 1));
