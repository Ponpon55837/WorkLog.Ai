import { AGENT_ANSWER_CHARACTERS, itemWeight, serializedLength } from "@work-intelligence/core";
import type { AgentStore } from "@work-intelligence/storage";
import { displayText } from "./receipt-shape.js";

type MatchingProjects = ReturnType<AgentStore["matchingProjects"]>;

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
  lookup: (projectRoot: string) => MatchingProjects,
): number | undefined {
  return projectRoot && isUnregisteredAnswer(result) ? lookup(projectRoot).total : undefined;
}

/** A matching project as the refusal shows it: its name and folder are display text, `truncated` when one is cut. */
function shownProject({ name, rootPath, status }: MatchingProjects["items"][number]) {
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
 * The count is of every matching project that is not listed, whether the store or the answer had no room for it. It is
 * reserved before the projects are, so a list that would just fit without it may show one project fewer, and is given
 * only when some are left out. One pass over at most five projects.
 */
export function withMatchingProjects(
  result: unknown,
  projectRoot: string | undefined,
  lookup: (projectRoot: string) => MatchingProjects,
  server?: object,
): unknown {
  if (!projectRoot || !isUnregisteredAnswer(result)) return result;
  const { items, total } = lookup(projectRoot);
  if (total === 0) return result;
  const matching = items.map(shownProject);
  const answer = {
    ...result,
    ...(typeof result.reason === "string" ? { reason: result.reason + MATCHING_PROJECTS_REASON } : {}),
  };
  const frame = { ...answer, matchingProjects: [], matchingProjectsOmitted: total, server };
  let room = AGENT_ANSWER_CHARACTERS - serializedLength(frame);
  const cut = matching.findIndex((project) => (room -= itemWeight(project)) < 0);
  const matchingProjects = cut < 0 ? matching : matching.slice(0, cut);
  return {
    ...answer,
    ...(matchingProjects.length > 0 ? { matchingProjects } : {}),
    ...(total > matchingProjects.length ? { matchingProjectsOmitted: total - matchingProjects.length } : {}),
  };
}
