import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A new empty folder under the temporary directory, by its real path. The temporary directory of macOS is behind a link
 * (/var), and a stack frame, `import.meta.url` or a child process names the real one. The lint refuses a test that makes
 * such a folder itself.
 */
export const makeTemporaryDirectory = (prefix: string, parent: string = tmpdir()): string =>
  realpathSync.native(mkdtempSync(join(parent, prefix)));
