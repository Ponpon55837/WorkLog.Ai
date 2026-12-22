import type { DatabaseSync } from "node:sqlite";
import type { GrantedProject } from "@work-intelligence/core";
import { canonicalizeProjectRoot, ProjectPolicyGate } from "@work-intelligence/project-policy";
import { checkoutAbove, isCheckoutOf, repositoryOf } from "./checkout-location.js";
import { ProjectRepository } from "./project-repository.js";

/** Mem(ω): the projects registered at another checkout of the repository that `rootPath` is a checkout of. */
export function repositoryProjects(projects: ProjectRepository, rootPath: string): GrantedProject[] {
  const repository = repositoryOf(rootPath);
  if (!repository?.others.length) return [];
  return projects
    .readByRootPaths(repository.others.map((entry) => canonicalizeProjectRoot(entry)))
    .filter(({ project }) => isCheckoutOf(project.rootPath, repository.commonDir));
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
