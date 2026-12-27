// The real MCP server with a real backlog: just before the first verdict submission, another connection finalizes work
// with large changed-file lists, more than the one bounded catch-up of that submission covers. After the refusal the same
// connection catches the index up, so the same submission sent again is applied: `behind-proxy.mjs <tree> <projectRoot>`.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const [tree, root] = process.argv.slice(2);
const SUBMIT = "work_submit_agent_review_verdicts";
const SESSIONS = 30;
const FILES_EACH = 200;
const { WorkIntelligenceStore } = await import(pathToFileURL(join(tree, "packages/storage/dist/index.js")));

function withStore(action) {
  const store = new WorkIntelligenceStore(process.env.WORK_INTELLIGENCE_DB);
  try {
    action(store);
  } finally {
    store.close();
  }
}

/** The files are apart from those of the Knowledge judged, so no verdict is about something that changed. */
function fallBehind(store) {
  for (let session = 1; session <= SESSIONS; session += 1) {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `meanwhile-${session}`,
      title: `商品圖片批次整理 ${session}`,
      summary: "商品圖片批次整理",
      changedFiles: Array.from({ length: FILES_EACH }, (_, file) => `web/assets/${session}/image-${file}.svg`),
      verification: { status: "passed", summary: "ok" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
  }
}

/** Each history read tries one bounded catch-up and says whether anything is still left. */
function catchUpAgain(store) {
  const asked = { projectRoot: root, paths: ["web/assets/1/image-0.svg"] };
  for (let tries = 0; store.getFileHistory(asked).completeness.state === "pending"; tries += 1)
    if (tries > 10_000) throw new Error("the index did not catch up");
}

const child = spawn(process.execPath, [join(tree, "apps/mcp/dist/index.js")], { stdio: ["pipe", "pipe", "inherit"] });
let behind = false;
let refused = false;

createInterface({ input: process.stdin })
  .on("line", (line) => {
    const call = JSON.parse(line).params?.arguments;
    // A call without verdicts is refused before the store, so it is not the submission to fall behind for.
    if (!behind && call?.operation === SUBMIT && call.arguments?.verdicts) {
      behind = true;
      withStore(fallBehind);
    }
    child.stdin.write(`${line}\n`);
  })
  .on("close", () => child.stdin.end());
createInterface({ input: child.stdout }).on("line", (line) => {
  if (!refused && line.includes("index_behind") && JSON.parse(line).result?.content) {
    refused = true;
    withStore(catchUpAgain);
  }
  process.stdout.write(`${line}\n`);
});
child.on("exit", (code) => process.exit(code ?? 1));
