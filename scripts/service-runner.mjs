import { spawn } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, openSync, writeSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import process from "node:process";
import { clearInterval, setInterval } from "node:timers";
import { URL } from "node:url";
import {
  readEnginesNode,
  unsupportedNodeMessage,
  UNSUPPORTED_NODE_EXIT_CODE,
} from "../plugins/work-intelligence/scripts/node-range.mjs";

// The fourth argument is the pnpm path. It is still accepted so service configs written by 1.7.31 and earlier keep
// starting, and the desktop App still recognises them, but it is no longer run: `pnpm start` is only
// `node scripts/start.mjs`, and starting Node directly passes every path to the OS as an argv entry with no
// PowerShell or cmd.exe in between to split on `&`, `^`, parentheses or typographic apostrophes.
const [repositoryRoot, databasePath, backupDirectory, packageManagerExecutable, logPath] = process.argv.slice(2);

/** The refusal every entry point gives (engines.node), with what to do about a service pinned to this Node.js. */
function serviceNodeProblem() {
  const range = readEnginesNode(new URL("../package.json", import.meta.url));
  const message = unsupportedNodeMessage(range, process.versions.node);
  if (message === undefined) return undefined;
  return (
    `${message}這是登入啟動服務安裝時的 Node.js（${process.execPath}）；請在符合的 Node.js 終端機重新執行 ` +
    "pnpm service:install。服務停在這裡，不會重啟。\n"
  );
}

const nodeProblem = serviceNodeProblem();

if (![repositoryRoot, databasePath, backupDirectory, packageManagerExecutable, logPath].every(Boolean)) {
  process.stderr.write("Work Intelligence service runner received an invalid configuration.\n");
  process.exitCode = 1;
} else if (nodeProblem) {
  // Checked before the server is spawned. Exit 0 is the status every manager leaves stopped: systemd's
  // Restart=on-failure (units installed before this check included), launchd's KeepAlive SuccessfulExit=false, and Task
  // Scheduler, which does not restart the task. A failure status would restart it every 5 to 10 seconds, forever.
  process.stderr.write(nodeProblem);
  try {
    appendFileSync(logPath, `[${new Date().toISOString()}] ${nodeProblem}`);
  } catch {
    // stderr above reaches the manager's own log when this file cannot be written.
  }
  process.exitCode = 0;
} else {
  let logDescriptor;
  try {
    mkdirSync(dirname(logPath), { recursive: true });
    logDescriptor = openSync(logPath, "a");
    writeSync(logDescriptor, `[${new Date().toISOString()}] Starting the server. Database: ${databasePath}\n`);
  } catch (error) {
    process.stderr.write(
      `Work Intelligence could not open its service log: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }

  if (logDescriptor !== undefined) {
    const child = spawn(process.execPath, [join(repositoryRoot, "scripts", "start.mjs")], {
      cwd: repositoryRoot,
      env: {
        ...process.env,
        PATH: [dirname(process.execPath), dirname(packageManagerExecutable), process.env.PATH ?? process.env.Path]
          .filter(Boolean)
          .join(delimiter),
        WORK_INTELLIGENCE_DB: databasePath,
        WORK_INTELLIGENCE_BACKUP_DIR: backupDirectory,
      },
      stdio: ["ignore", logDescriptor, logDescriptor],
    });

    let idle;
    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, () => {
        if (idle === undefined) {
          child.kill(signal);
          return;
        }
        clearInterval(idle);
        process.exitCode = 0;
      });
    }

    child.once("error", (error) => {
      writeSync(logDescriptor, `[${new Date().toISOString()}] Could not start the server: ${error.message}\n`);
    });
    child.once("close", (code, signal) => {
      writeSync(
        logDescriptor,
        `[${new Date().toISOString()}] The server stopped (code=${code ?? "null"}, signal=${signal ?? "none"}).\n`,
      );
      if (code === UNSUPPORTED_NODE_EXIT_CODE) {
        // The server refused this Node.js (the reason is in the log above). Exiting would have launchd, and systemd
        // units written before 1.7.34, start it again every few seconds and grow the log with the same refusal, so the
        // runner says why once and waits until the service manager stops it.
        writeSync(
          logDescriptor,
          `[${new Date().toISOString()}] Not restarting: this Node.js is not supported. Upgrade Node.js, then run pnpm service:install.\n`,
        );
        closeSync(logDescriptor);
        idle = setInterval(() => {}, 2 ** 31 - 1);
        return;
      }
      closeSync(logDescriptor);
      process.exitCode = code ?? 1;
    });
  }
}
