import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const made: string[] = [];

/**
 * A new empty folder under the temporary directory, by its real path, which goes when the test file ends. The temporary
 * directory of macOS is behind a link (/var), and a stack frame, `import.meta.url` or a child process names the real
 * one. The lint refuses a test that makes such a folder itself.
 */
export function makeTemporaryDirectory(prefix: string, parent: string = tmpdir()): string {
  const directory = realpathSync.native(mkdtempSync(join(parent, prefix)));
  made.push(directory);
  return directory;
}

/**
 * Removes what the tests of this file made and did not remove themselves. Windows refuses a folder that is still in
 * use; there it stays, as the Linux run is the one that names the file or the process that holds it.
 */
export function removeTemporaryDirectories(): void {
  for (const directory of made.splice(0)) {
    try {
      rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (error) {
      if (process.platform !== "win32") throw error;
    }
  }
}
