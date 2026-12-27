// The real MCP server with the code `open_now` renamed in all it says, and its explanation of `unresolved` kept,
// taken out, or hidden with the whole finalize contract: `code-proxy.mjs <code> <kept|removed|hidden> <server.js>`.
import process from "node:process";
import { hideContract, relay, withContract } from "./relay.mjs";

const [code, explanation, server] = process.argv.slice(2);
/** The part of the finalize contract that explains `unresolved`, from its first line to its last action. */
const EXPLANATION = /`unresolved`: ids you sent.*?with this sessionId, same list/gs;

const TREATMENTS = {
  kept: (message) => message,
  removed: (message) => withContract(message, (text) => text.replace(EXPLANATION, "")),
  hidden: hideContract,
};

relay(server, (message) => JSON.parse(JSON.stringify(TREATMENTS[explanation](message)).replaceAll("open_now", code)));
