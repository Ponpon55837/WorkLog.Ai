import type { DatabaseSync } from "node:sqlite";
import { isAbsolute } from "node:path";
import type { ProjectGitSource, ProjectRecord } from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { canonicalizeProjectRoot } from "@work-intelligence/project-policy";
import { ownsGitDir, standIn, type Standing } from "./checkout-location.js";
import { gitScope, witnessGit } from "./git-witness.js";
import type { GrantedProject, ProjectGrant, ProjectRepository } from "./project-repository.js";
import { runImmediateTransaction } from "./sqlite-transaction.js";

/*
 * The one writer of the two grants a user gives a project (#706 A4), and what the user is shown of them.
 *
 *   git_checkout_root = C   P is inside a checkout that is not its own, and Git may be read there for P:
 *                           kind(C) ≠ ⊥ ∧ inside(S) ∧ witness(P, C)           S = posix(relative(real(C), real(P)))
 *   follow_worktrees  = 1   the linked worktrees of P's own checkout record into P: git_checkout_root IS NULL ∧ proven(P)
 *   proven(P) ⟺ witness(P, P) ∧ ownsGitDir(P)
 *
 * The files and the one Git process are read before the write transaction; the transaction only checks that the row at
 * the root they were read for is still this project (and, for the second grant, that the first is still absent), so it
 * holds no lock while Git runs. A grant is not a fact: every observation checks it again, so one that has stopped
 * holding stores nothing. Ending a grant checks nothing: it must work when the folder is gone.
 * Cost: a grant is one witness process and two reads of the row; a listing opens a few small files for each tracked
 * project and starts no process.
 */
export type ProjectGitSourceErrorCode =
  | "project_not_found"
  | "git_source_not_checkout"
  | "git_source_not_containing"
  | "git_source_not_witnessed"
  | "follow_requires_own_checkout"
  | "conflict";

export class ProjectGitSourceError extends Error {
  public constructor(public readonly code: ProjectGitSourceErrorCode) {
    super(code);
    this.name = "ProjectGitSourceError";
  }
}

export type ProjectWithGitSource = ProjectRecord & { gitSource: ProjectGitSource };

/**
 * What the files say of a project's Git source now, with no process: `granted` means that the checkout and the folder
 * in it were found, not that Git was asked. Nothing is read of a project that is not tracked, so it has no `state`.
 */
function gitSourceOf({ project, grant }: GrantedProject): ProjectGitSource {
  const { checkoutRoot, followWorktrees } = grant;
  const granted = checkoutRoot === null ? {} : { checkoutRoot };
  if (project.status !== "tracked") return { ...granted, followWorktrees };
  const { checkout, subtree } = standIn(project.rootPath, checkoutRoot ?? project.rootPath);
  // An unread config (an empty `.git` folder has none) is a folder Git takes for no repository.
  const stands = checkout.kind !== undefined && checkout.objectIdLength !== undefined && subtree !== undefined;
  if (checkoutRoot === null) return { state: stands ? "own" : "none", followWorktrees };
  return stands
    ? { state: "granted", ...granted, subtree, followWorktrees }
    : { state: "invalid", ...granted, followWorktrees };
}

async function isWitnessed(standing: Standing): Promise<boolean> {
  const scope = gitScope(standing);
  return scope !== undefined && (await witnessGit(scope)) !== undefined;
}

export class ProjectGitSourceService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly projects: ProjectRepository,
  ) {}

  public list(): ProjectWithGitSource[] {
    return this.projects.listGranted().map((entry) => ({ ...entry.project, gitSource: gitSourceOf(entry) }));
  }

  public async setCheckoutRoot(projectId: string, checkoutRoot: string | null): Promise<ProjectWithGitSource> {
    const { rootPath } = this.read(projectId);
    if (checkoutRoot === null) return this.write(projectId, rootPath, { checkoutRoot: null });
    if (!isAbsolute(checkoutRoot)) throw new ProjectGitSourceError("git_source_not_checkout");
    const canonical = canonicalizeProjectRoot(checkoutRoot);
    const standing = standIn(rootPath, canonical);
    if (standing.checkout.kind === undefined) throw new ProjectGitSourceError("git_source_not_checkout");
    // "" is the project's own folder, which needs no grant.
    if (!standing.subtree) throw new ProjectGitSourceError("git_source_not_containing");
    if (!(await isWitnessed(standing))) throw new ProjectGitSourceError("git_source_not_witnessed");
    return this.write(projectId, rootPath, { checkoutRoot: canonical });
  }

  public async setFollowWorktrees(projectId: string, followWorktrees: boolean): Promise<ProjectWithGitSource> {
    const { rootPath } = this.read(projectId);
    if (!followWorktrees) return this.write(projectId, rootPath, { followWorktrees });
    const standing = standIn(rootPath, rootPath);
    if (this.projects.readByRootPath(rootPath)?.grant.checkoutRoot !== null || !ownsGitDir(standing.checkout)) {
      throw new ProjectGitSourceError("follow_requires_own_checkout");
    }
    if (!(await isWitnessed(standing))) throw new ProjectGitSourceError("follow_requires_own_checkout");
    return this.write(projectId, rootPath, { followWorktrees });
  }

  private read(projectId: string): ProjectRecord {
    const project = this.projects.getById(projectId);
    if (!project) throw new ProjectGitSourceError("project_not_found");
    return project;
  }

  /** Writes one grant to the project while it is still at the root the grant was checked for. */
  private write(
    projectId: string,
    rootPath: string,
    change: Pick<ProjectGrant, "checkoutRoot"> | Pick<ProjectGrant, "followWorktrees">,
  ): ProjectWithGitSource {
    const granted = runImmediateTransaction(this.db, () => {
      const current = this.projects.readByRootPath(rootPath);
      if (current?.project.id !== projectId) throw new ProjectGitSourceError("conflict");
      if ("followWorktrees" in change && change.followWorktrees && current.grant.checkoutRoot !== null) {
        throw new ProjectGitSourceError("conflict");
      }
      const next = { ...current.grant, ...change };
      if (next.checkoutRoot === current.grant.checkoutRoot && next.followWorktrees === current.grant.followWorktrees) {
        return current;
      }
      return this.projects.updateGrant(current.project, next, nowIso());
    });
    return { ...granted.project, gitSource: gitSourceOf(granted) };
  }
}
