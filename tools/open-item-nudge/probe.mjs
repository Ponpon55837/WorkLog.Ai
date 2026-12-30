// What a subject meets, without a subject: `node probe.mjs <tree> <worlds>`. Per wording and question: the open items a
// context lists, its hint, and the pointers of a finalize receipt.
import console from "node:console";
import process from "node:process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { QUESTIONS } from "./questions.mjs";
import { VARIANTS } from "./trials.mjs";
import { PRESENT, REWORDED } from "./wordings.mjs";

const [tree, worlds] = process.argv.slice(2, 4).map((path) => resolve(path));
const sdk = (path) =>
  import(pathToFileURL(join(tree, "apps/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm", path)));
const { Client } = await sdk("client/index.js");
const { StdioClientTransport } = await sdk("client/stdio.js");
const SKILL = "work-intelligence://agent/work-intelligence/SKILL.md";
const wordingOf = (text, key) =>
  text.includes(PRESENT[key]) ? "present" : text.includes(REWORDED[key]) ? "reworded" : "none";

for (const variant of VARIANTS)
  for (const [question, { prompt, files }] of Object.entries(QUESTIONS)) {
    const scenario = join(worlds, scenarioFolder(`${variant}-${question}-haiku-1`));
    const scratch = mkdtempSync(join(tmpdir(), "nudge-"));
    cpSync(join(scenario, "seed.sqlite"), join(scratch, "db.sqlite"));
    const { request } = JSON.parse(readFileSync(join(scenario, "world.json"), "utf8"));
    const client = new Client({ name: "claude-code", version: "1" });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [join(import.meta.dirname, "nudge-proxy.mjs"), variant, join(tree, "apps/mcp/dist/index.js")],
        env: {
          ...process.env,
          WORK_INTELLIGENCE_DB: join(scratch, "db.sqlite"),
          WORK_INTELLIGENCE_CONFIG_DIR: scratch,
        },
      }),
    );
    const call = async (name, operation, args) =>
      (await client.callTool({ name, arguments: { operation, arguments: args } })).content[0].text;
    const projectRoot = request.projectRoot;
    const context = await call("work_read", "work_get_context", { projectRoot, task: prompt, paths: files });
    const receipt = await call("work_write_idempotent", "work_finalize_session", {
      projectRoot,
      idempotencyKey: "probe",
      title: "probe",
      summary: prompt,
      workSummary: { outcomes: [prompt], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: files,
      verification: { status: "passed", summary: "ok" },
    });
    const skill = (await client.readResource({ uri: SKILL })).contents[0].text;
    await client.close();
    rmSync(scratch, { recursive: true });
    const listed = JSON.parse(context).relevant?.outstandingItems;
    console.log(
      variant,
      question,
      JSON.stringify({
        listed: listed?.items.length,
        openDays: listed?.items.map(({ openDays }) => openDays),
        hint: wordingOf(context, "hint"),
        skill: wordingOf(skill, "skill"),
        receipt: { length: receipt.length, hint: wordingOf(receipt, "hint"), related: JSON.parse(receipt).related },
      }),
    );
  }
