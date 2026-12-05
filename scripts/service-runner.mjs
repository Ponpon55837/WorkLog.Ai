import { spawn } from "node:child_process";
import { appendFileSync, closeSync, mkdirSync, openSync, readFileSync, writeSync } from "node:fs";
import { delimiter, dirname } from "node:path";
import process from "node:process";
import { URL } from "node:url";
import { windowsPowerShell } from "../packages/shared/dist/windows-system-tool.js";
import { minimumNodeVersion, satisfiesNodeRange } from "./standalone/node-range.mjs";

const [repositoryRoot, databasePath, backupDirectory, packageManagerExecutable, logPath] = process.argv.slice(2);

/** engines.node, the range bootstrap and the standalone launcher check, compared the same way. */
function unsupportedNodeMessage() {
  const required = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).engines?.node;
  if (!required || satisfiesNodeRange(required, process.versions.node)) return undefined;
  return (
    `Work Intelligence needs Node.js ${minimumNodeVersion(required)} or later, but this service runs on Node.js ` +
    `${process.versions.node} (${process.execPath}), the one it was installed with. Run pnpm service:install again ` +
    "from a terminal on a supported Node.js. The service stops here instead of restarting.\n"
  );
}

const nodeProblem = unsupportedNodeMessage();

if (![repositoryRoot, databasePath, backupDirectory, packageManagerExecutable, logPath].every(Boolean)) {
  process.stderr.write("Work Intelligence service runner received an invalid configuration.\n");
  process.exitCode = 1;
} else if (nodeProblem) {
  // Checked before pnpm start is spawned. Exit 0 is the status every manager leaves stopped: systemd's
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
    writeSync(logDescriptor, `[${new Date().toISOString()}] Starting pnpm start. Database: ${databasePath}\n`);
  } catch (error) {
    process.stderr.write(
      `Work Intelligence could not open its service log: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    process.exitCode = 1;
  }

  if (logDescriptor !== undefined) {
    const command =
      process.platform === "win32"
        ? {
            executable: windowsPowerShell(),
            args: [
              "-NoLogo",
              "-NoProfile",
              "-NonInteractive",
              "-InputFormat",
              "None",
              "-Command",
              `$ProgressPreference='SilentlyContinue'; & '${packageManagerExecutable.replaceAll("'", "''")}' start`,
            ],
          }
        : { executable: packageManagerExecutable, args: ["start"] };
    const child = spawn(command.executable, command.args, {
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

    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, () => child.kill(signal));
    }

    child.once("error", (error) => {
      writeSync(logDescriptor, `[${new Date().toISOString()}] Could not start pnpm: ${error.message}\n`);
    });
    child.once("close", (code, signal) => {
      writeSync(
        logDescriptor,
        `[${new Date().toISOString()}] pnpm start stopped (code=${code ?? "null"}, signal=${signal ?? "none"}).\n`,
      );
      closeSync(logDescriptor);
      process.exitCode = code ?? 1;
    });
  }
}
