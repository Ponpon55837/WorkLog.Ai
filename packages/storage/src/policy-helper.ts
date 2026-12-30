import type {
  PolicyDecision,
  PolicyStatus,
  ProjectIdSkippedResult,
  ProjectReader,
  ProjectRecord,
  Refused,
  SkippedResult,
} from "@work-intelligence/core";
import type { ProjectPolicyGate } from "@work-intelligence/project-policy";

const NOT_REGISTERED: PolicyDecision = {
  allowed: false,
  projectStatus: "unregistered",
  canonicalRoot: "",
  reason: "Project is not registered.",
};

type Refusing = Pick<PolicyDecision, "projectStatus" | "reason" | "cause">;

export type Refusal<Identity> = Identity &
  Refused & { outcome: "skipped"; projectStatus: PolicyStatus; reason: string };

export interface ProjectByIdReader extends ProjectReader {
  getProjectById(projectId: string): ProjectRecord | undefined;
}

export function checkTrackedProjectByRoot(gate: ProjectPolicyGate, projectRoot: string): PolicyDecision {
  return gate.check(projectRoot);
}

/** Id and folder are two reads: a folder that is another project's by the second one says nothing of the one asked for. */
export function checkTrackedProjectById(
  gate: ProjectPolicyGate,
  reader: ProjectByIdReader,
  projectId: string,
): PolicyDecision {
  const project = reader.getProjectById(projectId);
  return project ? checkTrackedProject(gate, project) : NOT_REGISTERED;
}

/** `checkTrackedProjectById` of a project the caller's snapshot has read. */
export function checkTrackedProject(gate: ProjectPolicyGate, project: ProjectRecord): PolicyDecision {
  const decision = gate.check(project.rootPath);
  return !decision.project || decision.project.id === project.id ? decision : NOT_REGISTERED;
}

/**
 * The one place a `skipped` answer is made: every such type carries the brand of `Refused`, so an object written by hand
 * does not compile. `identity` names what was asked for, `fallback` is the reason when the decision gives none, and a
 * `cause` of the decision is passed on. A refusal that is not the gate's (a void Session) hands in its own status and
 * reason as the decision.
 */
export function refusal<const Identity extends object>(
  decision: Refusing | undefined,
  identity: Identity,
  fallback = "Project recording is not enabled.",
): Refusal<Identity> {
  return {
    outcome: "skipped",
    ...identity,
    projectStatus: decision?.projectStatus ?? "unregistered",
    reason: decision?.reason ?? fallback,
    ...(decision?.cause && { cause: decision.cause }),
  } as Refusal<Identity>;
}

export function skippedByRoot(decision: PolicyDecision): SkippedResult {
  return refusal(decision, { projectRoot: decision.canonicalRoot });
}

export function skippedByProjectId(projectId: string, decision?: PolicyDecision): ProjectIdSkippedResult {
  return refusal(decision, { projectId });
}

/**
 * The project as an answer to a request by folder shows it: `rootPath` is the folder the request named, which for a
 * followed worktree, or another name of the folder, is not the registered root. A copy for the answer only: matching
 * still reads the registered one.
 */
export function projectAsAsked(project: ProjectRecord, decision: Pick<PolicyDecision, "canonicalRoot">): ProjectRecord {
  return { ...project, rootPath: decision.canonicalRoot };
}

/** @internal test-only */
export function trackedProject(decision: PolicyDecision | undefined): ProjectRecord | undefined {
  return decision?.allowed ? decision.project : undefined;
}
