import { spawn } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, writeSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import process from "node:process";

// The fourth argument is the pnpm path. It is still accepted so service configs written by 1.7.31 and earlier keep
// starting, and the desktop App still recognises them, but it is no longer run: `pnpm start` is only
// `node scripts/start.mjs`, and starting Node directly passes every path to the OS as an argv entry with no
// PowerShell or cmd.exe in between to split on `&`, `^`, parentheses or typographic apostrophes.
const [repositoryRoot, databasePath, backupDirectory, packageManagerExecutable, logPath] = process.argv.slice(2);

if (![repositoryRoot, databasePath, backupDirectory, packageManagerExecutable, logPath].every(Boolean)) {
  process.stderr.write("Work Intelligence service runner received an invalid configuration.\n");
  process.exitCode = 1;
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

  if (logDescriptor !== undefined && !existsSync(repositoryRoot)) {
    // spawn reports a missing cwd as `spawn …/node ENOENT`, which reads as if Node.js were missing.
    writeSync(
      logDescriptor,
      `[${new Date().toISOString()}] Could not start the server: the repository folder does not exist: ${repositoryRoot}\n`,
    );
    closeSync(logDescriptor);
    process.exitCode = 1;
  } else if (logDescriptor !== undefined) {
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

    for (const signal of ["SIGINT", "SIGTERM"]) {
      process.once(signal, () => child.kill(signal));
    }

    child.once("error", (error) => {
      writeSync(logDescriptor, `[${new Date().toISOString()}] Could not start the server: ${error.message}\n`);
    });
    child.once("close", (code, signal) => {
      writeSync(
        logDescriptor,
        `[${new Date().toISOString()}] The server stopped (code=${code ?? "null"}, signal=${signal ?? "none"}).\n`,
      );
      closeSync(logDescriptor);
      process.exitCode = code ?? 1;
    });
  }
}
