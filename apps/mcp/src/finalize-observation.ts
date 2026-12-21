import {
  captureBaselineFingerprint,
  observeGitChangedFileChanges,
  type BaselineFingerprint,
  type GitObservedChanges,
  type GitRunner,
  type ObservedCommit,
  type WorkIntelligenceStore,
} from "@work-intelligence/storage";

export type FinalizeInput = Parameters<WorkIntelligenceStore["finalizeSession"]>[0];

export async function observeFinalizeChangedFiles(
  store: WorkIntelligenceStore,
  input: FinalizeInput,
  baseCommit: ObservedCommit | undefined,
  runGit?: GitRunner,
): Promise<GitObservedChanges | undefined> {
  try {
    const plan = store.prepareChangedFileObservation(input, { baseCommit });
    return plan ? await observeGitChangedFileChanges(plan, { runGit }) : undefined;
  } catch {
    return undefined;
  }
}

export async function captureFinalizeBaselineFingerprint(
  store: WorkIntelligenceStore,
  input: FinalizeInput,
  runGit?: GitRunner,
): Promise<BaselineFingerprint | undefined> {
  try {
    const plan = store.prepareBaselineFingerprint(input);
    return plan ? await captureBaselineFingerprint(plan, { runGit }) : undefined;
  } catch {
    return undefined;
  }
}
