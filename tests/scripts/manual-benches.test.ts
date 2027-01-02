// A bench nobody runs breaks unseen (#659: two had stopped working for days). Every program file under a bench/ directory
// runs in a workflow, or is listed here with why it does not and when a person runs it.
//   reached(roots) = the files a root names, by a path literal in its code, and so on
//   every bench file ∈ reached(run by a workflow step) ∪ reached(MANUAL), and MANUAL ∩ reached(workflow) = ∅
import { globSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { sourceFilesOf } from "../helpers/module-loads.ts";
import type { WorkflowStep } from "../helpers/workflow-steps.js";

interface ManualBench {
  why: string;
  when: string;
}

const MANUAL: Record<string, ManualBench> = {
  "apps/mcp/bench/session-projection.bench.mjs": {
    why: "reports sizes and times and holds no limit; tests/mcp/response-size.test.ts holds the sizes in CI",
    when: "before and after a change to what work_get_session returns",
  },
  "packages/shared/bench/agent-usage.bench.mjs": {
    why: "times a scan of this machine's disk and holds no limit",
    when: "before and after a change to how the Agent usage logs are read",
  },
  "packages/storage/bench/agent-write-cost.bench.mjs": {
    why: "reports this machine's times and holds no limit",
    when: "after a change to how an Agent's write is judged against the text a person wrote",
  },
  "packages/storage/bench/call-sites.mjs": {
    why: "the command that lists and updates the call-site ledger; tests/storage/call-sites.test.ts holds it in CI",
    when: "when that test is red, to see or record the sites",
  },
  "packages/storage/bench/derived-data/histories.mjs": {
    why: "needs a second build, and compares only builds of the same answers: a field added on purpose differs too",
    when: "after a change to a projection, against a build of the commit before it",
  },
  "packages/storage/bench/derived-data/measure.mjs": {
    why: "needs a second build, and reports sizes and times without a limit",
    when: "after a change to the tables or the build of a projection, against a build of the commit before it",
  },
  "packages/storage/bench/export-import-memory.bench.mjs": {
    why: "its peak memory depends on the machine and it holds no limit",
    when: "after a change to the export, the import or the desktop App's heap limits",
  },
  "packages/storage/bench/path-search.bench.mjs": {
    why: "five minutes at L; tests/storage/graph-path.test.ts holds the answers in CI",
    when: "after a change to the path search or its budgets, at S, M and L",
  },
  "packages/storage/bench/scale-compare.mjs": {
    why: "compares two reports a person has; tests/storage/scale-compare.test.ts holds its rules in CI",
    when: "to compare the scale reports before and after a change",
  },
  "packages/storage/bench/scale-rig.bench.mjs": {
    why: "its sizes are past what a runner's disk and time hold, and it judges no speed; tests/storage/scale-rig-run.test.ts runs it small",
    when: "a trial with a large amount of data, and after a change to the rig",
  },
  "packages/storage/bench/session-paths.bench.mjs": {
    why: "reports this machine's times and holds no limit",
    when: "after a change to the path projection or the sweep's slices",
  },
};

interface Repository {
  /** The code of `bench/` and `scripts/`, by path. */
  files: Record<string, string>;
  /** The root `package.json`. */
  scripts: Record<string, string>;
  /** What the steps of the workflows run. */
  commands: string[];
  manual: Record<string, ManualBench>;
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(posix.join(root.replaceAll("\\", "/"), path), "utf8");
const filesOf = (pattern: string) => globSync(pattern, { cwd: root }).map((path) => path.replaceAll("\\", "/"));
const isBench = (path: string) => /^(?:apps|packages)\/[^/]+\/bench\//.test(path);

const repository: Repository = {
  files: Object.fromEntries(
    filesOf("{{apps,packages}/*/bench,scripts}/**/*.{mjs,cjs,js,mts,cts,ts,py,sh}").map((path) => [path, read(path)]),
  ),
  scripts: (JSON.parse(read("package.json")) as { scripts: Record<string, string> }).scripts,
  commands: filesOf(".github/workflows/*.yml").flatMap((path) => {
    const workflow = parse(read(path), { merge: true }) as { jobs: Record<string, { steps?: WorkflowStep[] }> };
    return Object.values(workflow.jobs).flatMap(({ steps }) => (steps ?? []).flatMap(({ run }) => run ?? []));
  }),
  manual: MANUAL,
};

/** The files that `path` names in its code by a whole path, from its own directory or from the repository root. */
function namedBy(path: string, files: Repository["files"]): string[] {
  const named: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isStringLiteralLike(node))
      named.push(posix.join(posix.dirname(path), node.text), posix.normalize(node.text));
    ts.forEachChild(node, visit);
  };
  if (/\.[cm]?[jt]s$/.test(path)) sourceFilesOf(path, files[path]!).forEach(visit);
  return named.filter((name) => name !== path && Object.hasOwn(files, name));
}

