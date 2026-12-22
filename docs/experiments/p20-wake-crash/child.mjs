import fs from "node:fs";
import { TextDecoder } from "node:util";

// A real process that advances the projection and stops at a named step. Both directions are synchronous, one JSON
// object per line: it can stop in the middle of a transaction, and it needs no timer, because if the parent goes away
// the read returns end-of-file and the process ends.
const STDIN = 0;
const STDOUT = 1;

const { module, fault, dbPath, codeVersion, cachePages, stopAt, maxTicks } = receive();
const { createDriver } = await import(module);
let commits = 0;
let seen = 0;
let stopped = false;

const session = createDriver({ fault }).open({ dbPath, codeVersion, cachePages, onStep });
let outcome;
for (let ticks = 0; ticks < maxTicks && outcome !== "idle"; ticks += 1) {
  const result = session.tick();
  outcome = result.outcome;
  if (outcome === "failed") throw result.error;
  if (outcome === "committed") commits += 1;
}
session.close();
send({ event: "done", outcome, commits });

function onStep(name) {
  if (stopped || name !== stopAt.step || commits !== stopAt.afterCommits) return;
  seen += 1;
  if (seen !== stopAt.nth) return;
  stopped = true;
  send({ event: "stopped", step: name });
  receive();
}

function send(message) {
  fs.writeSync(STDOUT, `${JSON.stringify(message)}\n`);
}

function receive() {
  const byte = new Uint8Array(1);
  const bytes = [];
  while (fs.readSync(STDIN, byte) === 1) {
    if (byte[0] === 10) return JSON.parse(new TextDecoder().decode(new Uint8Array(bytes)));
    bytes.push(byte[0]);
  }
  process.exit(3);
}
