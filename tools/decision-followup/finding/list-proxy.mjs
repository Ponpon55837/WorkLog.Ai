// The built server with the proposed read of the user's decisions beside its own: `list-proxy.mjs <decisions.json> <server command line>`.
import process from "node:process";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const [answers, ...server] = process.argv.slice(2);
const listed = JSON.parse(readFileSync(answers, "utf8"));
const OPERATION = "work_list_user_decisions";
const STATES = ["open", "unknown", "done", "not_needed", "rule"];
const INDEX = "work-intelligence://agent/tool-contracts";
const CONTRACT = `# ${OPERATION}

Dispatcher: work_read. Lists what the user decided (origin user_requested) and whether it is done, newest first.

Arguments: projectRoot (required); state: ${STATES.join(" | ")}, default open.

counts is the exact number in each state. open: something of it is still an open item; left names each. unknown: cannot be told (nobody said when it was saved, or a later Session replaced the item); never report it as done or open. rule: also governs later work.`;

const child = spawn(process.execPath, server, { stdio: ["pipe", "pipe", "inherit"] });
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);

function listOf(state) {
  const counts = Object.fromEntries(STATES.map((each) => [each, listed.filter((row) => row.state === each).length]));
  const items = listed.filter((row) => row.state === state).toReversed();
  return { outcome: "user_decisions", state, counts, items };
}

function onRequest(line) {
  const { id, method, params } = JSON.parse(line);
  if (method === "resources/read" && params.uri === `${INDEX}/${OPERATION}`)
    return send({ id, result: { contents: [{ uri: params.uri, mimeType: "text/markdown", text: CONTRACT }] } });
  if (method !== "tools/call" || params.arguments?.operation !== OPERATION) return child.stdin.write(`${line}\n`);
  const { state = "open" } = params.arguments.arguments ?? {};
  const known = STATES.includes(state);
  const text = known ? JSON.stringify(listOf(state)) : `Invalid state: use one of ${STATES.join(", ")}.`;
  return send({ id, result: { content: [{ type: "text", text }], isError: !known } });
}

function onAnswer(line) {
  const message = JSON.parse(line);
  const read = message.result?.tools?.find(({ name }) => name === "work_read");
  if (read) read.inputSchema.properties.operation.enum.push(OPERATION);
  for (const content of message.result?.contents ?? [])
    if (content.uri === INDEX)
      content.text = content.text.replace(
        "- work_list_outstanding_items\n",
        `- work_list_outstanding_items\n- ${OPERATION}: projectRoot\n`,
      );
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

createInterface({ input: process.stdin })
  .on("line", onRequest)
  .on("close", () => child.stdin.end());
createInterface({ input: child.stdout }).on("line", onAnswer);
child.on("exit", (code) => process.exit(code ?? 1));
