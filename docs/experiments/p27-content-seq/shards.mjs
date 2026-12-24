// One runner over several processes: the parent forks itself, each child answers for its part, and the parent gets the
// parts in order.
import { fork } from "node:child_process";
import { availableParallelism } from "node:os";
import process from "node:process";
import { fileURLToPath } from "node:url";

const SHARD = process.env.P27_SHARD;
/** Undefined in the parent; `{ index, count }` in a child. */
export const shard =
  SHARD === undefined ? undefined : { index: Number(SHARD.split("/")[0]), count: Number(SHARD.split("/")[1]) };
/** The members of `list` this process answers for. */
export const mine = (list) => list.filter((_, index) => index % shard.count === shard.index);
export const answer = (value) => new Promise((done) => process.send(value, done)).then(() => process.exit(0));

export function inShards(url, count = Math.min(4, availableParallelism())) {
  const run = (index) =>
    new Promise((resolve, reject) => {
      const options = { env: { ...process.env, P27_SHARD: `${index}/${count}` }, execArgv: ["--no-warnings"] };
      const child = fork(fileURLToPath(url), process.argv.slice(2), options);
      let value;
      child.on("message", (message) => (value = message));
      child.on("exit", (code) =>
        code === 0 && value !== undefined ? resolve(value) : reject(new Error(`Part ${index} exited with ${code}`)),
      );
    });
  return Promise.all(Array.from({ length: count }, (_, index) => run(index)));
}
