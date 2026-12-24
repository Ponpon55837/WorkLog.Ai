import type { ChildProcess } from "node:child_process";
import { once } from "node:events";

/**
 * Kills the children and waits until each has ended, emptying the list. `kill` returns before that, and Windows removes
 * no folder of a file a process still holds.
 */
export async function endChildren(children: ChildProcess[]): Promise<void> {
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, "exit");
      child.kill();
      await exited;
    }),
  );
}
