import type { DatabaseSync } from "node:sqlite";
import type { ProjectRecord, RepositoryCheckouts } from "@work-intelligence/core";
import { canonicalizeProjectRoot, ProjectPolicyGate } from "@work-intelligence/project-policy";
import { checkoutAbove, real, repositoryOf } from "./checkout-location.js";
import { ProjectRepository } from "./project-repository.js";

/**
 * What the folder ω = `rootPath`, not registered as it is written, belongs to. A root is kept as the user wrote it, and
 * a folder has other names: a link, or a Windows 8.3 name (`RUNNER~1`). One folder is one project:
 *
 *   name(r)   = canonical(real(r))                                      the name the disk gives
 *   Same(ω)   = { r registered : r ≠ ω ∧ name(r) = name(ω) }            the project of ω itself; the rest is not asked
 *   V         = { canonical(v) : v ∈ Verified(G) \ { real(ω) } }        the other checkouts of its repository
 *   checkouts = V ∪ { r registered : name(r) ∈ V }      Mem(ω) = the projects at `checkouts`
 *
 * The names found go with the decision, so the one taken again inside a write finds them by text and reads no file.
 * Cost: one `realpath` for each registered root, and only for a folder whose text is not registered.
 */
export function repositoryProjects(projects: ProjectRepository, rootPath: string): RepositoryCheckouts {
  const folder = nameOf(rootPath);
  if (folder === undefined) return { same: [], checkouts: [], projects: [] };
  const registered = projects.rootPaths().map((root) => ({ root, name: nameOf(root) }));
  const same = registered.filter(({ root, name }) => name === folder && root !== rootPath);
  if (same.length > 0) {
    return { same: projects.readByRootPaths(same.map(({ root }) => root)), checkouts: [], projects: [] };
  }
  const verified = new Set(repositoryOf(rootPath)?.others.map((entry) => canonicalizeProjectRoot(entry)));
  if (verified.size === 0) return { same: [], checkouts: [], projects: [] };
  const named = registered.filter(({ name }) => name !== undefined && verified.has(name)).map(({ root }) => root);
  const checkouts = [...new Set([...verified, ...named])];
  return { same: [], checkouts, projects: projects.readByRootPaths(checkouts) };
}

/**
 * The project already added for `folder`: the one registered as the folder is written, else one registered by another
 * name of it (`name` above). A folder added twice by earlier versions gives its tracked project, else the first listed.
 * Cost: one `realpath` for each project, and only for a folder whose text is not registered.
 */
export function projectAtFolder<T extends Pick<ProjectRecord, "rootPath" | "status">>(
  projects: readonly T[],
  folder: string,
): T | undefined {
  const root = canonicalizeProjectRoot(folder);
  const written = projects.find((project) => project.rootPath === root);
  if (written) return written;
  const name = nameOf(root);
  if (name === undefined) return undefined;
  const same = projects.filter((project) => nameOf(project.rootPath) === name);
  return same.find((project) => project.status === "tracked") ?? same[0];
}

/** The name the disk gives a folder, as a registered root is written; undefined while it cannot be resolved. */
function nameOf(folder: string): string | undefined {
  const named = real(folder);
  return named === undefined ? undefined : canonicalizeProjectRoot(named);
}

/**
 * For the reminder hook: the checkout `folder` is in, when that checkout is a member that the gate gives to a tracked
 * project. The decision is the gate's own; a registered folder is already found by its root.
 */
export function followedCheckout(db: DatabaseSync, folder: string): string | undefined {
  const checkout = checkoutAbove(folder);
  if (checkout === undefined) return undefined;
  const projects = new ProjectRepository(db);
  const decision = new ProjectPolicyGate({
    readProjectByRootPath: (root) => projects.readByRootPath(root),
    readRepositoryProjects: (root) => repositoryProjects(projects, root),
  }).check(checkout);
  return decision.allowed && decision.member ? checkout : undefined;
}
