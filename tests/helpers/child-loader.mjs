/**
 * What a child process of a test takes with `--import` while SQLite timing is on: the tsx loader, then the timing hook,
 * before anything resolves "node:sqlite". What holds a lock against a server is often another server.
 */
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const require = createRequire(join(import.meta.dirname, "../../apps/server/package.json"));
await import(pathToFileURL(require.resolve("tsx/esm")).href);
await import("./sqlite-timing.ts");
