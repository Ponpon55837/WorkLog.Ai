import type { ChildProcess } from "node:child_process";

/*
 * The one place a test stands in for Git (#706 A3 r5). The product starts a Git process in two places, both in
 * `packages/storage/src/git-witness.ts`, so a test that wants Git to answer something else mocks `node:child_process`
 * and answers there; it cannot hand the product an executor. Use it as
 *
 *   vi.mock("node:child_process", async (importOriginal) => (await import("../helpers/git-spawn.js")).withGitSpawn(await importOriginal()));
 *
 * Only a process the product starts is seen (its argv starts with `--literal-pathspecs`); a test's own `git init` and
 * the like pass through to the real one. `gitSpawn.answer` decides each such process; with no answer it runs for real.
 */

export type GitSpawnCall = {
  /** The whole argv, after `git`. */
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
  readonly sync: boolean;
  readonly timeout: number | undefined;
  readonly maxBuffer: number | undefined;
};

/** What a fake process gives: its output, a failure (a thrown error, or `fail` with what it printed first), or nothing (it runs for real). */
export type GitSpawnAnswer = string | Error | { fail: true; stdout?: string; overflow?: boolean } | undefined;

export const gitSpawn = {
  calls: [] as GitSpawnCall[],
  answer: undefined as ((call: GitSpawnCall) => GitSpawnAnswer) | undefined,
  /** Runs after a process was answered or started, before its result is given back: where a test swaps a `.git`. */
  after: undefined as ((call: GitSpawnCall) => void) | undefined,
  reset(): void {
    gitSpawn.calls.length = 0;
    gitSpawn.answer = undefined;
    gitSpawn.after = undefined;
  },
};

const BASE_LENGTH = 5;

/** The witness: the process that discovers the repository (`rev-parse --absolute-git-dir …` right after `-C <ω>`). */
export const isWitnessCall = (call: GitSpawnCall): boolean =>
  call.args[BASE_LENGTH] === "-C" &&
  call.args[BASE_LENGTH + 2] === "rev-parse" &&
  call.args[BASE_LENGTH + 3] === "--absolute-git-dir";

/** The witness that reads HEAD: it asks for the commit and the name after its four lines. */
export const isHeadCall = (call: GitSpawnCall): boolean => isWitnessCall(call) && call.args.includes("HEAD^{commit}");

/** A process pinned to a repository: `--git-dir=` right after `-C <T>`. The subcommand follows the pin. */
export const isPinnedCall = (call: GitSpawnCall): boolean =>
  call.args[BASE_LENGTH + 2]?.startsWith("--git-dir=") === true;

/** The subcommand of a pinned process, or `witness`. */
export const subcommandOf = (call: GitSpawnCall): string =>
  isWitnessCall(call) ? "witness" : isPinnedCall(call) ? (call.args[BASE_LENGTH + 4] ?? "?") : "?";

type Options = { env?: NodeJS.ProcessEnv; timeout?: number; maxBuffer?: number };

const productCall = (file: unknown, args: unknown): args is readonly string[] =>
  file === "git" && Array.isArray(args) && args[0] === "--literal-pathspecs";

function recorded(args: readonly string[], options: Options, sync: boolean): GitSpawnCall {
  const call: GitSpawnCall = {
    args: [...args],
    env: options.env ?? {},
    sync,
    timeout: options.timeout,
    maxBuffer: options.maxBuffer,
  };
  gitSpawn.calls.push(call);
  return call;
}

function failure(answer: Exclude<GitSpawnAnswer, string | undefined>): Error & { stdout?: string; code?: string } {
  const error: Error & { stdout?: string; code?: string } = answer instanceof Error ? answer : new Error("git failed");
  if (!(answer instanceof Error)) {
    error.stdout = answer.stdout ?? "";
    if (answer.overflow) error.code = "ENOBUFS";
  }
  return error;
}

/** The `node:child_process` module with `execFile` and `execFileSync` seen by `gitSpawn`. */
export function withGitSpawn(actual: typeof import("node:child_process")): typeof import("node:child_process") {
  const execFile = ((file: string, args: unknown, options: unknown, callback: unknown) => {
    if (!productCall(file, args) || typeof callback !== "function") {
      return (actual.execFile as (...all: unknown[]) => ChildProcess)(file, args, options, callback);
    }
    const done = callback as (error: Error | null, stdout?: string) => void;
    const call = recorded(args, options as Options, false);
    const answer = gitSpawn.answer?.(call);
    if (answer === undefined) {
      return (actual.execFile as (...all: unknown[]) => ChildProcess)(
        file,
        args,
        options,
        (error: Error | null, stdout: string) => {
          gitSpawn.after?.(call);
          done(error, stdout);
        },
      );
    }
    queueMicrotask(() => {
      gitSpawn.after?.(call);
      if (typeof answer === "string") done(null, answer);
      else done(failure(answer));
    });
    return {} as ChildProcess;
  }) as unknown as typeof actual.execFile;

  const execFileSync = ((file: string, args: unknown, options: unknown) => {
    if (!productCall(file, args)) return (actual.execFileSync as (...all: unknown[]) => unknown)(file, args, options);
    const call = recorded(args, options as Options, true);
    const answer = gitSpawn.answer?.(call);
    if (answer === undefined) {
      try {
        return (actual.execFileSync as (...all: unknown[]) => unknown)(file, args, options);
      } finally {
        gitSpawn.after?.(call);
      }
    }
    gitSpawn.after?.(call);
    if (typeof answer === "string") return answer;
    throw failure(answer);
  }) as unknown as typeof actual.execFileSync;

  return { ...actual, execFile, execFileSync };
}
