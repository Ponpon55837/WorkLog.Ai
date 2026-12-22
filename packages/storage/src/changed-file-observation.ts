import type { ChangedFileChange, ChangedFileProvenance, FinalizeSessionInput } from "@work-intelligence/core";
import { createProjectPathResolver } from "@work-intelligence/project-policy";
import type { GitObservedChanges } from "./git-change-observation.js";
import type { ConfirmedScope, ObservedCommit } from "./git-witness.js";
import {
  changedFileIdentity,
  changedFilePathsFromChanges,
  excludeBaselineChangedFileChanges,
  excludeBaselineChangedFiles,
  isCommitSha,
  normalizeChangedFileChanges,
  normalizeChangedFiles,
} from "./session-record-codecs.js";

export type ChangedFileObservationPlan = {
  scope: ConfirmedScope;
  /** ω: the base of the paths (`scope` says where Git reads). */
  root: string;
  paths: string[];
  baseCommit?: ObservedCommit;
};

type ChangedFileList = { files: string[]; provenance: ChangedFileProvenance[] };

export type ObservedChangedFileChangesApplication = {
  files: ChangedFileList;
  changes: ChangedFileChange[];
  applied: ChangedFileChange[];
  base: string;
};

export function planChangedFileObservation(
  scope: ConfirmedScope,
  root: string,
  input: FinalizeSessionInput,
  baseCommit: ObservedCommit | undefined,
): ChangedFileObservationPlan | undefined {
  try {
    const rootPath = root;
    const pathResolver = createProjectPathResolver(rootPath);
    const baseline = new Set(
      normalizeChangedFiles(rootPath, input.baselineChangedFiles, undefined, pathResolver).files.map(
        changedFileIdentity,
      ),
    );
    const supplied = excludeBaselineChangedFileChanges(
      normalizeChangedFileChanges(rootPath, input.changedFileChanges, pathResolver),
      baseline,
    );
    const covered = new Set(changedFilePathsFromChanges(supplied).map(changedFileIdentity));
    const files = excludeBaselineChangedFiles(
      normalizeChangedFiles(
        rootPath,
        [...(input.changedFiles ?? []), ...changedFilePathsFromChanges(supplied)],
        input.changedFilesProvenance,
        pathResolver,
      ),
      baseline,
    ).files;
    const paths = files.filter((file) => !covered.has(changedFileIdentity(file)));
    if (paths.length === 0) return undefined;
    return {
      scope,
      root,
      paths,
      ...(baseCommit && isCommitSha(baseCommit) ? { baseCommit } : {}),
    };
  } catch {
    return undefined;
  }
}

/** An Agent's own entries always win; observed data is re-normalized because it crossed a process boundary. */
export function applyObservedChangedFileChanges(
  projectRoot: string,
  files: ChangedFileList,
  changes: ChangedFileChange[],
  baselineIdentities: Set<string>,
  excludedIdentities: Set<string>,
  observed: GitObservedChanges | undefined,
): ObservedChangedFileChangesApplication | undefined {
  if (!observed || observed.changes.length === 0) return undefined;
  const pathResolver = createProjectPathResolver(projectRoot);
  let candidates: ChangedFileChange[];
  try {
    candidates = excludeBaselineChangedFileChanges(
      normalizeChangedFileChanges(projectRoot, observed.changes, pathResolver),
      baselineIdentities,
    );
  } catch {
    return undefined;
  }

  const known = new Set(files.files.map(changedFileIdentity));
  const covered = new Set(changedFilePathsFromChanges(changes).map(changedFileIdentity));
  const applied: ChangedFileChange[] = [];
  for (const candidate of candidates) {
    const pathIdentity = changedFileIdentity(candidate.path);
    const previousIdentity = candidate.previousPath ? changedFileIdentity(candidate.previousPath) : undefined;
    if (!known.has(pathIdentity) || covered.has(pathIdentity)) continue;
    if (previousIdentity && covered.has(previousIdentity)) continue;
    covered.add(pathIdentity);
    if (previousIdentity) covered.add(previousIdentity);
    applied.push(candidate);
  }
  if (applied.length === 0) return undefined;

  const extraPaths = applied.flatMap((change) =>
    change.previousPath && !known.has(changedFileIdentity(change.previousPath)) ? [change.previousPath] : [],
  );
  const nextFiles =
    extraPaths.length > 0
      ? excludeBaselineChangedFiles(
          normalizeChangedFiles(projectRoot, [...files.files, ...extraPaths], files.provenance, pathResolver),
          excludedIdentities,
        )
      : files;
  return { files: nextFiles, changes: [...changes, ...applied], applied, base: observed.base };
}

export function observedChangedFileChangesNote(application: ObservedChangedFileChangesApplication): {
  summary: string;
  details: Record<string, unknown>;
} {
  const base = application.base === "HEAD" ? "HEAD" : application.base.slice(0, 12);
  return {
    summary: `變更狀態取自 MCP 伺服器觀察 Git（相對於 ${base}）：${application.applied.length} 個路徑（Agent 未回報）。`,
    details: {
      field: "changedFileChanges",
      source: "server_observed_git",
      base: application.base,
      paths: application.applied.map((change) => change.path),
    },
  };
}
