import { execFileSync } from "node:child_process";
import { conflictKey, valueConflicts } from "./ledger.mjs";

/**
 * @typedef {import("./ledger.mjs").Sequences} Sequences
 * @typedef {import("./work-gates.mjs").LedgerFile} LedgerFile
 * @typedef {{
 *   commits: Array<{ commit: string, parents: string[] }>,
 *   idOf: (spec: string) => string | null,
 *   idAt: (commit: string) => string | null,
 *   file: (id: string | null) => unknown,
 *   format: (id: string | null) => "unreadable" | "legacy" | "ledger" | "absent",
 * }} FileHistory
 */

// The versions of a ledger file that git holds (docs/testing.md, "讀取工作量"): what the history check
// (scripts/check-work-baseline.mjs) judges the head against, and what the write tools ask for the conflicts R2b finds
// (`ledgerConflicts`), so the two apply one function to one set of versions. The versions are the distinct blobs of the
// file over the commits `git rev-list --full-history` lists, read with one `git cat-file --batch`: O(D) blobs for D
// distinct versions.

/** How long one git command may take: a hung one is an error that names it, not a job that is cancelled without a log. */
const GIT_TIMEOUT_MS = 120_000;

/** Whether `error` is a git command that did not finish in time (`git` throws it; a caller that tolerates a failed command rethrows it). */
export const isGitTimeout = (/** @type {unknown} */ error) =>
  error instanceof Error && /** @type {NodeJS.ErrnoException} */ (error).code === "ETIMEDOUT";

/**
 * Runs `git` with `args` under the time limit; a command that does not finish throws an ETIMEDOUT error naming it.
 * @param {string} repo
 * @param {string[]} args
 * @param {import("node:child_process").ExecFileSyncOptions} options
 */
function runGit(repo, args, options) {
  try {
    return execFileSync("git", args, { cwd: repo, maxBuffer: 1024 * 1024 * 1024, timeout: GIT_TIMEOUT_MS, ...options });
  } catch (error) {
    if (!(error instanceof Error) || /** @type {NodeJS.ErrnoException} */ (error).code !== "ETIMEDOUT") throw error;
    throw Object.assign(new Error(`git ${args.join(" ")} in ${repo} did not finish within ${GIT_TIMEOUT_MS} ms`), {
      code: "ETIMEDOUT",
    });
  }
}

/**
 * Runs `git <args>` in `repo`; its output as text.
 * @param {string} repo
 * @param {string[]} args
 * @returns {string}
 */
export function git(repo, args) {
  return /** @type {string} */ (runGit(repo, args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }));
}

/** The output of `git <args>`, or undefined when git exits non-zero (asking for what is not there); a timeout throws. */
function gitOrNothing(/** @type {string} */ repo, /** @type {string[]} */ args) {
  try {
    return git(repo, args);
  } catch (error) {
    if (isGitTimeout(error)) throw error;
    return undefined;
  }
}

/** Runs `git <args>` with `lines` on its stdin; the output as a buffer. */
function gitWith(/** @type {string} */ repo, /** @type {string[]} */ args, /** @type {string[]} */ lines) {
  return /** @type {Buffer} */ (
    runGit(repo, args, { input: `${lines.join("\n")}\n`, stdio: ["pipe", "pipe", "pipe"] })
  );
}

/**
 * The blob id of each `<commit>:<path>` spec, null where the commit has no such file: one `cat-file --batch-check`.
 * @param {string} repo
 * @param {string[]} specs
 * @returns {Map<string, string | null>}
 */
function blobIds(repo, specs) {
  const lines = gitWith(repo, ["cat-file", "--batch-check"], specs).toString("utf8").split("\n");
  return new Map(
    specs.map((spec, index) => {
      const line = lines[index] ?? "";
      return [spec, /^[0-9a-f]{40,64} blob /.test(line) ? (line.split(" ")[0] ?? null) : null];
    }),
  );
}

/**
 * The text of each blob id: one `cat-file --batch`, each entry `<id> blob <size>\n<content>\n`.
 * @param {string} repo
 * @param {string[]} ids
 * @returns {Map<string, string>}
 */
function blobTexts(repo, ids) {
  const out = gitWith(repo, ["cat-file", "--batch"], ids);
  /** @type {Map<string, string>} */
  const texts = new Map();
  let at = 0;
  for (const id of ids) {
    const end = out.indexOf(10, at);
    const size = Number(out.toString("utf8", at, end).split(" ")[2]);
    texts.set(id, out.toString("utf8", end + 1, end + 1 + size));
    at = end + 1 + size + 1;
  }
  return texts;
}

/**
 * `text` parsed, or undefined where it is not JSON (a syntax error, a BOM).
 * @param {string} text
 * @returns {unknown}
 */
function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/**
 * Whether `repo` is a shallow clone: its ancestors are not all there.
 * @param {string} repo
 * @returns {boolean}
 */
export const isShallow = (repo) => git(repo, ["rev-parse", "--is-shallow-repository"]).trim() === "true";

