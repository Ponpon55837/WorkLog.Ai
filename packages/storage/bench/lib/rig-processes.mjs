import { fork } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";

const CHILD = fileURLToPath(new URL("./rig-child.mjs", import.meta.url));

/**
 * The processes of one run, by role. Their temporary files go to the workspace, where the sampler sees them. A request
 * to a process that is gone, or goes before it answers, is rejected.
 * @param {{ workspace: string, log: (message: string) => void }} options
 */
export function rigProcesses({ workspace, log }) {
  /** @type {Map<string, import("node:child_process").ChildProcess>} */
  const running = new Map();
  const temporary = join(workspace, "temporary");

  function start(role) {
    const child = fork(CHILD, [], {
      execArgv: ["--no-warnings"],
      stdio: ["ignore", "inherit", "inherit", "ipc"],
      env: { ...process.env, SQLITE_TMPDIR: temporary, TMPDIR: temporary, TEMP: temporary, TMP: temporary },
    });
    running.set(role, child);
    const waiting = new Map();
    let sequence = 0;
    const ready = new Promise((resolve, reject) => {
      child.on("message", (message) => {
        if (message.log) log(message.log);
        else if (message.readyMs) resolve(message.readyMs);
        else {
          waiting.get(message.id)?.(message);
          waiting.delete(message.id);
        }
      });
      child.once("exit", (code, signal) => {
        if (running.get(role) === child) running.delete(role);
        const gone = new Error(`the ${role} process ended (${signal ?? code})`);
        reject(gone);
        for (const settle of waiting.values()) settle({ error: gone.message });
      });
    });
    ready.catch(() => {});
    return {
      ready,
      async request(op, input) {
        const id = ++sequence;
        const answer = await new Promise((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null)
            return resolve({ error: `the ${role} process is gone` });
          waiting.set(id, resolve);
          child.send({ id, op, input }, (error) => error && resolve({ error: error.message }));
        });
        if (answer.error) throw Object.assign(new Error(`${role} ${op}: ${answer.error}`), { busy: answer.busy });
        return answer.result;
      },
      async stop() {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const ended = once(child, "exit");
        child.disconnect();
        await ended;
      },
    };
  }

  return {
    start,
    pids: () => ({ rig: process.pid, ...Object.fromEntries([...running].map(([role, child]) => [role, child.pid])) }),
    killAll() {
      for (const child of running.values()) child.kill("SIGKILL");
    },
  };
}
