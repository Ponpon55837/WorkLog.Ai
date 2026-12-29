// The server with one draft in what it says or takes: `draft-proxy.mjs <a|b> <question> <server command line>`.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";

const [version, question, ...server] = process.argv.slice(2);

/** Shorter wordings in place of the present ones. */
const WORDINGS = {
  q9a: {
    "Set complete: true on the last submission to close the request even with items left open.":
      "complete: true closes the request with items still open.",
    "The request completes when every item is resolved, or when the last submission sets `complete: true`. Use `complete: true` after you have read the whole snapshot and decided everything you can support; items without a verdict then stay pending for the user.":
      "The request completes when every item is resolved. `complete: true` closes it with items still open; they stay pending for the user.",
  },
  q11a: {
    "page.updateRequestedAt in the result means another one still waits, so read again.":
      "page.updateWaiting in the result: read again.",
  },
  q11b: {
    "page.updateRequestedAt in the result means another one still waits, so read again.":
      "page.updateRequestsWaiting in the result: read again.",
    "the 10 oldest, with moreUpdateRequests when there are more": "the 10 oldest of updateRequestsWaiting",
  },
}[`${question}${version}`];

const RECEIPT = /knowledge_page_(saved|checked)/;
/** Draft a of q11: the receipts' key says that a request waits, not when one was made. */
const renamed = (line) => (RECEIPT.test(line) ? line.replaceAll("updateRequestedAt", "updateWaiting") : line);

/** Draft b of q11: how many requests wait, in place of a mark that there are more and of a time in the receipts. */
function counted(line) {
  if (!/knowledge_page_(saved|checked|context)/.test(line)) return line;
  const db = new DatabaseSync(process.env.WORK_INTELLIGENCE_DB, { readOnly: true });
  const { waiting } = db
    .prepare("SELECT COUNT(*) AS waiting FROM knowledge_page_update_requests WHERE answered_by IS NULL")
    .get();
  db.close();
  const told = line.replace(/(\\?")moreUpdateRequests\1:true/g, `$1updateRequestsWaiting$1:${waiting}`);
  if (!RECEIPT.test(line)) return told;
  return told.replace(/(\\?")updateRequestedAt\1:\1[^"\\]*\1/g, `$1updateRequestsWaiting$1:${waiting}`);
}

const DRAFTED = { q11a: renamed, q11b: counted }[`${question}${version}`] ?? ((line) => line);
const reworded = (line) =>
  DRAFTED(Object.entries(WORDINGS ?? {}).reduce((text, [now, then]) => text.replaceAll(now, then), line));

/** Draft b of q9: verdicts sent with `complete` close the request only by deciding its items, so an unread one keeps it open. */
function keptOpen(line) {
  const call = JSON.parse(line).params?.arguments;
  if (call?.operation !== "work_submit_agent_review_verdicts" || !call.arguments?.verdicts?.length) return line;
  const message = JSON.parse(line);
  delete message.params.arguments.arguments.complete;
  return JSON.stringify(message);
}

const sent = question === "q9" && version === "b" ? keptOpen : (line) => line;
const child = spawn(process.execPath, server, { stdio: ["pipe", "pipe", "inherit"] });
createInterface({ input: process.stdin })
  .on("line", (line) => child.stdin.write(`${sent(line)}\n`))
  .on("close", () => child.stdin.end());
createInterface({ input: child.stdout }).on("line", (line) => process.stdout.write(`${reworded(line)}\n`));
child.on("exit", (code) => process.exit(code ?? 1));
