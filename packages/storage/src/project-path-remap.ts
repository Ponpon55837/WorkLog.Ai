import { isMissingProjectRoot, type ProjectPathRemap } from "@work-intelligence/core";
import { canonicalizeProjectRoot } from "@work-intelligence/project-policy";

function isWindowsPath(value: string): boolean {
  return /^[A-Za-z]:[\\/]/.test(value) || /^\\\\/.test(value);
}

function normalizeSeparators(value: string): string {
  return value.replace(/\\/g, "/");
}

function trimTrailingSeparators(value: string): string {
  if (/^[A-Za-z]:[\\/]$/.test(value) || value === "/" || value === "\\") {
    return value;
  }
  return value.replace(/[\\/]+$/, "");
}

/** A placeholder's root is no folder, so a mapping of a folder above it moves nothing; one that names it does. */
export function remapPathPrefix(value: string, mapping: ProjectPathRemap): string {
  if (isMissingProjectRoot(value) && !isMissingProjectRoot(mapping.from)) return value;
  const source = trimTrailingSeparators(normalizeSeparators(mapping.from));
  const candidate = normalizeSeparators(value);
  const windowsSource = isWindowsPath(mapping.from);
  const comparableSource = windowsSource ? source.toLowerCase() : source;
  const comparableCandidate = windowsSource ? candidate.toLowerCase() : candidate;
  const sourcePrefix = source.endsWith("/") ? source : `${source}/`;
  const comparablePrefix = windowsSource ? sourcePrefix.toLowerCase() : sourcePrefix;

  if (comparableCandidate !== comparableSource && !comparableCandidate.startsWith(comparablePrefix)) {
    return value;
  }

  const suffix = comparableCandidate === comparableSource ? "" : candidate.slice(sourcePrefix.length);
  if (suffix.length === 0) {
    return mapping.to;
  }

  const targetIsWindows = isWindowsPath(mapping.to);
  const separator = targetIsWindows ? "\\" : "/";
  const target = trimTrailingSeparators(mapping.to);
  const convertedSuffix = targetIsWindows ? suffix.replace(/\//g, "\\") : suffix.replace(/\\/g, "/");
  const needsSeparator = !target.endsWith(separator);
  return `${target}${needsSeparator ? separator : ""}${convertedSuffix}`;
}

/** A root not absolute for this platform is kept as written: canonicalizing would resolve it against the cwd. */
export function storedProjectRoot(value: string, platform: NodeJS.Platform = process.platform): string {
  const absolute = platform === "win32" ? isWindowsPath(value) || value.startsWith("//") : value.startsWith("/");
  return absolute ? canonicalizeProjectRoot(value, platform) : value;
}
