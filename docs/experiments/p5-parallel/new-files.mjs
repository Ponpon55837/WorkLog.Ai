// new-files.mjs <root> <table>: storage files the table does not place yet, each as a row to fill in, with what helps a
// person to place it. Needs a built tree.
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { pathToFileURL } from "node:url";

const [root, tablePath] = process.argv.slice(2);
/** Loaded by path from outside the package, so they stay where they are. */
const STAY = new Set(["index.ts", "store.ts", "backup-export.ts", "database-open.ts", "followed-checkout.ts"]);
const folder = new Map(
  readFileSync(tablePath, "utf8")
    .split("\n")
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => line.split("\t")),
);
const source = join(root, "packages/storage/src");
const missing = readdirSync(source, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".ts") && !folder.has(basename(file)) && !STAY.has(basename(file)))
  .sort();
if (missing.length > 0) {
  const { openSchema, scanRepository } = await import(
    pathToFileURL(join(root, "scripts/storage-boundaries/scan.mjs")).href
  );
  const schema = await openSchema();
  const { statements, users, files } = scanRepository(root, undefined, schema);
  schema.close();
  const place = (file) => `${folder.get(basename(file)) ?? "?"}/${basename(file)}`;
  for (const file of missing) {
    const own = statements.filter((statement) => statement.file === file);
    const names = (lists) => [...new Set(lists.flatMap((list) => [...list]))].sort().join(" ") || "-";
    console.log(`${basename(file)}\t<folder>`);
    console.log(`#   writes   ${names(own.map(({ write }) => write))}`);
    console.log(`#   reads    ${names(own.map(({ read }) => read.keys()))}`);
    console.log(`#   used by  ${names([users.get(file).map(place)])}`);
    console.log(`#   loads    ${names([[...files.get(file).loads.keys()].map(place)])}`);
  }
}
process.exitCode = missing.length > 0 ? 1 : 0;
