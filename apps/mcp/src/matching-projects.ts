import { AGENT_ANSWER_CHARACTERS, itemWeight, serializedLength } from "@work-intelligence/core";
import type { WorkIntelligenceStore } from "@work-intelligence/storage";
import { displayText } from "./receipt-shape.js";

type MatchingProject = ReturnType<WorkIntelligenceStore["matchingProjects"]>[number];

const MATCHING_PROJECTS_REASON =
  " matchingProjects lists registered projects whose folder or name matches this path, or that contain it or sit " +
  "inside it: ask the user whether one is meant. Never switch to one yourself.";

function isUnregisteredAnswer(value: unknown): value is Record<string, unknown> {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    (value as { projectStatus?: unknown }).projectStatus === "unregistered"
  );
}

/** How many registered projects match the folder of an unregistered answer; undefined when the answer is not one. */
export function matchingProjectCount(
  result: unknown,
  projectRoot: string | undefined,
  lookup: (projectRoot: string) => MatchingProject[],
): number | undefined {
  return projectRoot && isUnregisteredAnswer(result) ? lookup(projectRoot).length : undefined;
}

/** A matching project as the refusal shows it: its name and folder are display text, `truncated` when one is cut. */
function shownProject({ name, rootPath, status }: MatchingProject) {
  const shownName = displayText(name);
  const shownRoot = displayText(rootPath);
  return {
    name: shownName.text,
    rootPath: shownRoot.text,
    status,
    ...(shownName.truncated || shownRoot.truncated ? { truncated: true as const } : {}),
  };
}

/**
 * An unregistered folder's answer with the registered projects that match it: the longest prefix of them that keeps the
 * answer, with the `server` status the dispatcher may still append and the `matchingProjectsOmitted` count, within B.
 * The count is reserved before the projects are, so a list that would just fit without it may show one project fewer;
 * it is given only when some are left out. One pass over at most five projects.
 */
export function withMatchingProjects(
  result: unknown,
  projectRoot: string | undefined,
  lookup: (projectRoot: string) => MatchingProject[],
  server?: object,
): unknown {
  if (!projectRoot || !isUnregisteredAnswer(result)) return result;
  const matching = lookup(projectRoot).map(shownProject);
  if (matching.length === 0) return result;
  const answer = {
    ...result,
    ...(typeof result.reason === "string" ? { reason: result.reason + MATCHING_PROJECTS_REASON } : {}),
  };
  const frame = { ...answer, matchingProjects: [], matchingProjectsOmitted: matching.length, server };
  let room = AGENT_ANSWER_CHARACTERS - serializedLength(frame);
  const cut = matching.findIndex((project) => (room -= itemWeight(project)) < 0);
  const matchingProjects = cut < 0 ? matching : matching.slice(0, cut);
  return {
    ...answer,
    ...(matchingProjects.length > 0 ? { matchingProjects } : {}),
    ...(cut < 0 ? {} : { matchingProjectsOmitted: matching.length - cut }),
  };
}
