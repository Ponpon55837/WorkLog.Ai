import {
  captureBaselineFingerprint,
  observeGitChangedFileChanges,
  type CapturedFingerprint,
  type GitObservedChanges,
  type HeadObservation,
  type WorkIntelligenceStore,
} from "@work-intelligence/storage";

export type FinalizeInput = Parameters<WorkIntelligenceStore["finalizeSession"]>[0];

export async function observeFinalizeChangedFiles(
  store: WorkIntelligenceStore,
  input: FinalizeInput,
  base: HeadObservation | undefined,
): Promise<GitObservedChanges | undefined> {
  try {
    const plan = store.prepareChangedFileObservation(input, { base });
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
