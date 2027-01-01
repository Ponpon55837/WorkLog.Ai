import { existsSync, promises as fsPromises, realpathSync } from "node:fs";
import { dirname, posix, resolve, win32 } from "node:path";
import type { GrantedProject, PolicyDecision, ProjectReader, RefusalCause } from "@work-intelligence/core";

export interface RegisteredRootCandidate {
  name: string;
  rootPath: string;
}

const PATH_SEPARATOR = /[\\/]/;

/** Lower-cased, without a trailing separator, so spellings that differ only in case or a final slash compare equal. */
function comparablePath(path: string): string {
  return path.toLowerCase().replace(/[\\/]+$/, "");
}

function pathIsInside(path: string, ancestor: string): boolean {
  return path.length > ancestor.length && path.startsWith(ancestor) && PATH_SEPARATOR.test(path[ancestor.length]!);
}

function segments(path: string): string[] {
  return path.split(PATH_SEPARATOR);
}

/**
 * How a registered root ties to an unmatched path, or undefined when nothing does: rank 0 the path is inside the root
 * (called from a subfolder), 1 the folder name or project name equals the path's folder name, 2 the root is inside
 * the path (called from a parent folder). Case is ignored; a filesystem root path matches by containment only.
 */
function rootMatch(path: string, candidate: RegisteredRootCandidate): { rank: number; distance: number } | undefined {
  const root = comparablePath(candidate.rootPath);
  const pathSegments = segments(path);
  const rootSegments = segments(root);
  const distance = Math.abs(pathSegments.length - rootSegments.length);
  if (root.length > 0 && pathIsInside(path, root)) return { rank: 0, distance };
  if (pathSegments.length < 2) return undefined;
  const folderName = pathSegments.at(-1);
  if (rootSegments.at(-1) === folderName || candidate.name.trim().toLowerCase() === folderName) {
    return { rank: 1, distance: 0 };
  }
  return pathIsInside(root, path) ? { rank: 2, distance } : undefined;
}

/**
 * The canonical form of a project root: the stored comparison key. On Windows the file system ignores case, so
 * the key is case-folded and is NOT the spelling the user typed; anything shown to a person must keep the original
 * spelling (the platform argument exists so both spellings can be unit-tested on any host). The form of a form is
 * itself, so white space, which a folder's name may end with, is taken off where a person's input is read and not here.
 */
export function canonicalizeProjectRoot(input: string, platform: NodeJS.Platform = process.platform): string {
  const pathApi = platform === "win32" ? win32 : posix;
  const normalized = pathApi.normalize(pathApi.resolve(input));
  const root = pathApi.parse(normalized).root;
  const withoutTrailingSeparator =
    normalized.length > root.length && normalized.endsWith(pathApi.sep) ? normalized.slice(0, -1) : normalized;
  return platform === "win32" ? withoutTrailingSeparator.toLowerCase() : withoutTrailingSeparator;
}

/**
 * p is in the project at r ⟺ the path from r to p neither goes up nor is absolute. On Windows it is absolute exactly
 * when p is on another drive or share. A path written with a drive is refused on every system, where elsewhere it would
 * be an odd name.
 */
export function isPathWithinProject(
  projectRoot: string,
  candidatePath: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  const pathApi = platform === "win32" ? win32 : posix;
  const root = pathApi.resolve(projectRoot);
  const path = pathApi.relative(root, pathApi.resolve(root, candidatePath));
  return path !== ".." && !/^\.\.[\\/]/.test(path) && !pathApi.isAbsolute(path) && !path.includes(":\\");
}

/**
 * Registered roots an unmatched project root may have meant (a moved folder, another computer, a typo in the parent
 * path, or a call from a subfolder), most likely first and at most `limit`, of `total`. One pass over the candidates; a
 * root is matched only by an equal folder or project name, or by containing or being inside the path, never by similarity.
 * Within a rank the nearest root comes first, then name and root order.
 */