function reached(from: string[], files: Repository["files"]): Set<string> {
  const found = new Set(from.filter((path) => Object.hasOwn(files, path)));
  for (const path of found) for (const name of namedBy(path, files)) found.add(name);
  return found;
}

/** The files a command line starts, itself or through the scripts of `package.json` it runs. */
function startedBy({ commands, scripts }: Repository): string[] {
  const lines = new Set(commands.flatMap((command) => command.split("\n")).filter((line) => !/^\s*#/.test(line)));
  for (const line of lines)
    for (const [, pattern, name] of line.matchAll(/\bpnpm\s+(?:run\s+)?(?:--?\S+\s+)*(?:"\/(.+?)\/"|([\w:-]+))/g))
      for (const [script, command] of Object.entries(scripts))
        if (pattern ? new RegExp(pattern).test(script) : script === name) lines.add(command);
  return [...lines].flatMap((line) =>
    [...line.matchAll(/\bnode\s+(?:--?\S+\s+)*([\w./-]+)/g)].map((match) => match[1]!),
  );
}

function problemsOf(state: Repository): string[] {
  const { files, manual } = state;
  const inWorkflows = reached(startedBy(state), files);
  const byHand = reached(Object.keys(manual), files);
  return [
    ...Object.keys(files)
      .filter((path) => isBench(path) && !inWorkflows.has(path) && !byHand.has(path))
      .map((path) => `${path}: no workflow runs it and it is not listed`),
    ...Object.entries(manual).flatMap(([path, { why, when }]) => [
      ...(Object.hasOwn(files, path) ? [] : [`${path}: listed, and there is no such file`]),
      ...(inWorkflows.has(path) ? [`${path}: listed, and a workflow runs it`] : []),
      ...(why.trim() && when.trim() ? [] : [`${path}: listed without why or when`]),
    ]),
  ];
}

describe("benches that no workflow runs", () => {
  it("are all listed, and only they are", () => {
    expect(problemsOf(repository)).toEqual([]);
  });

  const links = "packages/storage/bench/vmsteps/timeline-links.mjs";
  const memory = "packages/storage/bench/export-import-memory.bench.mjs";
  const added = "packages/storage/bench/added.bench.mjs";
  const reason = { why: "a reason", when: "a time" };
  const commandsWith = (change: (command: string) => string) => ({
    ...repository,
    commands: repository.commands.map(change),
  });

  it.each<[string, Repository, string[]]>([
    [
      "a new file nobody runs",
      { ...repository, files: { ...repository.files, [added]: "export const run = 1;" } },
      [`${added}: no workflow runs it and it is not listed`],
    ],
    [
      "a new file named only in a comment of one that runs",
      {
        ...repository,
        files: { ...repository.files, [added]: "", [links]: `// "../added.bench.mjs"\n${repository.files[links]}` },
      },
      [`${added}: no workflow runs it and it is not listed`],
    ],
    [
      "a listed file that is gone",
      { ...repository, manual: { ...MANUAL, [added]: reason } },
      [`${added}: listed, and there is no such file`],
    ],
    [
      "a listed file that a workflow runs",
      { ...repository, manual: { ...MANUAL, [links]: reason } },
      [`${links}: listed, and a workflow runs it`],
    ],
    [
      "a listed file without a reason",
      { ...repository, manual: { ...MANUAL, [memory]: { why: " ", when: "a time" } } },
      [`${memory}: listed without why or when`],
    ],
    [
      "a file whose step is gone",
      commandsWith((command) => command.replace("pnpm run bench:timeline-links-vmsteps", "true")),
      [`${links}: no workflow runs it and it is not listed`],
    ],
    [
      "a step that is a comment",
      commandsWith((command) => command.replace("pnpm run bench:recall-scale", "# pnpm run bench:recall-scale")),
      ["packages/storage/bench/recall-scale.bench.mjs: no workflow runs it and it is not listed"],
    ],
  ])("finds %s", (_, state, problems) => {
    expect(problemsOf(state)).toEqual(problems);
  });
});
