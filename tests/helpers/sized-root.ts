import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";

/** Longer than any runner's own temporary folder, so every platform pads up to it. */
const JSON_LENGTH = 100;

/**
 * A new project folder whose path takes the same room in an answer on every machine: the platforms' temporary folders
 * differ by up to a hundred characters, which decides what still fits in an answer that a test fills to its budget.
 * `parent` is what the test removes.
 */
export function sizedRoot(prefix: string): { parent: string; root: string } {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  const room = JSON_LENGTH - JSON.stringify(`${parent}${sep}`).length;
  if (room < 1) throw new Error(`The temporary folder is too long for a ${JSON_LENGTH}-character root: ${parent}`);
  const root = join(parent, "r".repeat(room));
  mkdirSync(root);
  return { parent, root };
}