export function matchRegisteredRoots<T extends RegisteredRootCandidate>(
  projectRoot: string,
  candidates: readonly T[],
  limit: number,
): { items: T[]; total: number } {
  const path = comparablePath(projectRoot);
  const matches: Array<{ candidate: T; rank: number; distance: number }> = [];
  for (const candidate of candidates) {
    const match = rootMatch(path, candidate);
    if (match) matches.push({ candidate, ...match });
  }
  const items = matches
    .sort(
      (left, right) =>
        left.rank - right.rank ||
        left.distance - right.distance ||
        left.candidate.name.localeCompare(right.candidate.name) ||
        left.candidate.rootPath.localeCompare(right.candidate.rootPath),
    )
    .slice(0, limit)
    .map((match) => match.candidate);
  return { items, total: matches.length };
}

/**
 * followed(p) ⟺ follow_worktrees(p) = 1 ∧ git_checkout_root(p) IS NULL: the one place a decision reads the follow grant.
 * A project that is a folder inside a checkout follows nothing.
 */
function followed({ grant }: GrantedProject): boolean {
  return grant.followWorktrees && grant.checkoutRoot === null;
}

export class ProjectPolicyGate {
  public constructor(private readonly reader: ProjectReader) {}

  public check(projectRoot: string): PolicyDecision {
    return this.checkCanonical(canonicalizeProjectRoot(projectRoot));
  }

  /**
   * `check` of a folder already canonical. It reads the reader and nothing else, so with a reader of the database it
   * can be asked inside a write transaction.
   */
  public checkCanonical(canonicalRoot: string): PolicyDecision {
    const found = this.reader.readProjectByRootPath(canonicalRoot);

    if (!found) return this.checkMember(canonicalRoot);
    return this.decide(canonicalRoot, found);
  }

  private decide(canonicalRoot: string, { project, grant }: GrantedProject): PolicyDecision {
    if (project.status !== "tracked") {
      return {
        allowed: false,
        project,
        projectStatus: project.status,
        canonicalRoot,
        reason: `Project recording is ${project.status}. No work data was read or stored.`,
      };
    }

    return {
      allowed: true,
      project,
      grant,
      projectStatus: project.status,
      canonicalRoot,
    };
  }

  /**
   * A folder that is not registered as it is written. Same(ω), the projects registered at the same folder by another
   * name of it, comes first:
   *
   *   |Same| = 1                     that project, as its own status says; ω stays the folder of the request
   *   |Same| ≥ 2                     refused, `ambiguous_checkout`
   *
   * Otherwise it is asked as a checkout of a repository with registered checkouts Mem(ω) and followers
   * Cl(ω) = { p ∈ Mem(ω) : followed(p) }:
   *
   *   |Cl| = 1                       the follower, as its own status says; ω stays the folder of the request
   *   |Cl| ≥ 2                       refused, `ambiguous_checkout`
   *   |Cl| = 0 ∧ ∃p ∈ Mem: not ignored   refused, `worktree_not_followed`
   *   otherwise                      not registered
   */
  private checkMember(canonicalRoot: string): PolicyDecision {
    const repository = this.reader.readRepositoryProjects?.(canonicalRoot);
    const same = repository?.same ?? [];
    const members = repository?.projects ?? [];
    const followers = members.filter(followed);
    const refused = (cause: RefusalCause, reason: string): PolicyDecision => ({
      allowed: false,
      projectStatus: "unregistered",
      canonicalRoot,
      reason,
      cause,
    });
    if (same.length === 1) {
      return { ...this.decide(canonicalRoot, same[0]!), registeredAs: same[0]!.project.rootPath };
    }
    if (same.length > 1) {
      return refused(
        "ambiguous_checkout",
        "Several projects are registered at this folder by other names of it. No work data was read or stored.",
      );
    }
    if (followers.length === 1) {
      return { ...this.decide(canonicalRoot, followers[0]!), member: repository!.checkouts };
    }
    if (followers.length > 1) {
      return refused(
        "ambiguous_checkout",
        "Several registered projects follow this repository's worktrees. No work data was read or stored.",
      );
    }
    if (members.some((member) => member.project.status !== "ignored")) {
      return refused(
        "worktree_not_followed",
        "This folder is a worktree of a registered project that does not follow its worktrees. No work data was read or stored.",
      );
    }
    return {
      allowed: false,
      projectStatus: "unregistered",
      canonicalRoot,
      reason: "Project is not registered. No work data was read or stored.",
    };
  }
}

