// The built server with one form of the question in its contract and receipt: `ask-proxy.mjs <form> <log> <server command line>`.
// The form's fields are taken out before the server sees the call, and each accepted write is logged with them.
import process from "node:process";
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { FORMS, receiptOf } from "./forms.mjs";
import { isStored } from "./grade.mjs";

const [name, log, ...server] = process.argv.slice(2);
const form = FORMS[name];
const WRITES = ["work_finalize_session", "work_update_session_work_summary"];
const NEVER_GUESS = "never guess origin.";
const ORIGIN = '"origin":{"type":"string","enum":["user_requested","agent_autonomous"]}';

const asked = new Map();
let changedFiles = [];

/** The contract as it would be written with the form. */
const worded = (text) =>
  Object.keys(form.fields).length === 0
    ? text
    : text
        .replaceAll(NEVER_GUESS, `${NEVER_GUESS} ${form.prose}`)
        .replaceAll(ORIGIN, `${ORIGIN},${JSON.stringify(form.fields).slice(1, -1)}`);

/** Why the form refuses a decision, or undefined. */
function refusalOf(decision, nextSteps) {
  const given = Object.keys(form.fields).filter((field) => decision[field] !== undefined);
  if (given.length === 0) return undefined;
  if (decision.origin !== "user_requested") return `${given[0]} is only for user_requested decisions`;
  if (given.filter((field) => !form.besides?.includes(field)).length > 1) return `give one of ${given.join(", ")}`;
  const { state, left = [] } = form.read(decision);
  if (!state) return `${given[0]} has another value than the contract lists`;
  if (nextSteps && left.some((place) => !(place in nextSteps))) return "an index is not in nextSteps";
  return undefined;
}

const without = (decision) => Object.fromEntries(Object.entries(decision).filter(([field]) => !(field in form.fields)));

const answer = (id, text) =>
  process.stdout.write(
    `${JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }], isError: true } })}\n`,
  );

const child = spawn(process.execPath, server, { stdio: ["pipe", "pipe", "inherit"] });

function onRequest(line) {
  const message = JSON.parse(line);
  const { operation, arguments: args } = message.params?.arguments ?? {};
  if (message.method !== "tools/call" || !WRITES.includes(operation) || !Array.isArray(args?.workSummary?.decisions))
    return child.stdin.write(`${line}\n`);
  const { decisions, nextSteps } = args.workSummary;
  const objects = decisions.filter((decision) => typeof decision === "object" && decision !== null);
  const refusal = objects.map((decision) => refusalOf(decision, nextSteps)).find(Boolean);
  if (refusal) return answer(message.id, `Invalid payload: workSummary.decisions: ${refusal}. Nothing was stored.`);
  changedFiles = args.changedFiles ?? changedFiles;
  asked.set(message.id, {
    operation,
    decisions: objects,
    nextSteps,
    texts: decisions.filter((d) => typeof d === "string"),
  });
  args.workSummary.decisions = decisions.map((decision) =>
    typeof decision === "string" ? decision : without(decision),
  );
  return child.stdin.write(`${JSON.stringify(message)}\n`);
}

function onAnswer(line) {
  const message = JSON.parse(line);
  const write = asked.get(message.id);
  for (const content of message.result?.contents ?? []) if (content.text) content.text = worded(content.text);
  const part = message.result?.content?.[0];
  if (write && part && !message.result.isError) {
    const receipt = JSON.parse(part.text);
    appendFileSync(log, `${JSON.stringify({ ...write, outcome: receipt.outcome })}\n`);
    if (isStored(receipt.outcome))
      part.text = JSON.stringify({ ...receipt, ...receiptOf(form, write.decisions, changedFiles) });
    delete message.result.structuredContent;
  }
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

createInterface({ input: process.stdin })
  .on("line", onRequest)
  .on("close", () => child.stdin.end());
createInterface({ input: child.stdout }).on("line", onAnswer);
child.on("exit", (code) => process.exit(code ?? 1));
