import {
  captureBaselineFingerprint,
  observeGitChangedFileChanges,
  type CapturedFingerprint,
  type GitObservedChanges,
  type SeenHead,
  type AgentStore,
} from "@work-intelligence/storage";

export type FinalizeInput = Parameters<AgentStore["finalizeSession"]>[0];

export async function observeFinalizeChangedFiles(
  store: AgentStore,
  input: FinalizeInput,
  base: SeenHead | undefined,
): Promise<GitObservedChanges | undefined> {
  try {
    const plan = store.prepareChangedFileObservation(input, { base });
    return plan ? await observeGitChangedFileChanges(plan) : undefined;
  } catch {
    return undefined;
  }
}

export async function captureFinalizeBaselineFingerprint(
  store: AgentStore,
  input: FinalizeInput,
): Promise<CapturedFingerprint | undefined> {
  try {
    const plan = store.prepareBaselineFingerprint(input);
    return plan ? await captureBaselineFingerprint(plan) : undefined;
  } catch {
    return undefined;
  }
}
