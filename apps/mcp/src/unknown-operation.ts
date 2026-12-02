import { boundedEditDistance } from "@work-intelligence/shared";
import { TOOL_CONTRACT_RESOURCE_URI } from "./agent-resources.js";

export interface ServedOperation {
  name: string;
  dispatcherName: string;
}

export type UnknownOperationBody =
  | { code: "UNKNOWN_OPERATION"; error: string; dispatcher: string }
  | { code: "UNKNOWN_OPERATION"; error: string; suggestions?: string[]; index: string };

const MAX_EDIT_DISTANCE = 3;
const MAX_SUGGESTIONS = 3;
const MIN_SHARED_TOKENS = 2;
const MIN_SHARED_TOKEN_SHARE = 0.5;
const MAX_ECHOED_NAME_LENGTH = 64;
const ECHOABLE_NAME = /^[A-Za-z0-9_-]+$/;

/** @internal test-only. Up to three names from `candidates` that look like what the caller meant, nearest first. */
export function suggestOperations(name: string, candidates: readonly string[]): string[] {
  const near = candidates
    .map((candidate) => ({ candidate, distance: boundedEditDistance(name, candidate, MAX_EDIT_DISTANCE) }))
    .filter((entry) => entry.distance <= MAX_EDIT_DISTANCE)
    .sort((left, right) => left.distance - right.distance);
  if (near.length > 0) return near.slice(0, MAX_SUGGESTIONS).map((entry) => entry.candidate);

  const wanted = operationTokens(name);
  return candidates
    .map((candidate) => ({
      candidate,
      shared: [...operationTokens(candidate)].filter((token) => wanted.has(token)).length,
      distance: boundedEditDistance(name, candidate, Number.MAX_SAFE_INTEGER),
    }))
    .filter(
      (entry) =>
        entry.shared > 0 && (entry.shared >= MIN_SHARED_TOKENS || entry.shared >= wanted.size * MIN_SHARED_TOKEN_SHARE),
    )
    .sort((left, right) => right.shared - left.shared || left.distance - right.distance)
    .slice(0, MAX_SUGGESTIONS)
    .map((entry) => entry.candidate);
}

export function servedElsewhere(operation: ServedOperation): UnknownOperationBody {
  return {
    code: "UNKNOWN_OPERATION",
    error: `${operation.name} is served by ${operation.dispatcherName}; call that dispatcher.`,
    dispatcher: operation.dispatcherName,
  };
}

/** Answers a name this dispatcher does not serve without echoing anything but a short, plain identifier. */
export function describeUnknownOperation(
  name: string,
  dispatcherName: string,
  operations: readonly ServedOperation[],
): UnknownOperationBody {
  const echoable = name.length <= MAX_ECHOED_NAME_LENGTH && ECHOABLE_NAME.test(name);
  const suggestions = echoable
    ? suggestOperations(
        name,
        operations
          .filter((operation) => operation.dispatcherName === dispatcherName)
          .map((operation) => operation.name),
      )
    : [];
  if (echoable && suggestions.length === 0) {
    const elsewhere = nearestElsewhere(name, dispatcherName, operations);
    if (elsewhere) return servedElsewhere(elsewhere);
  }
  return {
    code: "UNKNOWN_OPERATION",
    error: echoable ? `Unknown operation "${name}" for ${dispatcherName}.` : `Unknown operation for ${dispatcherName}.`,
    ...(suggestions.length > 0 ? { suggestions } : {}),
    index: TOOL_CONTRACT_RESOURCE_URI,
  };
}

function nearestElsewhere(
  name: string,
  dispatcherName: string,
  operations: readonly ServedOperation[],
): ServedOperation | undefined {
  let best: { operation: ServedOperation; distance: number } | undefined;
  for (const operation of operations) {
    if (operation.dispatcherName === dispatcherName) continue;
    const distance = boundedEditDistance(name, operation.name, MAX_EDIT_DISTANCE);
    if (distance <= MAX_EDIT_DISTANCE && (!best || distance < best.distance)) best = { operation, distance };
  }
  return best?.operation;
}

function operationTokens(name: string): Set<string> {
  return new Set(name.split("_").filter((token) => token !== "" && token !== "work"));
}