export interface ProjectPathResolver {
  safePath(relativeOrAbsolutePath: string): string | undefined;
  safeExistingPath(relativeOrAbsolutePath: string): string | undefined;
}

export interface AsyncProjectPathResolver {
  safePath(relativeOrAbsolutePath: string): Promise<string | undefined>;
  safeExistingPath(relativeOrAbsolutePath: string): Promise<string | undefined>;
  safePaths(relativeOrAbsolutePaths: readonly string[]): Promise<Array<string | undefined>>;
  safeExistingPaths(relativeOrAbsolutePaths: readonly string[]): Promise<Array<string | undefined>>;
}

/**
 * Creates a path resolver for one operation. The tracked root is realpath
 * resolved once, while individual paths still resolve their existing parent
 * chain so symlinks cannot escape the policy boundary.
 */
export function createProjectPathResolver(projectRoot: string): ProjectPathResolver {
  const realRoot = existsSync(projectRoot)
    ? (() => {
        try {
          return realpathSync(projectRoot);
        } catch {
          return undefined;
        }
      })()
    : undefined;
  const safePathCache = new Map<string, string | undefined>();
  const safeExistingPathCache = new Map<string, string | undefined>();
  const cacheKeyFor = (relativeOrAbsolutePath: string): string => {
    const candidate = resolve(projectRoot, relativeOrAbsolutePath);
    return process.platform === "win32" ? candidate.toLowerCase() : candidate;
  };

  const resolveCandidate = (relativeOrAbsolutePath: string): string | undefined => {
    const cacheKey = cacheKeyFor(relativeOrAbsolutePath);
    if (safePathCache.has(cacheKey)) {
      return safePathCache.get(cacheKey);
    }

    if (!isPathWithinProject(projectRoot, relativeOrAbsolutePath)) {
      safePathCache.set(cacheKey, undefined);
      return undefined;
    }

    const candidate = resolve(projectRoot, relativeOrAbsolutePath);
    if (!realRoot) {
      // A not-yet-created project root cannot be realpath-checked. Callers
      // that read from disk must use safeExistingPath, which fails closed.
      safePathCache.set(cacheKey, candidate);
      return candidate;
    }

    try {
      // Lexical traversal checks do not protect against a symlink inside the
      // tracked project that points outside its root. Resolve the existing
      // part of the path before returning the lexical path used for metadata.
      let existingPath = candidate;
      while (!existsSync(existingPath)) {
        const parent = dirname(existingPath);
        if (parent === existingPath) {
          break;
        }
        existingPath = parent;
      }

      const realExistingPath = realpathSync(existingPath);
      const safeCandidate = isPathWithinProject(realRoot, realExistingPath) ? candidate : undefined;
      safePathCache.set(cacheKey, safeCandidate);
      return safeCandidate;
    } catch {
      // An unreadable existing path fails closed instead of bypassing the
      // symlink boundary check.
      safePathCache.set(cacheKey, undefined);
      return undefined;
    }
  };

  return {
    safePath(relativeOrAbsolutePath: string): string | undefined {
      return resolveCandidate(relativeOrAbsolutePath);
    },
    safeExistingPath(relativeOrAbsolutePath: string): string | undefined {
      const cacheKey = cacheKeyFor(relativeOrAbsolutePath);
      if (safeExistingPathCache.has(cacheKey)) {
        return safeExistingPathCache.get(cacheKey);
      }

      const candidate = resolveCandidate(relativeOrAbsolutePath);
      if (!candidate || !realRoot) {
        safeExistingPathCache.set(cacheKey, undefined);
        return undefined;
      }
      try {
        const realCandidate = realpathSync(candidate);
        const safeCandidate = isPathWithinProject(realRoot, realCandidate) ? realCandidate : undefined;
        safeExistingPathCache.set(cacheKey, safeCandidate);
        return safeCandidate;
      } catch {
        safeExistingPathCache.set(cacheKey, undefined);
        return undefined;
      }
    },
  };
}

/**
 * Async counterpart for operations that already use promise based filesystem
 * APIs. It resolves shared parent paths concurrently and keeps the same
 * fail-closed symlink boundary as the synchronous resolver. The batch methods
 * preserve input order so callers can map the result back without doing their
 * own path bookkeeping.
 */
