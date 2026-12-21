import {
  captureBaselineFingerprint,
  observeGitChangedFileChanges,
  type CapturedFingerprint,
  type GitObservedChanges,
  type ObservedCommit,
  type WorkIntelligenceStore,
} from "@work-intelligence/storage";

export type FinalizeInput = Parameters<WorkIntelligenceStore["finalizeSession"]>[0];

export async function observeFinalizeChangedFiles(
  store: WorkIntelligenceStore,
  input: FinalizeInput,
  baseCommit: ObservedCommit | undefined,
): Promise<GitObservedChanges | undefined> {
  try {
    const plan = store.prepareChangedFileObservation(input, { baseCommit });
    return plan ? await observeGitChangedFileChanges(plan) : undefined;
  } catch {
    return undefined;
  }
}

export async function captureFinalizeBaselineFingerprint(
  store: WorkIntelligenceStore,
  input: FinalizeInput,
): Promise<CapturedFingerprint | undefined> {
  try {
    const plan = store.prepareBaselineFingerprint(input);
    return plan ? await captureBaselineFingerprint(plan) : undefined;
  } catch {
    return undefined;
  }
}
