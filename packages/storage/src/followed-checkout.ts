import type { DatabaseSync } from "node:sqlite";
import type { RepositoryCheckouts } from "@work-intelligence/core";
import { canonicalizeProjectRoot, ProjectPolicyGate } from "@work-intelligence/project-policy";
import { checkoutAbove, repositoryOf } from "./checkout-location.js";
import { ProjectRepository } from "./project-repository.js";

/** The other verified checkouts of the repository `rootPath` is one of, and Mem(ω): the projects registered at them. */
export function repositoryProjects(projects: ProjectRepository, rootPath: string): RepositoryCheckouts {
  const checkouts = repositoryOf(rootPath)?.others.map((entry) => canonicalizeProjectRoot(entry)) ?? [];
  return { checkouts, projects: checkouts.length > 0 ? projects.readByRootPaths(checkouts) : [] };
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