export function createAsyncProjectPathResolver(projectRoot: string): AsyncProjectPathResolver {
  const realRootPromise = fsPromises.realpath(projectRoot).catch(() => undefined);
  const safePathCache = new Map<string, Promise<string | undefined>>();
  const safeExistingPathCache = new Map<string, Promise<string | undefined>>();
  const existingPathCache = new Map<string, Promise<string | undefined>>();
  const cacheKeyFor = (relativeOrAbsolutePath: string): string => {
    const candidate = resolve(projectRoot, relativeOrAbsolutePath);
    return process.platform === "win32" ? candidate.toLowerCase() : candidate;
  };

  const findExistingPath = (candidate: string): Promise<string | undefined> => {
    const key = process.platform === "win32" ? candidate.toLowerCase() : candidate;
    const cached = existingPathCache.get(key);
    if (cached) {
      return cached;
    }

    const pending = (async (): Promise<string | undefined> => {
      let current = candidate;
      while (true) {
        try {
          await fsPromises.lstat(current);
          return current;
        } catch (error) {
          const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
          if (code !== "ENOENT") {
            return undefined;
          }
          const parent = dirname(current);
          if (parent === current) {
            return undefined;
          }
          current = parent;
        }
      }
    })();
    existingPathCache.set(key, pending);
    return pending;
  };

  const resolveCandidate = (relativeOrAbsolutePath: string): Promise<string | undefined> => {
    const cacheKey = cacheKeyFor(relativeOrAbsolutePath);
    const cached = safePathCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const pending = (async (): Promise<string | undefined> => {
      if (!isPathWithinProject(projectRoot, relativeOrAbsolutePath)) {
        return undefined;
      }

      const candidate = resolve(projectRoot, relativeOrAbsolutePath);
      const realRoot = await realRootPromise;
      if (!realRoot) {
        return candidate;
      }

      const existingPath = await findExistingPath(candidate);
      if (!existingPath) {
        return undefined;
      }
      try {
        const realExistingPath = await fsPromises.realpath(existingPath);
        return isPathWithinProject(realRoot, realExistingPath) ? candidate : undefined;
      } catch {
        return undefined;
      }
    })();
    safePathCache.set(cacheKey, pending);
    return pending;
  };

  const resolveExistingCandidate = (relativeOrAbsolutePath: string): Promise<string | undefined> => {
    const cacheKey = cacheKeyFor(relativeOrAbsolutePath);
    const cached = safeExistingPathCache.get(cacheKey);
    if (cached) {
      return cached;
    }

    const pending = (async (): Promise<string | undefined> => {
      const candidate = await resolveCandidate(relativeOrAbsolutePath);
      const realRoot = await realRootPromise;
      if (!candidate || !realRoot) {
        return undefined;
      }
      try {
        const realCandidate = await fsPromises.realpath(candidate);
        return isPathWithinProject(realRoot, realCandidate) ? realCandidate : undefined;
      } catch {
        return undefined;
      }
    })();
    safeExistingPathCache.set(cacheKey, pending);
    return pending;
  };

  return {
    safePath: resolveCandidate,
    safeExistingPath: resolveExistingCandidate,
    safePaths: (relativeOrAbsolutePaths) => Promise.all(relativeOrAbsolutePaths.map(resolveCandidate)),
    safeExistingPaths: (relativeOrAbsolutePaths) => Promise.all(relativeOrAbsolutePaths.map(resolveExistingCandidate)),
  };
}

export async function safeProjectPaths(
  projectRoot: string,
  relativeOrAbsolutePaths: readonly string[],
): Promise<Array<string | undefined>> {
  return createAsyncProjectPathResolver(projectRoot).safePaths(relativeOrAbsolutePaths);
}

export async function safeExistingProjectPaths(
  projectRoot: string,
  relativeOrAbsolutePaths: readonly string[],
): Promise<Array<string | undefined>> {
  return createAsyncProjectPathResolver(projectRoot).safeExistingPaths(relativeOrAbsolutePaths);
}

export function safeProjectPath(projectRoot: string, relativeOrAbsolutePath: string): string | undefined {
  return createProjectPathResolver(projectRoot).safePath(relativeOrAbsolutePath);
}

export function projectParentPath(projectRoot: string): string {
  return dirname(canonicalizeProjectRoot(projectRoot));
}
