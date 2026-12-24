import type { DisplayLanguage } from "../../../../plugins/work-intelligence/scripts/display-language.mjs";
import fs from "node:fs";
import path from "node:path";
import { isSupportedDatabasePath } from "../settings/schema.js";
import { RUNTIME_TEXT, localized, type LocalizedText } from "./runtime-text.js";

export const DESKTOP_SETTINGS_POINTER_FILE_NAME = "desktop-settings-path";

export const DATABASE_ENVIRONMENT_VARIABLE = "WORK_INTELLIGENCE_DB";

const MAX_POINTER_BYTES = 4096;
const MAX_SETTINGS_BYTES = 64 * 1024;

export type DesktopDatabaseResolution =
  | { readonly kind: "none" }
  | { readonly kind: "ok"; readonly databasePath: string }
  | { readonly kind: "invalid"; readonly reason: string };

export interface DesktopDatabaseDeps {
  readonly platform: NodeJS.Platform;
  readonly uid: number | undefined;
  lstat(file: string): fs.Stats;
  readFile(file: string): Buffer;
}

const NODE_DEPS: DesktopDatabaseDeps = {
  platform: process.platform,
  uid: typeof process.getuid === "function" ? process.getuid() : undefined,
  lstat: (file) => fs.lstatSync(file),
  readFile: (file) => fs.readFileSync(file),
};

function isMissing(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

export function isUsablePath(value: string, platform: NodeJS.Platform): boolean {
  if (!isSupportedDatabasePath(value, platform)) return false;
  const api = platform === "win32" ? path.win32 : path.posix;
  return api.normalize(value) === value;
}

function unsafeFile(stats: fs.Stats, deps: DesktopDatabaseDeps): LocalizedText | undefined {
  if (stats.isSymbolicLink()) return localized("fileIsSymlink");
  if (!stats.isFile()) return localized("fileNotRegular");
  if (deps.platform === "win32") return undefined;
  if (deps.uid !== undefined && stats.uid !== deps.uid) return localized("fileOtherUser");
  if ((stats.mode & 0o002) !== 0) return localized("fileWorldWritable");
  return undefined;
}

function readSmallFile(file: string, limit: number, deps: DesktopDatabaseDeps): Buffer | LocalizedText {
  const stats = deps.lstat(file);
  const unsafe = unsafeFile(stats, deps);
  if (unsafe) return unsafe;
  if (stats.size > limit) return localized("fileTooLarge");
  return deps.readFile(file);
}

export function databaseFromSettingsText(
  text: string,
  platform: NodeJS.Platform,
  language: DisplayLanguage,
): DesktopDatabaseResolution {
  const invalid = (reason: LocalizedText): DesktopDatabaseResolution => ({ kind: "invalid", reason: reason(language) });
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    return invalid(localized("settingsNotJson"));
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return invalid(localized("settingsNotObject"));
  }
  const settings = raw as { configVersion?: unknown; desired?: { databasePath?: unknown } | null };
  if (settings.configVersion !== 1) return invalid(localized("settingsVersion"));
  const databasePath = settings.desired?.databasePath;
  if (typeof databasePath !== "string" || !isUsablePath(databasePath, platform)) {
    return invalid(localized("settingsDatabasePath"));
  }
  return { kind: "ok", databasePath };
}

export function resolveDesktopDatabase(
  launcherRoot: string,
  language: DisplayLanguage,
  deps: DesktopDatabaseDeps = NODE_DEPS,
): DesktopDatabaseResolution {
  const invalid = (reason: string): DesktopDatabaseResolution => ({ kind: "invalid", reason });
  const pointerFile = path.join(launcherRoot, DESKTOP_SETTINGS_POINTER_FILE_NAME);
  let settingsFile: string;
  try {
    const pointer = readSmallFile(pointerFile, MAX_POINTER_BYTES, deps);
    if (typeof pointer === "function") return invalid(RUNTIME_TEXT.pointerFileProblem[language](pointer(language)));
    settingsFile = pointer
      .toString("utf8")
      .replace(/^\uFEFF/, "")
      .trim();
  } catch (error) {
    return isMissing(error) ? { kind: "none" } : invalid(RUNTIME_TEXT.pointerFileUnreadable[language]());
  }
  if (!isUsablePath(settingsFile, deps.platform)) {
    return invalid(RUNTIME_TEXT.pointerFileContent[language]());
  }
  try {
    const settings = readSmallFile(settingsFile, MAX_SETTINGS_BYTES, deps);
    if (typeof settings === "function") return invalid(RUNTIME_TEXT.settingsFileProblem[language](settings(language)));
    return databaseFromSettingsText(settings.toString("utf8"), deps.platform, language);
  } catch (error) {
    return isMissing(error) ? { kind: "none" } : invalid(RUNTIME_TEXT.settingsFileUnreadable[language]());
  }
}
