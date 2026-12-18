#!/usr/bin/env node
// Runs the bundled CLI in this process, not a child, so signals and stdio behave as for `node apps/.../index.js`, including
// on Windows. The exception is `mcp` with the desktop App installed, which goes through the App's fixed launcher.
import console from "node:console";
import process from "node:process";
import { URL } from "node:url";
import { resolveDesktopLauncher, runDesktopLauncher } from "./desktop-integration.mjs";
import { gateScriptEntry } from "./node-range.mjs";

async function runBundledCli() {
  // Fails closed: a package.json without engines.node is refused too, so no command (`start` included) runs unchecked.
  gateScriptEntry(import.meta.url);

  const { runStandaloneCli } = await import(
    new URL("../libexec/apps/server/dist/standalone-cli.js", import.meta.url).href
  );
  const exitCode = await runStandaloneCli(process.argv.slice(2));
  // start and mcp keep the process alive and may already have set a failure code; only add a failure, never clear one.
  if (exitCode !== 0) process.exitCode = exitCode;
}

// Before the version check: the launcher brings its own Node, so an old system Node does not matter for `mcp`.
const desktopLauncher =
  process.argv[2] === "mcp"
    ? resolveDesktopLauncher("mcp", {
        onProblem: (problem) => console.error(`Work Intelligence: the desktop App's launcher is not used: ${problem}.`),
      })
    : undefined;
if (desktopLauncher) runDesktopLauncher(desktopLauncher, { hook: false });
else await runBundledCli();
