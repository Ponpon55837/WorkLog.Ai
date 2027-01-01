import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** Runs the server `command` between this process's input and output, each line of them changed by `sent` and `told`. */
export function throughServer(command, { sent = (line) => line, told }) {
  const child = spawn(process.execPath, command, { stdio: ["pipe", "pipe", "inherit"] });
  createInterface({ input: process.stdin })
    .on("line", (line) => child.stdin.write(`${sent(line)}\n`))
    .on("close", () => child.stdin.end());
  createInterface({ input: child.stdout }).on("line", (line) => process.stdout.write(`${told(line)}\n`));
  child.on("exit", (code) => process.exit(code ?? 1));
}
