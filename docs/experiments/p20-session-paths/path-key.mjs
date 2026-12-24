/*
 * Reference path keys for P2-4. Pure string functions: no file system, no platform branch, `..` is never resolved.
 * `pathExact` keeps the spelling (case, normalisation form, surrounding spaces, `:12`, `#L3`); `pathKey` folds it.
 */
import { createHash } from "node:crypto";

/** Separators unified, `//` collapsed (a leading `//` is kept), leading `./` and trailing `/` removed. O(n). */
function clean(raw) {
  let value = String(raw).toWellFormed().replace(/\\/g, "/");
  const unc = value.startsWith("//");
  value = value.replace(/\/{2,}/g, "/");
  if (unc) value = `/${value}`;
  let start = 0;
  while (value.startsWith("./", start)) start += 2;
  let end = value.length;
  const floor = unc ? start + 2 : value.startsWith("/", start) ? start + 1 : start;
  while (end > floor && value.charCodeAt(end - 1) === 47) end -= 1;
  return value.slice(start, end);
}

function fold(text) {
  return text.normalize("NFC").toLowerCase().normalize("NFC");
}

/** With `root`, the project-root prefix is removed segment by segment, each segment compared by its key. */
export function pathExact(raw, root) {
  const value = clean(raw);
  const prefix = root ? clean(root).split("/") : [];
  if (prefix.at(-1) === "") prefix.pop();
  if (prefix.length === 0) return value;
  const segments = value.split("/");
  const inside = prefix.length <= segments.length && prefix.every((part, at) => fold(part) === fold(segments[at]));
  return inside ? clean(segments.slice(prefix.length).join("/")) : value;
}

export function pathKey(raw, root) {
  return fold(pathExact(raw, root));
}

/** The directory of an exact path or of a key: `.` for a bare name, the leading `/` or `//` for a top-level one. */
export function directoryKey(key) {
  const at = key.lastIndexOf("/");
  if (at < 0) return ".";
  if (at === 0) return "/";
  if (at === 1 && key.startsWith("//")) return "//";
  return key.slice(0, at);
}

/** First 6 bytes of SHA-256(project_id ‖ 0x00 ‖ UTF-8(text)), big endian. */
export function h48(projectId, text) {
  return createHash("sha256").update(`${projectId}\0${text.toWellFormed()}`, "utf8").digest().readUIntBE(0, 6);
}
