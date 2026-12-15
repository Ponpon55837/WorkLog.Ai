import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "node:path";

/**
 * Whether the process was started from this module: realpath(argv[1]) = realpath(module) and the file stem is `stem`.
 * Comparing real paths is what Node does for `import.meta.main`; a string comparison of the two paths is false when the
 * checkout or a temp directory sits behind a symlink (/var on macOS), so the entry point silently does nothing and
 * exits 0. A bundle that inlines several entries shares one `import.meta.url`, so the stem tells them apart. `stem`
 * has no extension: the file is `doctor.js` built and `doctor.ts` under tsx. This is the one place that compares them.
 */
export function isEntry(moduleUrl: string, stem: string): boolean {
  const script = process.argv[1];
  if (!script) return false;
  try {
    const started = realpathSync(script);
    return parse(started).name === stem && started === realpathSync(fileURLToPath(moduleUrl));
  } catch {
    return false;
  }
}
