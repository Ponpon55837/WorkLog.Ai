// node squash-tree.mjs <a copy of this repository>: puts the squash into the copy's source and build, so that the
// product's own tests can be run against it (question G). It refuses this repository itself.
import { copyFileSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { ROOT, SQUASH_VERSION, squashed } from "./product.mjs";

const [tree] = process.argv.slice(2);
if (!tree || realpathSync(tree) === realpathSync(ROOT)) throw new Error("name a copy of the repository, not the repository");
for (const [folder, file, typed] of [["src", "schema-migrations.ts", true], ["dist", "schema-migrations.js", false]]) {
  const place = join(tree, "packages", "storage", folder);
  copyFileSync(fileURLToPath(new URL("./squash.mjs", import.meta.url)), join(place, "squash.mjs"));
  const source = readFileSync(join(place, file), "utf8");
  writeFileSync(join(place, file), squashed(source, SQUASH_VERSION, { from: "./squash.mjs", typed }));
}
