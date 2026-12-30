import { globSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Not `new URL(…, import.meta.url)`: Vite rewrites that into an asset address.
const webSource = resolve(dirname(fileURLToPath(import.meta.url)), "../../apps/web/src");

/**
 * The text of the web app's files that match, keyed by their path under `apps/web/src`. Read from disk on purpose:
 * a `?raw` import of a source file is counted by coverage as that file, with no statements, which reads as 100%.
 */
export function webSourceText(patterns: string | string[]): Record<string, string> {
  return Object.fromEntries(
    [patterns]
      .flat()
      .flatMap((pattern) => globSync(pattern, { cwd: webSource }))
      .map((file) => file.replaceAll("\\", "/"))
      .sort()
      .map((file) => [file, readFileSync(resolve(webSource, file), "utf8")]),
  );
}
