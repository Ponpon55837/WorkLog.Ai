import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { locateFolder } from "../../packages/storage/src/checkout-location.js";
import { gitScope, type GitScope } from "../../packages/storage/src/git-change-observation.js";

/** The scope of the checkout at `root`, made the only way one is made: from where `locate` finds a checkout. */
export function scopeOf(root: string): GitScope {
  const scope = gitScope(locateFolder(root));
  if (!scope) throw new Error(`${root} is not a checkout`);
  return scope;
}

/**
 * A scope for a runner that answers instead of Git: a real folder with an (empty) `.git` folder, so `locate` finds it,
 * and the git dir a fake runner prints for the witness.
 */
export function fakeScope(): { scope: GitScope; root: string; gitDir: string } {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-fake-scope-")));
  mkdirSync(join(root, ".git"));
  return { scope: scopeOf(root), root, gitDir: join(root, ".git") };
}
