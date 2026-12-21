import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locateFolder } from "../../packages/storage/src/checkout-location.js";
import {
  confirmedScope,
  gitScope,
  observeHead,
  type ConfirmedScope,
  type HeadObservation,
  type ObservedCommit,
} from "../../packages/storage/src/git-witness.js";

/** The scope of the confirmed checkout at `root`, made the only way one is made: from where `locate` finds a checkout. */
export function scopeOf(root: string): ConfirmedScope {
  const scope = confirmedScope(locateFolder(root));
  if (!scope) throw new Error(`${root} is not a checkout`);
  return scope;
}

/**
 * What `observeHead` shows of the checkout at `root`, whether or not the request would be confirmed to name it (a main
 * checkout with other worktrees is not): the read itself is what a test of it asks for, so the scope is made here.
 */
export function headOf(root: string): HeadObservation | undefined {
  const scope = gitScope(locateFolder(root));
  if (!scope) throw new Error(`${root} is not a checkout`);
  return observeHead(scope as ConfirmedScope);
}

/** A string a test hands where the product wants a commit a witnessed process printed. */
export const observed = (commit: string): ObservedCommit => commit as ObservedCommit;

/** What `git rev-parse --absolute-git-dir --show-toplevel --git-common-dir` prints for a checkout, for a fake runner. */
export function witnessText(gitDir: string, root: string, commonDir: string = gitDir): string {
  return `${gitDir}\n${root}\n${commonDir}\n`;
}

/**
 * A scope for a runner that answers instead of Git: a real folder with an (empty) `.git` folder whose config says it is
 * not bare, so `locate` finds a main checkout it can count (the only one), and the three lines a fake runner prints for
 * the witness.
 */
export function fakeScope(): { scope: ConfirmedScope; root: string; gitDir: string; witness: string } {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-fake-scope-")));
  mkdirSync(join(root, ".git"));
  writeFileSync(join(root, ".git", "config"), "[core]\n\tbare = false\n");
  const gitDir = join(root, ".git");
  return { scope: scopeOf(root), root, gitDir, witness: witnessText(gitDir, root) };
}
