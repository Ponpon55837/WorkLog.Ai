#!/usr/bin/env node
// Prints only counts, token sums and timestamps: never message text, tool inputs, paths, project names or error messages.
import console from "node:console";
import process from "node:process";
import {
  formatShapes,
  formatTable,
  summarizeFiles,
  summarizeShapes,
} from "../packages/shared/dist/agent-usage/index.js";
import { isMainModule } from "./main-module.mjs";

export { summarizeFiles, summarizeShapes };

const HELP = `Usage: node scripts/agent-usage-report.mjs [options] <file-or-directory>...

Prints aggregate usage (turns, tool calls, tokens, MCP result sizes) from local Claude Code session logs and,
experimentally, Codex CLI rollouts (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl). The Codex parser is not verified
against real logs: run with --debug-shape to see the key names and types of your logs (never values), and compare one
session with the numbers Codex shows in /status before trusting the totals.
Directories are searched recursively for *.jsonl. Message text, tool inputs, paths and project names are never printed.

Options:
  --since <ISO>   only lines at or after this timestamp
  --until <ISO>   only lines at or before this timestamp
  --json          machine-readable output
  --debug-shape   print per line type the key paths and JS types (no values) instead of a report
  --help          show this help

In --json, "cache" counts what the parser read: parsed + appended + parentProbes files and bytesRead + parentProbeBytes
bytes (decompressed). A parent probe is a rollout dated before --since, read only to remove history a fork replays.`;

function parseArgs(argv) {
  const options = { paths: [], json: false, help: false, debugShape: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === "--json") options.json = true;
    else if (arg === "--debug-shape") options.debugShape = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else if (arg === "--since" || arg === "--until") {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${arg} needs a value.`);
      options[arg.slice(2)] = value;
      index += 1;
    } else if (arg.startsWith("--")) throw new Error(`Unknown option: ${arg}`);
    else options.paths.push(arg);
  }
  return options;
}

async function main(argv) {
  const options = parseArgs(argv);
  if (options.help || options.paths.length === 0) {
    console.log(HELP);
    return options.help ? 0 : 1;
  }
  if (options.debugShape) {
    console.log(formatShapes(await summarizeShapes(options.paths)));
    return 0;
  }
  const report = await summarizeFiles(options.paths, { since: options.since, until: options.until });
  console.log(options.json ? JSON.stringify(report, null, 2) : formatTable(report));
  return 0;
}

if (isMainModule(import.meta)) {
  main(process.argv.slice(2)).then(
    (code) => {
      process.exitCode = code;
    },
    (error) => {
      // Only the error code/kind is printed: messages may embed file paths.
      console.error(`agent-usage-report failed${error?.code ? ` (${error.code})` : ""}.`);
      process.exitCode = 1;
    },
  );
}
