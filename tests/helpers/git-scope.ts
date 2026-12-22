import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locate, type Standing } from "../../packages/storage/src/checkout-location.js";
import type {
  BaselineFingerprint,
  BaselineFingerprintPlan,
  CapturedFingerprint,
} from "../../packages/storage/src/baseline-fingerprint.js";
import type { GitObservedChanges } from "../../packages/storage/src/git-change-observation.js";
import type { CommitResolution } from "../../packages/storage/src/git-facts.js";
import { stampOf, type Held, type Stamped } from "../../packages/storage/src/observation-stamp.js";
import type { SeenHead, WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import {
  confirmedScope,
  gitScope,
  observeHead,
  type ConfirmedScope,
  type HeadObservation,
  type ObservedCommit,
} from "../../packages/storage/src/git-witness.js";

/** Where a request that names `folder` stands, made the only way one is made: `locate`. */
export const standingOf = (folder: string): Standing => locate({ canonicalRoot: folder });

/** The plan of a baseline fingerprint of `paths` in the confirmed checkout `scope`, which is also where the paths are based. */
export const fingerprintPlan = (scope: ConfirmedScope, paths: string[]): BaselineFingerprintPlan => ({
  scope,
  root: scope.start,
  identity: "0".repeat(64),
  paths,
});

/** The scope of the confirmed checkout at `root`, made the only way one is made: from where `locate` finds a checkout. */
export function scopeOf(root: string): ConfirmedScope {
  const scope = confirmedScope(standingOf(root));
  if (!scope) throw new Error(`${root} is not a checkout`);
  return scope;
}

/**
 * What `observeHead` shows of the checkout at `root`, whether or not the request would be confirmed to name it (a main
 * checkout with other worktrees is not): the read itself is what a test of it asks for, so the scope is made here.
 */
export function headOf(root: string): HeadObservation | undefined {
  const scope = gitScope(standingOf(root));
  if (!scope) throw new Error(`${root} is not a checkout`);
  return observeHead(scope as ConfirmedScope);
}

/** A string a test hands where the product wants a commit a witnessed process printed (`observeHead` prints it in lower case). */
export const observed = (commit: string): ObservedCommit => commit.toLowerCase() as ObservedCommit;

/** What a witnessed read of HEAD in checkout `checkout` shows, for a test that hands the product an observation. */
export const observedHead = (commit: string | undefined, checkout = "main", branch?: string): HeadObservation =>
  ({
    checkout,
    ...(commit === undefined ? {} : { commitSha: commit }),
    ...(branch === undefined ? {} : { branch }),
  }) as HeadObservation;

/** `observation` as a write transaction would have held it, for a test of what is done with a held one. */
export const held = <T>(observation: T): Held<T> => observation as Held<T>;

/** The commit a resolution names, whether the request gave the id or Git listed it. */
export function namedCommit(
  resolution: CommitResolution,
): { ok: true; commitSha: string } | Extract<CommitResolution, { ok: false }> {
  if (!resolution.ok) return resolution;
  return { ok: true, commitSha: resolution.commit.given ?? resolution.commit.listed.listed };
}

/** The changed files a witnessed read gave, for a test that hands the product an observation. */
export const observedChanges = (value: Pick<GitObservedChanges, "base" | "changes">): GitObservedChanges =>
  value as GitObservedChanges;

/** A fingerprint a witnessed read captured, for a test that hands the product one. */
export const capturedFingerprint = (value: BaselineFingerprint): CapturedFingerprint => value as CapturedFingerprint;

/** `observation` as one read for the project at `projectRoot`, whose row says now what it said when Git was read. */
export function readFor<T extends object>(
  store: WorkIntelligenceStore,
  projectRoot: string,
  observation: T,
): T & Stamped {
  const found = store.readProjectByRootPath(projectRoot);
  if (!found) throw new Error(`${projectRoot} is not a project`);
  return { ...observation, stamp: stampOf(found.project, found.grant) };
}

/** `head` as the store would remember it from a read of `folder` now: with the stamp of the project and the identity of the checkout. */
export function seenFor(
  store: WorkIntelligenceStore,
  projectRoot: string,
  head: HeadObservation,
  folder = projectRoot,
): SeenHead {
  const seen = store.observeHeadAt(folder);
  if (!seen) throw new Error(`${folder} shows no HEAD to the project`);
  return { ...readFor(store, projectRoot, head), place: seen.place };
}

/**
 * What `git rev-parse --absolute-git-dir --show-toplevel --git-common-dir --show-prefix` prints for a checkout, for a fake
 * runner (the prefix is empty where the request names the checkout itself).
 */
export function witnessText(gitDir: string, root: string, commonDir: string = gitDir, prefix = ""): string {
  return `${gitDir}\n${root}\n${commonDir}\n${prefix}\n`;
}

/**
 * A scope for a runner that answers instead of Git: a real folder with an (empty) `.git` folder whose config says it is
 * not bare, so `locate` finds a main checkout it can count (the only one), and the four lines a fake runner prints for
 * the witness.
 */
export function fakeScope(): { scope: ConfirmedScope; root: string; gitDir: string; witness: string } {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-fake-scope-")));
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git", "config"), "[core]\n\tbare = false\n");
  const gitDir = join(root, ".git");
  return { scope: scopeOf(root), root, gitDir, witness: witnessText(gitDir, root) };
}
