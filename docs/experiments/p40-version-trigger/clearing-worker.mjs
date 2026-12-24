// One thread of `run-clear.mjs`: explores the case it is sent and answers with the result.
import { parentPort } from "node:worker_threads";
import { explore } from "./clearing-model.mjs";

parentPort.on("message", ({ rule, setting }) => parentPort.postMessage(explore({ rule, ...setting })));
