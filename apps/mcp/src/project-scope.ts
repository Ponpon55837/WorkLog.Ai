export interface ScopeProject {
  id: string;
  name: string;
  rootPath: string;
}

export type ProjectFields = { projectId: string; projectName?: string };
type WithoutProjectFields<T> = Omit<T, "projectId" | "projectName">;

export function scopeProject(project: ScopeProject): ScopeProject {
  return { id: project.id, name: project.name, rootPath: project.rootPath };
}

export function withoutProjectFields<T extends ProjectFields>(item: T): WithoutProjectFields<T> {
  const { projectId: _projectId, projectName: _projectName, ...rest } = item;
  return rest;
}
