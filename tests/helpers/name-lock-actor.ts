import { readFileSync, writeFileSync } from "node:fs";
import { databaseName, holdDatabaseName, openAttached } from "../../packages/storage/src/database-open.js";

// #659 M-r2 test helper: one holder of a database name's lock in a process of its own.
//   x <path>                 holds X on the name and waits (prints "held"), until killed
//   s <path>                 opens <path> read-only through the product's factory, reads, and waits (prints "held")
//   x-then-s <path> <ms>     holds X for <ms> (prints "held" when it took it), then S as `s` does, until killed
//   x-for <path> <ms>        holds X for <ms> (prints "held" when it took it), then exits
//   count <path> <file> <n>  n times: takes X on the name (5 s budget), adds 1 to the number in <file>
const [mode, path, file, times] = process.argv.slice(2) as [string, string, string?, string?];
const forever = (): void => {
  process.stdout.write("held\n");
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600_000);
};
if (mode === "x") {
  holdDatabaseName(databaseName(path), 0, forever);
} else if (mode === "s") {
  const db = openAttached(path, { readOnly: true });
  db.prepare("SELECT count(*) FROM sqlite_master").get();
  forever();
} else if (mode === "x-then-s") {
  holdDatabaseName(databaseName(path), 0, () => {
    process.stdout.write("held\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(file));
  });
  const db = openAttached(path, { readOnly: true });
  db.prepare("SELECT count(*) FROM sqlite_master").get();
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 600_000);
} else if (mode === "x-for") {
  holdDatabaseName(databaseName(path), 0, () => {
    process.stdout.write("held\n");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(file));
  });
} else if (mode === "count") {
  let missed = 0;
  for (let i = 0; i < Number(times); i += 1) {
    const done = holdDatabaseName(databaseName(path), 5_000, () => {
      writeFileSync(file!, String(Number(readFileSync(file!, "utf8")) + 1));
    });
    if (!done) missed += 1;
  }
  process.stdout.write(`${JSON.stringify({ missed })}\n`);
}
