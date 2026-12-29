// The real MCP server, and what a person does while the subject works: `meanwhile-proxy.mjs <question> <tree> <root>`.
// It happens once, right before the subject's first call of the operation it is tied to reaches the server.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { join } from "node:path";
import { storageOf } from "../comprehension-rw/store.mjs";
import { askForUpdate } from "./worlds.mjs";

const [question, tree, root] = process.argv.slice(2);
const MEANWHILE = {
  q10: {
    before: ["work_save_knowledge_page", "work_mark_knowledge_page_checked"],
    happens: (store) => askForUpdate(store, root),
  },
};
const { before, happens } = MEANWHILE[question];
const { withStore } = await storageOf(tree);

const child = spawn(process.execPath, [join(tree, "apps/mcp/dist/index.js")], {
  stdio: ["pipe", "inherit", "inherit"],
});
let happened = false;
createInterface({ input: process.stdin })
  .on("line", (line) => {
    if (!happened && before.includes(JSON.parse(line).params?.arguments?.operation)) {
      happened = true;
      withStore(process.env.WORK_INTELLIGENCE_DB, happens);
    }
    child.stdin.write(`${line}\n`);
  })
  .on("close", () => child.stdin.end());
child.on("exit", (code) => process.exit(code ?? 1));
