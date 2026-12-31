import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type {
  GrantedProject,
  MatchingProject,
  ProjectGrant,
  ProjectRecord,
  ProjectStatus,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { canonicalizeProjectRoot, matchRegisteredRoots } from "@work-intelligence/project-policy";
import { prepared } from "./prepared-statements.js";
import { runImmediateTransaction } from "./sqlite-transaction.js";
import { throughIndex } from "./database-schema.js";

export type ProjectRow = {
  id: string;
  name: string;
  root_path: string;
  status: ProjectStatus;
  created_at: string;
  updated_at: string;
  last_ingested_at: string | null;
  repository_url?: string | null;
};

type GrantedProjectRow = ProjectRow & { git_checkout_root: string | null; follow_worktrees: number };

const MATCHING_PROJECT_LIMIT = 5;

/** The columns of a `ProjectRecord`, named: a new column is read by who names it, and costs the others nothing. */
const PROJECT_COLUMNS = "id, name, root_path, status, created_at, updated_at, last_ingested_at, repository_url";
const GRANT_COLUMNS = "git_checkout_root, follow_worktrees";

export function toProject(row: ProjectRow): ProjectRecord {
  return {
    id: row.id,
    name: row.name,
    rootPath: row.root_path,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastIngestedAt: row.last_ingested_at ?? undefined,
    ...(row.repository_url ? { repositoryUrl: row.repository_url } : {}),
  };
}

function toGrantedProject(row: GrantedProjectRow): GrantedProject {
  return {
    project: toProject(row),
    grant: { checkoutRoot: row.git_checkout_root, followWorktrees: row.follow_worktrees === 1 },
  };
}

export interface ProjectUpdate {
  name?: string;
  status?: ProjectStatus;
  repositoryUrl?: string | null;
  /** The URL the person's form opened with, `null` for none. Without it nothing is compared. */
  expectedRepositoryUrl?: string | null;
}

/** The project's repository URL is not the one the form opened with any more; nothing was written. */
export class RepositoryUrlChangedError extends Error {
  public constructor(public readonly current: string | null) {
    super("project_repository_url_changed");
    this.name = "RepositoryUrlChangedError";
  }
}

function repositoryUrlAfter(existing: ProjectRecord, update: ProjectUpdate): string | undefined {
  if (update.repositoryUrl === undefined) return existing.repositoryUrl;
  const next = update.repositoryUrl?.trim() || undefined;
  const { expectedRepositoryUrl } = update;
  const seen = expectedRepositoryUrl === undefined || (expectedRepositoryUrl ?? undefined) === existing.repositoryUrl;
  // The one asked for is there already when the answer of this very write was lost.
  if (!seen && next !== existing.repositoryUrl) {
    throw new RepositoryUrlChangedError(existing.repositoryUrl ?? null);
  }
  return next;
}

export class ProjectRepository {
  public constructor(private readonly db: DatabaseSync) {}

  public getByRootPath(rootPath: string): ProjectRecord | undefined {
    const row = prepared(this.db, `SELECT ${PROJECT_COLUMNS} FROM projects WHERE root_path = ?`).get(
      canonicalizeProjectRoot(rootPath),
    ) as ProjectRow | undefined;
    return row ? toProject(row) : undefined;
  }

  /** The project at a root with its grants. */
  public readByRootPath(rootPath: string): GrantedProject | undefined {
    const row = prepared(this.db, `SELECT ${PROJECT_COLUMNS}, ${GRANT_COLUMNS} FROM projects WHERE root_path = ?`).get(
      canonicalizeProjectRoot(rootPath),
    ) as GrantedProjectRow | undefined;
    return row ? toGrantedProject(row) : undefined;
  }

  /** The projects registered at any of `rootPaths`, with their grants: one statement. */
  public readByRootPaths(rootPaths: readonly string[]): GrantedProject[] {
    const rows = this.db
      .prepare(
        `SELECT ${PROJECT_COLUMNS}, ${GRANT_COLUMNS} FROM projects WHERE root_path IN (SELECT value FROM json_each(?))`,
      )
      .all(JSON.stringify(rootPaths)) as GrantedProjectRow[];
    return rows.map(toGrantedProject);
  }

  /** Every registered root, from the index that keeps them apart. */
  public rootPaths(): string[] {
    const rows = prepared(this.db, "SELECT root_path FROM projects").all() as Array<{ root_path: string }>;
    return rows.map((row) => row.root_path);
  }

  public getById(projectId: string): ProjectRecord | undefined {
    const row = prepared(this.db, `SELECT ${PROJECT_COLUMNS} FROM projects WHERE id = ?`).get(projectId) as
      ProjectRow | undefined;
    return row ? toProject(row) : undefined;
  }

  public list(): ProjectRecord[] {
    const rows = this.db
      .prepare(`SELECT ${PROJECT_COLUMNS} FROM projects ORDER BY updated_at DESC, name ASC`)
      .all() as ProjectRow[];
    return rows.map(toProject);
  }

  /** Every project with its grants, in the order of `list`. */
  public listGranted(): GrantedProject[] {
    const rows = this.db
      .prepare(`SELECT ${PROJECT_COLUMNS}, ${GRANT_COLUMNS} FROM projects ORDER BY updated_at DESC, name ASC`)
      .all() as GrantedProjectRow[];
    return rows.map(toGrantedProject);
  }

  /** The tracked projects, in the order of `list`: one index-ordered range of idx_projects_status_updated. */
  public listTracked(): ProjectRecord[] {
    const rows = prepared(
      this.db,
      `SELECT ${PROJECT_COLUMNS}
         FROM ${throughIndex("idx_projects_status_updated", "p")} WHERE p.status = 'tracked'
         ORDER BY p.updated_at DESC, p.name ASC`,
    ).all() as ProjectRow[];
    return rows.map(toProject);
  }

  /**
   * The registered roots a path may fall under: one pass over the project rows, which the match reads whole anyway.
   * Through a status index it cost two seeks and a row lookup per project, 41 VM steps for two projects against 22,
   * and the statistics chose between the two (docs/architecture.md, "資料庫沒有規劃器統計").
   */
  public matching(projectRoot: string): MatchingProject[] {
    const rows = this.db
      .prepare(
        "SELECT p.name, p.root_path AS rootPath, p.status FROM projects p NOT INDEXED WHERE p.status IN ('tracked', 'paused')",
      )
      .all() as unknown as MatchingProject[];
    return matchRegisteredRoots(canonicalizeProjectRoot(projectRoot), rows, MATCHING_PROJECT_LIMIT);
  }

  /** `matching`, with `first` (the projects of the same repository as the path) ahead, within the same limit. */
  public matchingAfter(projectRoot: string, first: readonly MatchingProject[]): MatchingProject[] {
    const roots = new Set(first.map((project) => project.rootPath));
    const rest = this.matching(projectRoot).filter((project) => !roots.has(project.rootPath));
    return [...first, ...rest].slice(0, MATCHING_PROJECT_LIMIT);
  }

  public count(): number {
    const row = this.db.prepare("SELECT COUNT(*) AS count FROM projects").get() as { count: number };
    return row.count;
  }

  public add(name: string, rootPath: string): ProjectRecord {
    return runImmediateTransaction(this.db, () => this.insertIfMissing(name, rootPath));
  }

  public update(projectId: string, update: ProjectUpdate): ProjectRecord | undefined {
    return runImmediateTransaction(this.db, () => this.applyUpdate(projectId, update));
  }

  public updateRootPath(projectId: string, rootPath: string, updatedAt: string): ProjectRecord {
    this.db
      .prepare("UPDATE projects SET root_path = ?, updated_at = ? WHERE id = ?")
      .run(canonicalizeProjectRoot(rootPath), updatedAt, projectId);
    const updated = this.getById(projectId);
    if (!updated) {
      throw new Error("Project disappeared during a location update.");
    }
    return updated;
  }

  public updateGrant(project: ProjectRecord, grant: ProjectGrant, updatedAt: string): GrantedProject {
    this.db
      .prepare("UPDATE projects SET git_checkout_root = ?, follow_worktrees = ?, updated_at = ? WHERE id = ?")
      .run(grant.checkoutRoot, grant.followWorktrees ? 1 : 0, updatedAt, project.id);
    // Read back: a trigger ends the grant to follow when the checkout changes.
    const updated = this.readByRootPath(project.rootPath);
    if (!updated) throw new Error("Project disappeared during a Git source update.");
    return updated;
  }

  private insertIfMissing(name: string, rootPath: string): ProjectRecord {
    const canonicalRoot = canonicalizeProjectRoot(rootPath);
    const existing = this.getByRootPath(canonicalRoot);
    if (existing) {
      return existing;
    }

    const now = nowIso();
    const project: ProjectRecord = {
      id: randomUUID(),
      name: name.trim(),
      rootPath: canonicalRoot,
      status: "unregistered",
      createdAt: now,
      updatedAt: now,
    };

    this.db
      .prepare(
        `INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
         VALUES (@id, @name, @rootPath, @status, @createdAt, @updatedAt)`,
      )
      .run({
        id: project.id,
        name: project.name,
        rootPath: project.rootPath,
        status: project.status,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      });
    return project;
  }

  private applyUpdate(projectId: string, update: ProjectUpdate): ProjectRecord | undefined {
    const existing = this.getById(projectId);
    if (!existing) {
      return undefined;
    }

    const repositoryUrl = repositoryUrlAfter(existing, update);
    const next: ProjectRecord = {
      ...existing,
      name: update.name?.trim() || existing.name,
      status: update.status ?? existing.status,
      updatedAt: nowIso(),
    };
    delete next.repositoryUrl;
    if (repositoryUrl) {
      next.repositoryUrl = repositoryUrl;
    }

    this.db
      .prepare(
        `UPDATE projects
         SET name = @name, status = @status, repository_url = @repositoryUrl, updated_at = @updatedAt
         WHERE id = @id`,
      )
      .run({
        id: projectId,
        name: next.name,
        status: next.status,
        repositoryUrl: repositoryUrl ?? null,
        updatedAt: next.updatedAt,
      });
    return next;
  }
}
