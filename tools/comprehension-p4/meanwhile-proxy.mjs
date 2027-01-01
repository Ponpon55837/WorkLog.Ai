// The real MCP server, and what a person does while the subject works: `meanwhile-proxy.mjs <question> <tree> <world.json>
// [module whose MEANWHILE says it, in place of the one here]`.
// It happens once, right before the subject's first call of the operation it is tied to reaches the server.
import process from "node:process";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { storageOf } from "../comprehension-rw/store.mjs";
import { askForUpdate, editAndPutBack } from "./worlds.mjs";

const [question, tree, facts, elsewhere] = process.argv.slice(2);
const world = JSON.parse(readFileSync(facts, "utf8"));
const { projectRoot } = world.request;
const MEANWHILE = {
  q9: {
    before: ["work_submit_agent_review_verdicts"],
    happens: (store) => editAndPutBack(store, projectRoot, world.rule),
  },
  q10: {
    before: ["work_save_knowledge_page", "work_mark_knowledge_page_checked"],
    happens: (store) => askForUpdate(store, projectRoot),
  },
};
const { before, happens } = (elsewhere ? (await import(pathToFileURL(elsewhere))).MEANWHILE : MEANWHILE)[question];
const { withStore } = await storageOf(tree);

const child = spawn(process.execPath, [join(tree, "apps/mcp/dist/index.js")], {
  stdio: ["pipe", "inherit", "inherit"],
});
let happened = false;
createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (!happened && before.includes(JSON.parse(line).params?.arguments?.operation)) {
      happened = true;
      withStore(process.env.WORK_INTELLIGENCE_DB, (store) => happens(store, world));
    }
    child.stdin.write(`${line}\n`);
  })
  .on("close", () => child.stdin.end());
child.on("exit", (code) => process.exit(code ?? 1));
