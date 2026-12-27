import console from "node:console";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { grade } from "./questions.mjs";

/*
 * node collect.mjs <world folder> <transcripts folder> [result file]: joins each finished run's transcript (its reply
 * and its commands) with the calls the service logged, grades it, and prints what was wrong. A result file gets one
 * line per run, in the order planned.
 */

const linesOf = (path) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []);
const blocksOf = (entry) => (Array.isArray(entry.message?.content) ? entry.message.content : []);

/** Everything a transcript says the run did: its folder's id, the commands and other tools it used, its last reply. */
function readTranscript(path) {
  const entries = linesOf(path).map((line) => JSON.parse(line));
  const blocks = entries.filter((entry) => entry.type === "assistant").flatMap(blocksOf);
  const uses = blocks.filter((block) => block.type === "tool_use");
  const last = entries.filter((entry) => entry.type === "assistant").at(-1);
  return {
    id: /runs\/([a-z0-9]{6})\/TASK\.md/.exec(JSON.stringify(entries[0]))?.[1],
    done: Boolean(last?.message.stop_reason && last.message.stop_reason !== "tool_use"),
    models: [...new Set(entries.filter((entry) => entry.type === "assistant").map((entry) => entry.message.model))],
    commands: uses.filter((use) => use.name === "Bash").map((use) => use.input.command),
    tools: uses.filter((use) => use.name !== "Bash").map((use) => `${use.name} ${JSON.stringify(use.input)}`),
    reply: blocks.filter((block) => block.type === "text").at(-1)?.text ?? "",
  };
}

/** What a run did that its task forbids: processing the output with a script, or reading anything but its own task. */
function strays({ id, commands, tools }) {
  const own = new RegExp(`runs/${id}/(work|TASK\\.md)`);
  const scripted = /\||\b(for|while|python3?|node|jq)\b|(?<!2)>(?!&)/;
  const argumentsAside = (command) => command.replace(/'[^']*'/g, "");
  return [
    ...commands.filter((command) => !own.test(command) || scripted.test(argumentsAside(command))),
    ...tools.filter((use) => !own.test(use)),
  ];
}

const [worldRoot, transcriptsRoot, resultPath] = process.argv.slice(2);
if (!transcriptsRoot) throw new Error("Usage: node collect.mjs <world folder> <transcripts folder> [result file]");
const calls = Map.groupBy(
  linesOf(join(worldRoot, "calls.jsonl")).map((line) => JSON.parse(line)),
  ({ run }) => run,
);
const transcripts = new Map(
  readdirSync(transcriptsRoot)
    .filter((name) => name.endsWith(".jsonl"))
    .map((name) => readTranscript(join(transcriptsRoot, name)))
    .filter(({ id, done }) => id && done)
    .map((transcript) => [transcript.id, transcript]),
);

const { runs } = JSON.parse(readFileSync(join(worldRoot, "plan.json"), "utf8"));
const results = runs
  .filter(({ id }) => transcripts.has(id))
  .map((run) => {
    const { reply, models, ...did } = transcripts.get(run.id);
    const made = calls.get(run.id) ?? [];
    const { verdict, why } = grade({ ...run, reply, calls: made });
    return {
      models,
      result: {
        ...run,
        verdict,
        why,
        strays: strays({ id: run.id, ...did }),
        calls: made.map(({ run: _run, ids, ...call }) => ({ ...call, ...(ids ? { rows: ids.length } : {}) })),
        characters: made.reduce((sum, call) => sum + call.characters, 0),
        reply,
      },
    };
  });

console.log(`${results.length} of ${runs.length} runs finished`);
for (const tier of ["small", "medium", "large"]) {
  const served = results.filter(({ result }) => result.tier === tier).flatMap(({ models }) => models);
  console.log(tier, [...new Set(served)].join(", "));
}
for (const { result } of results) {
  if (result.verdict !== "right") console.log("NOT RIGHT", JSON.stringify(result));
  if (result.strays.length)
    console.log("STRAYED", result.id, result.tier, result.wording, JSON.stringify(result.strays));
}
if (resultPath) {
  // The world's folder names this machine; the runs' own paths say nothing without it.
  const text = results.map(({ result }) => `${JSON.stringify(result)}\n`).join("");
  writeFileSync(resultPath, text.replaceAll(worldRoot, "<world>"));
}
