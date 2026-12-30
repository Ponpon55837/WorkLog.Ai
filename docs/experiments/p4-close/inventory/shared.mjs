import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, URL } from "node:url";

export const ROOT = fileURLToPath(new URL("../../../..", import.meta.url));
const folders = [];
/** A new folder, gone with `removeWorkspaces`. */
export function workspace() {
  folders.push(mkdtempSync(join(tmpdir(), "wi-inventory-")));
  return folders.at(-1);
}
export const removeWorkspaces = () =>
  folders.splice(0).forEach((folder) => rmSync(folder, { recursive: true, force: true }));
