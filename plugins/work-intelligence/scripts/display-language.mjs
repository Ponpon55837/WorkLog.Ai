/**
 * The language the user picked on screen, left in a small file for the outputs that have no screen (hook reminders,
 * report summaries). Node.js built-ins and desktop-integration.mjs only: the standalone package copies it.
 *
 *   file  = <config directory>/display-language.json, {"language":"zh-TW"|"en-US"}
 *   read  = a regular file of at most 1 KB with a valid value ? the value : nothing
 *   write = a temporary file then a rename, 0600, skipped when the value already reads; the last write wins
 */
import { randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  mkdirSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { Buffer } from "node:buffer";
import { configDirectory } from "./desktop-integration.mjs";

const FILE_NAME = "display-language.json";
const MAX_BYTES = 1024;

export function isDisplayLanguage(value) {
  return value === "zh-TW" || value === "en-US";
}

/** Opened without blocking, so a FIFO or a device in the file's place cannot hang the caller. */
export function readDisplayLanguage(environment = process.env) {
  let descriptor;
  try {
    descriptor = openSync(
      join(configDirectory(environment), FILE_NAME),
      constants.O_RDONLY | (constants.O_NONBLOCK ?? 0),
    );
    if (!fstatSync(descriptor).isFile()) return undefined;
    const bytes = Buffer.alloc(MAX_BYTES + 1);
    const length = readSync(descriptor, bytes, 0, bytes.length, 0);
    if (length > MAX_BYTES) return undefined;
    const language = JSON.parse(bytes.toString("utf8", 0, length))?.language;
    return isDisplayLanguage(language) ? language : undefined;
  } catch {
    return undefined;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

/** False when the value could not be stored; it never throws, so recording a language cannot fail its caller. */
export function writeDisplayLanguage(language, environment = process.env) {
  if (readDisplayLanguage(environment) === language) return true;
  let temporary;
  try {
    const directory = configDirectory(environment);
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    temporary = join(directory, `${FILE_NAME}.${randomUUID()}.tmp`);
    writeFileSync(temporary, `${JSON.stringify({ language })}\n`, { flag: "wx", mode: 0o600 });
    renameSync(temporary, join(directory, FILE_NAME));
    return true;
  } catch {
    try {
      if (temporary !== undefined) rmSync(temporary, { force: true });
    } catch {
      // The directory refuses the clean-up too; the failure is already the answer.
    }
    return false;
  }
}

/** What the machine's own locale says, for a user who has not opened a screen yet. */
export function systemLanguage() {
  return /^zh\b/i.test(Intl.DateTimeFormat().resolvedOptions().locale) ? "zh-TW" : "en-US";
}

/** The language of a process that has no request: what was picked on screen, else the system's. */
export function processLanguage(environment = process.env) {
  return readDisplayLanguage(environment) ?? systemLanguage();
}