/**
 * The history of one ledger file (a LEDGER_FILES entry) over the commits reachable from `tips`: `commits` as
 * `{ commit, parents }`, the blob of the file at each commit and parent (`idAt`), and per blob its parsed `file` and
 * its `format`: "unreadable" (not JSON), "legacy" (the format before the ledger) or "ledger". `extra` are more
 * `<commit>:<path>` specs to resolve (`idOf`), such as the head's own.
 * @param {string} repo
 * @param {LedgerFile} layout
 * @param {string[]} tips
 * @param {string[]} [extra]
 * @returns {FileHistory}
 */
export function fileHistory(repo, layout, tips, extra = []) {
  const { path } = layout;
  const commits =
    tips.length === 0
      ? []
      : git(repo, ["rev-list", "--full-history", "--parents", ...tips, "--", path])
          .split("\n")
          .filter(Boolean)
          .map((line) => {
            const [commit = "", ...parents] = line.split(" ");
            return { commit, parents };
          });
  const specs = [
    ...new Set([
      ...extra,
      ...commits.flatMap(({ commit, parents }) => [commit, ...parents].map((id) => `${id}:${path}`)),
    ]),
  ];
  /** @type {Map<string, string | null>} */
  const ids = specs.length > 0 ? blobIds(repo, specs) : new Map();
  const wanted = /** @type {string[]} */ ([...new Set([...ids.values()].filter(Boolean))]);
  const texts = wanted.length > 0 ? blobTexts(repo, wanted) : new Map();
  /** @type {Map<string, unknown>} */
  const files = new Map();
  /** @type {Map<string, "unreadable" | "legacy" | "ledger">} */
  const formats = new Map();
  for (const [id, text] of texts) {
    const file = parse(text);
    files.set(id, file);
    formats.set(id, file === undefined ? "unreadable" : layout.isLegacy(file) ? "legacy" : "ledger");
  }
  return {
    commits,
    idOf: (spec) => ids.get(spec) ?? null,
    idAt: (commit) => ids.get(`${commit}:${path}`) ?? null,
    file: (id) => (id === null ? undefined : files.get(id)),
    format: (id) => (id ? (formats.get(id) ?? "absent") : "absent"),
  };
}

/**
 * The earlier versions of the file in the ledger format, one per distinct blob, `{ label, sequences }` each.
 * @param {FileHistory} history
 * @param {LedgerFile} layout
 * @returns {Map<string, { label: string, sequences: Sequences }>}
 */
export function ledgerVersions(history, layout) {
  /** @type {Map<string, { label: string, sequences: Sequences }>} */
  const versions = new Map();
  for (const { commit } of history.commits) {
    const id = history.idAt(commit);
    if (id !== null && history.format(id) === "ledger" && !versions.has(id))
      versions.set(id, { label: commit.slice(0, 10), sequences: layout.sequences(history.file(id)) });
  }
  return versions;
}

/** Whether a merge is in progress in `repo`, and its other tip. */
function mergeHead(/** @type {string} */ repo) {
  return gitOrNothing(repo, ["rev-parse", "-q", "--verify", "MERGE_HEAD"])?.trim() || undefined;
}

/** Whether `repo` is a git repository (a work tree, not a bare directory of files). */
function inRepository(/** @type {string} */ repo) {
  return gitOrNothing(repo, ["rev-parse", "--git-dir"]) !== undefined;
}

/**
 * Why `repo`'s history cannot be judged, or undefined: a shallow clone lacks the ancestor versions. The write tools ask
 * this first, before they measure anything, so they stop at once instead of after a run of minutes.
 * @param {string} repo
 * @returns {string | undefined}
 */
export function historyProblem(repo) {
  return inRepository(repo) && isShallow(repo)
    ? "the clone is shallow, so the ancestor versions of the ledger are not there to judge; fetch the full history (git fetch --unshallow)"
    : undefined;
}

/**
 * The (sequence, measure) pairs whose value `headFile` (the file about to be written: a table in `layout`'s format)
 * leaves with events no later event covers (R2b, valueConflicts), against the versions of `repo`'s HEAD and, in a merge,
 * of MERGE_HEAD as well, as `conflictKey`s: the write tools append an event for each, whatever the band says. Outside a
 * git repository there is no history, so no conflict; a shallow clone fails (`historyProblem`), as the check does.
 * @param {string} repo
 * @param {LedgerFile} layout
 * @param {unknown} headFile
 * @returns {Set<string>}
 */
export function ledgerConflicts(repo, layout, headFile) {
  const problem = historyProblem(repo);
  if (problem) throw new Error(problem);
  if (!inRepository(repo)) return new Set();
  if (gitOrNothing(repo, ["rev-parse", "-q", "--verify", "HEAD"]) === undefined) return new Set();
  const tips = ["HEAD", ...[mergeHead(repo)].filter((tip) => tip !== undefined)];
  const versions = [...ledgerVersions(fileHistory(repo, layout, tips), layout).values()];
  return new Set(
    valueConflicts(versions, layout.sequences(headFile), layout.valid(headFile)).map(({ sequence, measure }) =>
      conflictKey(sequence, measure),
    ),
  );
}
