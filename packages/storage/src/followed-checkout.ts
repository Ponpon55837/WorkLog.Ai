import type { DatabaseSync } from "node:sqlite";
import type { RepositoryCheckouts } from "@work-intelligence/core";
import { canonicalizeProjectRoot, ProjectPolicyGate } from "@work-intelligence/project-policy";
import { checkoutAbove, real, repositoryOf } from "./checkout-location.js";
import { ProjectRepository } from "./project-repository.js";

/**
 * The other verified checkouts of the repository `rootPath` is one of, and Mem(ω): the projects registered at them.
 *
 *   V         = { canonical(v) : v ∈ Verified(G) \ { real(ω) } }       the names the disk gives
 *   Alias     = { r registered : r ∉ V ∧ canonical(real(r)) ∈ V }       a link, or a Windows 8.3 name (`RUNNER~1`)
 *   checkouts = V ∪ Alias      Mem(ω) = the projects at `checkouts`
 *
 * A root is kept as the user wrote it, which need not be the name the repository leads to. The aliases are among the
 * checkouts, so the decision taken again inside a write finds them by text and reads no file. Cost: one `realpath`
 * for each registered root, only for a folder that is not registered and is in a repository with other checkouts.
 */
export function repositoryProjects(projects: ProjectRepository, rootPath: string): RepositoryCheckouts {
  const verified = new Set(repositoryOf(rootPath)?.others.map((entry) => canonicalizeProjectRoot(entry)));
  if (verified.size === 0) return { checkouts: [], projects: [] };
  const aliases = projects.rootPaths().filter((root) => {
    if (verified.has(root)) return false;
    const named = real(root);
    return named !== undefined && verified.has(canonicalizeProjectRoot(named));
  });
  const checkouts = [...verified, ...aliases];
  return { checkouts, projects: projects.readByRootPaths(checkouts) };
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
