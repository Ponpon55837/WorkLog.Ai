import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const SUPPORT = /^tests\/(?:helpers|fixtures)\//;

/**
 * The files of tests/helpers and tests/fixtures that `files` import or name with `new URL(...)` (a config's setup
 * files), directly or through one another, and that the base ref does not have. They are copied there along with the
 * test. A file the base has is left as it is and not read: what it imports is there too.
 */
export function supportFiles(files, root, baseRoot) {
  const found = new Set();
  const queue = [...files];
  for (const file of queue) {
    const source = readFileSync(join(root, file), "utf8");
    for (const [, specifier] of source.matchAll(/(?:from |new URL\()"(\.[^"]+)"/g)) {
      const path = join(dirname(file), specifier).replaceAll("\\", "/").replace(/\.js$/, ".ts");
      if (!SUPPORT.test(path) || found.has(path)) continue;
      if (!existsSync(join(root, path)) || existsSync(join(baseRoot, path))) continue;
      found.add(path);
      queue.push(path);
    }
  }
  return [...found];
}
