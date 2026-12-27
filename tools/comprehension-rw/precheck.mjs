// Each request read by a model that is told nothing, to find wording with two readings: `precheck.mjs <worlds> <out.md>`.
import process from "node:process";
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { scenarioFolder } from "../comprehension-p3/grade.mjs";
import { subjectEnv } from "../comprehension-p3/subject.mjs";
import { TASKS } from "./tasks.mjs";

const [worlds, out] = process.argv.slice(2);
const ASK =
  "下面是要交給另一個 AI 的任務，你不用執行它。請用幾句話說明它要對方做什麼、回答什麼。然後只列出你認為有兩種以上讀法的詞或句子與各種讀法；沒有就寫「沒有」。\n\n---\n\n";
/** b2 and c carry the same words as b1. */
const DISTINCT = (process.argv[4] ?? "a,b1,d,e,f").split(",");

writeFileSync(out, "# 題目預讀（不知情的模型，沒有任何工具）\n");
for (const question of DISTINCT) {
  const { request } = JSON.parse(readFileSync(join(worlds, scenarioFolder(question), "world.json"), "utf8"));
  const said = execFileSync(
    "claude",
    ["-p", "--model", "sonnet", "--tools", "", "--strict-mcp-config", "--setting-sources", ""].concat([
      "--disable-slash-commands",
      "--no-session-persistence",
    ]),
    { input: ASK + TASKS[question](request), encoding: "utf8", cwd: worlds, env: subjectEnv() },
  );
  appendFileSync(out, `\n## ${question}\n\n${said.trim()}\n`);
}
