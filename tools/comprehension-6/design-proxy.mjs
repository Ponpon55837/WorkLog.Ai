// The real MCP server with its finalize receipt in one of the designs, and the finalize contract told in that design or
// hidden: `design-proxy.mjs <names|tool|next> <kept|hidden> <server.js>`.
import process from "node:process";
import { contractOf, redesigned } from "./design.mjs";
import { hideContract, relay, withContract } from "./relay.mjs";

const [design, contract, server] = process.argv.slice(2);
/** The finalize requests by the id of their message: the receipt does not repeat what was sent. */
const sent = new Map();

function heard({ id, params }) {
  if (params?.arguments?.operation === "work_finalize_session") sent.set(id, params.arguments.arguments ?? {});
}

function receipts(message) {
  const request = sent.get(message.id);
  if (!request || !message.result || message.result.isError) return message;
  const { content, structuredContent } = message.result;
  for (const part of content) part.text = JSON.stringify(redesigned(JSON.parse(part.text), request, design));
  if (structuredContent) message.result.structuredContent = redesigned(structuredContent, request, design);
  return message;
}

const told =
  contract === "hidden" ? hideContract : (message) => withContract(message, (text) => contractOf(text, design));
relay(server, (message) => told(receipts(message)), heard);
