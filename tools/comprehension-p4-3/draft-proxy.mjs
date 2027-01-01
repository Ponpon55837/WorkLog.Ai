// The server with one draft in what it says: `draft-proxy.mjs <question> <a|b> <server command line>`.
import process from "node:process";
import { throughServer } from "../comprehension-p4/through-server.mjs";
import { DRAFTS } from "./drafts.mjs";

const [question, draft, ...server] = process.argv.slice(2);
throughServer(server, { told: DRAFTS[question][draft] });
