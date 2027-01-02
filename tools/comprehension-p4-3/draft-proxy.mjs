// The server with one draft in what it says: `draft-proxy.mjs <drafts module> <question> <draft> <server command line>`.
import process from "node:process";
import { pathToFileURL } from "node:url";
import { throughServer } from "../comprehension-p4/through-server.mjs";

const [drafts, question, draft, ...server] = process.argv.slice(2);
const { DRAFTS } = await import(pathToFileURL(drafts));
throughServer(server, { told: DRAFTS[question][draft] });
