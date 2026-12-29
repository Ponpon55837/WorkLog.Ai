import { isMissingProjectRoot, type ProjectPathRemap } from "@work-intelligence/core";
import { canonicalizeProjectRoot } from "@work-intelligence/project-policy";

export interface ProjectRoot {
  id: string;
  rootPath: string;
}

interface ProjectRootMoves {
  moves: ProjectRoot[];
  collision?: { roots: [string, string]; target: string };
}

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

/**
 * Each root through the mappings in order, compared in the stored form on both sides, so a later mapping finds what an
 * earlier one produced however either is written. A collision is a moved root that ends where another project is.
 */
export function projectRootMoves(
  projects: readonly ProjectRoot[],
  mappings: readonly ProjectPathRemap[],
  platform: NodeJS.Platform = process.platform,
): ProjectRootMoves {
  const steps = mappings.map(({ from, to }) => ({ from: storedProjectRoot(from, platform), to }));
  const moveRoot = (root: string, step: ProjectPathRemap): string => {
    const stored = storedProjectRoot(root, platform);
    const moved = remapPathPrefix(stored, step);
    return moved === stored ? root : storedProjectRoot(moved, platform);
  };
  const ends = projects.map(({ id, rootPath }) => ({ id, from: rootPath, rootPath: steps.reduce(moveRoot, rootPath) }));
  const moved = ends.filter((end) => end.rootPath !== end.from);
  const holders = new Map(
    ends.filter((end) => end.rootPath === end.from).map(({ from }) => [storedProjectRoot(from, platform), from]),
  );
  for (const { from, rootPath } of moved) {
    const holder = holders.get(rootPath);
    if (holder !== undefined) return { moves: [], collision: { roots: [holder, from], target: rootPath } };
    holders.set(rootPath, from);
  }
  return { moves: moved.map(({ id, rootPath }) => ({ id, rootPath })) };
}

/**
 * Repaired(r) ⟺ storedProjectRoot(r) ≠ r and no other project holds it: merging two projects is not a safe automatic
 * repair, and a root of another platform is its own stored form.
 */
export function projectRootRepairs(
  projects: readonly ProjectRoot[],
  platform: NodeJS.Platform = process.platform,
): ProjectRoot[] {
  const taken = new Set(projects.map((project) => project.rootPath));
  return projects.flatMap((project) => {
    const rootPath = storedProjectRoot(project.rootPath, platform);
    if (taken.has(rootPath)) return [];
    taken.add(rootPath);
    return [{ id: project.id, rootPath }];
  });
}
