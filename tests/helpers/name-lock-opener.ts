import { existsSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { insertProject } from "./restore-world.js";

// #659 p1x6 test helper: one product connection in a process of its own, driven through files in <dir> so a test can
// wait for it inside a restore's synchronous steps. Writes `trying`, then opens <path> through the product's factory
// (`writable` or `read-only`, with <wait> ms, or the factory's default for `default`) and writes `opened` (JSON: the
// projects it read first, or the failure's codes). Opened, it waits for `go`, then, when writable, adds the project
// `AMarker`, reads again, writes `done` and closes.
const [path, kind, wait, dir] = process.argv.slice(2) as [string, "writable" | "read-only", string, string];
const pause = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const answer = (name: string, value: unknown) => {
  writeFileSync(join(dir, `${name}.part`), JSON.stringify(value));
  renameSync(join(dir, `${name}.part`), join(dir, name));
};
const names = (db: ReturnType<typeof openDatabaseConnection>) =>
  (db.prepare("SELECT name FROM projects ORDER BY name").all() as Array<{ name: string }>).map((row) => row.name);

answer("trying", {});
let db: ReturnType<typeof openDatabaseConnection>;
try {
  db = openDatabaseConnection(path, {
    ...(kind === "read-only" ? { readOnly: true } : {}),
    ...(wait === "default" ? {} : { busyTimeoutMs: Number(wait) }),
  });
} catch (error) {
  const { errcode, code, message } = error as { errcode?: unknown; code?: unknown; message?: string };
  answer("opened", { opened: false, errcode, code, message });
  process.exit(0);
}
answer("opened", { opened: true, names: names(db) });
while (!existsSync(join(dir, "go"))) pause(5);
let wrote = "-";
if (kind === "writable") {
  try {
    db.exec(insertProject("AMarker"));
    wrote = "ok";
  } catch (error) {
    wrote = `error: ${(error as Error).message}`;
  }
}
answer("done", { wrote, names: names(db) });
db.close();
