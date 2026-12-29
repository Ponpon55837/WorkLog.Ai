import type { ProjectRecord } from "@work-intelligence/core";

/** Projects in the order they were added: the server's own order moves whenever work comes in. */
export function inAddedOrder<Project extends Pick<ProjectRecord, "createdAt">>(
  projects: readonly Project[],
): Project[] {
  return [...projects].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}
