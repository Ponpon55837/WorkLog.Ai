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

// The same tool goes by a bare name or by its server's.
const isHandback = ({ name }) => name.endsWith("SubagentHandback");

/** Everything a transcript says the run did: its folder's id, the commands and other tools it used, its last reply. */
function readTranscript(path) {
  const entries = linesOf(path).map((line) => JSON.parse(line));
  const blocks = entries.filter((entry) => entry.type === "assistant").flatMap(blocksOf);
  const uses = blocks.filter((block) => block.type === "tool_use");
  // A subagent hands its reply back with a tool call; without one, its last text is the reply.
  const handback = uses.filter((use) => isHandback(use)).at(-1)?.input.message;
  const ended = entries.filter((entry) => entry.type === "assistant").at(-1)?.message.stop_reason === "end_turn";
  // The prompt is the first user entry; the host may put notes of its own before it.
  const prompt = JSON.stringify(entries.find((entry) => entry.type === "user"));
  return {
    id: /runs\/([a-z0-9]{6})\/TASK\.md/.exec(prompt)?.[1],
    done: handback !== undefined || ended,
    models: [...new Set(entries.filter((entry) => entry.type === "assistant").map((entry) => entry.message.model))],
    commands: uses.filter((use) => use.name === "Bash").map((use) => use.input.command),
    tools: uses
      .filter((use) => use.name !== "Bash" && !isHandback(use))
      .map((use) => `${use.name} ${JSON.stringify(use.input)}`),
    reply: handback ?? blocks.filter((block) => block.type === "text").at(-1)?.text ?? "",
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

const sum = (numbers) => numbers.reduce((total, number) => total + number, 0);

/** For each question and model, every wording's right answers, calls and characters read, over the runs given. */
function table(runs) {
  const groups = Map.groupBy(runs, ({ question, tier }) => `${question} ${tier}`);
  const wordings = [...new Set(runs.map(({ wording }) => wording))].sort().reverse();
  const cell = (group, wording) => {
    const own = group.filter((run) => run.wording === wording);
    const right = own.filter(({ verdict }) => verdict === "right").length;
    const mean = (numbers) => Math.round(sum(numbers) / own.length);
    return `${right}/${own.length}, ${mean(own.map(({ calls }) => calls.length))} calls, ${mean(own.map(({ characters }) => characters))} characters`;
  };
  return [
    `| question, model | ${wordings.join(" | ")} |`,
    `| --- |${" --- |".repeat(wordings.length)}`,
    ...[...groups]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([name, group]) => `| ${name} | ${wordings.map((wording) => cell(group, wording)).join(" | ")} |`),
  ].join("\n");
}

/** The runs of the rounds in which every wording was tried as often as any other. */
function sharedRounds(runs) {
  const wordings = new Set(runs.map(({ wording }) => wording)).size;
  const rounds = Map.groupBy(runs, ({ round }) => round);
  return [...rounds.values()]
    .filter((group) => {
      const sizes = [...Map.groupBy(group, ({ wording }) => wording).values()].map(({ length }) => length);
      return sizes.length === wordings && new Set(sizes).size === 1;
    })
    .flat();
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
        calls: made.map(({ operation, args, characters, ids, hasNext }) =>
          ids ? { operation, args, characters, rows: ids.length, hasNext } : { operation, args, characters },
        ),
        characters: sum(made.map((call) => call.characters)),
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
const graded = results.map(({ result }) => result);
console.log(
  `\nEvery run\n\n${table(graded)}\n\nThe rounds every wording was tried in\n\n${table(sharedRounds(graded))}`,
);
if (resultPath) {
  // The world's folder names this machine; the runs' own paths say nothing without it.
  const text = graded.map((result) => `${JSON.stringify(result)}\n`).join("");
  writeFileSync(resultPath, text.replaceAll(worldRoot, "<world>"));
}
