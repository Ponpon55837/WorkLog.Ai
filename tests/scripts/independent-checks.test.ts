// A red check hides no other one (#659): every check of a job, and every script of a chain, runs whatever the ones
// before it said, and the whole is still red. Read from the workflow files and the manifests as they are.
import { appendFileSync, globSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { runPnpm } from "../../scripts/run-pnpm.mjs";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";
import { stepsThatRun, type WorkflowStep } from "../helpers/workflow-steps.js";

interface Job {
  steps?: WorkflowStep[];
  strategy?: { matrix?: Record<string, unknown> & { include?: Array<Record<string, unknown>> } };
}

const root = fileURLToPath(new URL("../../", import.meta.url));
const read = (path: string) => readFileSync(join(root, path), "utf8");

/** Jobs whose steps build on each other, so that the first red one ends them, each with what the order is. */
const ORDERED: Record<string, string> = {
  "desktop-package.yml package": "the packaged smoke test opens the App the step before it packaged",
  "desktop-runtime-spike.yml spike": "the smoke test starts the runtime the step before it built",
  "release.yml publish": "each step works on what the one before it made, and the last one publishes",
};

const jobs = globSync(".github/workflows/*.yml", { cwd: root }).flatMap((path) => {
  const file = path.replaceAll("\\", "/").split("/").at(-1)!;
  const workflow = parse(read(path), { merge: true }) as { jobs: Record<string, Job> };
  return Object.entries(workflow.jobs)
    .filter(([, job]) => job.steps !== undefined)
    .map(([name, job]) => ({ at: `${file} ${name}`, steps: job.steps!, legs: legsOf(job) }));
});

/** Every combination of a job's matrix. */
function legsOf({ strategy }: Job): Array<Record<string, unknown>> {
  const { include, ...axes } = strategy?.matrix ?? {};
  const product = Object.entries(axes).reduce<Array<Record<string, unknown>>>(
    (legs, [axis, values]) => legs.flatMap((leg) => (values as unknown[]).map((value) => ({ ...leg, [axis]: value }))),
    [{}],
  );
  return include ? [...(Object.keys(axes).length > 0 ? product : []), ...include] : product;
}

const SYSTEMS: Record<string, string> = { ubuntu: "Linux", windows: "Windows", macos: "macOS" };
const contextOf = (leg: Record<string, unknown>) => ({
  matrix: leg,
  github: { run_attempt: 1 },
  runner: { os: SYSTEMS[String(leg.os ?? "ubuntu").split("-")[0]!] },
});
const nameOf = (step: WorkflowStep) => step.name ?? step.run ?? step.uses ?? "";
const INSTALL = "pnpm install --frozen-lockfile";
const BUILD = "pnpm build";
const isCheck = (step: WorkflowStep) => step.run !== undefined && step.run !== INSTALL && step.run !== BUILD;

/** The checks of a leg that no longer run when `red` fails. */
function hiddenBy(steps: WorkflowStep[], leg: Record<string, unknown>, red: WorkflowStep): string[] {
  const ran = stepsThatRun(steps, contextOf(leg), red);
  return stepsThatRun(steps, contextOf(leg))
    .filter((step) => isCheck(step) && !ran.includes(step))
    .map(nameOf);
}

describe("the checks of a workflow job", () => {
  it("run whatever the ones before them said, but where the job is a sequence", () => {
    const hiding: Record<string, Record<string, string[]>> = {};
    let pairs = 0;
    for (const { at, steps, legs } of jobs) {
      for (const leg of legs) {
        const checks = stepsThatRun(steps, contextOf(leg)).filter(isCheck);
        pairs += (checks.length * (checks.length - 1)) / 2;
        for (const red of checks) {
          const hidden = hiddenBy(steps, leg, red);
          if (hidden.length > 0) (hiding[at] ??= {})[nameOf(red)] = hidden;
        }
      }
    }
    const display = { "Display server for Electron (Linux)": ["Desktop smoke test"] };
    expect(hiding["desktop-smoke.yml smoke"]).toEqual(display);
    delete hiding["desktop-smoke.yml smoke"];
    expect(Object.keys(hiding).sort()).toEqual(Object.keys(ORDERED).sort());
    expect(pairs).toBeGreaterThan(100);
  });

  it("do not run without the install or the build they need", () => {
    const withoutInstall = new Set<string>();
    const withoutBuild = new Set<string>();
    for (const { at, steps, legs } of jobs.filter((job) => !(job.at in ORDERED))) {
      for (const leg of legs) {
        for (const [run, left] of [
          [INSTALL, withoutInstall],
          [BUILD, withoutBuild],
        ] as const) {
          const red = steps.find((step) => step.run === run);
          if (!red) continue;
          for (const step of stepsThatRun(steps, contextOf(leg), red))
            if (isCheck(step) && !/\b(always|failure)\(\)/.test(String(step.if))) left.add(`${at}: ${nameOf(step)}`);
        }
      }
    }
    const ledgers = "ci.yml storage-node-next-work: Work ledgers hold every earlier event";
    const shards = "ci.yml storage-coverage: Every shard sent its coverage";
    expect([...withoutInstall].sort()).toEqual([shards, ledgers].sort());
    expect([...withoutBuild].sort()).toEqual(
      [
        ledgers,
        ...["Audit exceptions still needed", "Format", "Lint", "Production dependency audit"].map(
          (name) => `ci.yml quality-part-ubuntu-latest: ${name}`,
        ),
        "ci.yml quality-part-macos-latest: Format",
        "ci.yml quality-part-windows-latest: Format",
        ...["Format", "Lint", "Production dependency audit"].map((name) => `release.yml quality: ${name}`),
      ].sort(),
    );
  });

  it("are one to a step, and none of them is excused", () => {
    const joined: string[] = [];
    for (const { at, steps } of jobs.filter((job) => !(job.at in ORDERED))) {
      for (const step of steps.filter(isCheck)) {
        const commands = step.run!.split(/\n|&&|;/).filter((command) => /^\s*(pnpm|node|npx)\s/.test(command));
        if (commands.length > 1 || step["continue-on-error"] !== undefined) joined.push(`${at}: ${nameOf(step)}`);
      }
    }
    expect(joined).toEqual([]);
  });
});

interface Manifest {
  name: string;
  scripts: Record<string, string>;
}
const manifests = ["package.json", ...globSync("{apps,packages}/*/package.json", { cwd: root })].map(
  (path) => JSON.parse(read(path)) as Manifest,
);
const [workspace, ...packages] = manifests as [Manifest, ...Manifest[]];
/** A script of a stand-in workspace: it writes down that it ran, and fails where `red` names it. */
const STAND_IN = `import { appendFileSync } from "node:fs";
appendFileSync(process.env.WI_RAN, process.argv[2] + "\\n");
process.exit(process.argv[2] === process.env.WI_RED ? 1 : 0);
`;

/**
 * Runs `script` as the real pnpm does in a workspace of stand-ins; what ran, by name, and whether it passed. The order is
 * no promise: pnpm 11 takes the scripts of a pattern by name, pnpm 12 as they are declared.
 */
function runChain(manifest: Manifest, script: string, members: Manifest[], red?: string) {
  const folder = makeTemporaryDirectory("wi-chain-");
  const [standIn, ran] = [join(folder, "stand-in.mjs"), join(folder, "ran.txt")];
  writeFileSync(standIn, STAND_IN);
  appendFileSync(ran, "");
  const stubbed = ({ name, scripts }: Manifest, label: (key: string) => string, real?: string) => ({
    name,
    private: true,
    type: "module",
    scripts: Object.fromEntries(
      Object.entries(scripts).map(([key, text]) => [key, key === real ? text : `node "${standIn}" ${label(key)}`]),
    ),
  });
  writeFileSync(join(folder, "pnpm-workspace.yaml"), 'packages: ["members/*"]\nverifyDepsBeforeRun: false\n');
  writeFileSync(join(folder, "package.json"), JSON.stringify(stubbed(manifest, (key) => key, script)));
  for (const member of members) {
    const at = join(folder, "members", member.name.split("/").at(-1)!, "package.json");
    mkdirSync(dirname(at), { recursive: true });
    // The dependency on a package that fails is what made pnpm skip the ones after it.
    const needsCore = member.name === "@work-intelligence/core" ? {} : { "@work-intelligence/core": "workspace:*" };
    writeFileSync(
      at,
      JSON.stringify({ ...stubbed(member, () => member.name.split("/").at(-1)!), dependencies: needsCore }),
    );
  }
  const result = runPnpm(["run", script], {
    cwd: folder,
    encoding: "utf8",
    env: { ...process.env, WI_RAN: ran, WI_RED: red ?? "" },
  });
  return { ran: readFileSync(ran, "utf8").split("\n").filter(Boolean).sort(), passed: result.status === 0 };
}

describe("the chains of scripts", () => {
  const chains = manifests.flatMap((manifest) =>
    Object.entries(manifest.scripts ?? {}).flatMap(([script, text]) => {
      const pattern = /^pnpm run --no-bail --workspace-concurrency=1 "\/(.*)\/"$/.exec(text)?.[1];
      if (pattern === undefined) return [];
      return [
        { manifest, script, parts: Object.keys(manifest.scripts).filter((key) => new RegExp(pattern).test(key)) },
      ];
    }),
  );

  it("are these, and `&&` joins only a step to the one it needs", () => {
    expect(
      Object.fromEntries(chains.map(({ manifest, script, parts }) => [`${manifest.name} ${script}`, parts])),
    ).toEqual({
      "work-intelligence lint": ["lint:eslint", "lint:sfc", "lint:controls"],
      "work-intelligence test": ["lint", "format:check", "test:rest", "test:storage"],
      "work-intelligence test:coverage": ["test:coverage:rest", "test:coverage:storage"],
      "work-intelligence test:performance": ["test:performance:reads", "test:performance:transfer"],
      "work-intelligence test:equivalence": ["test:equivalence:check", "test:equivalence:determinism"],
      "work-intelligence typecheck": ["typecheck:packages", "typecheck:e2e"],
      "@work-intelligence/web test:coverage": ["test:coverage:sweeps", "test:coverage:measured"],
    });
    const joined = Object.keys(workspace.scripts).filter((script) => workspace.scripts[script]!.includes("&&"));
    expect(joined).toEqual(["test:e2e"]);
  });

  it.each(chains)(
    "$manifest.name $script runs every part, and is red for one red part",
    ({ manifest, script, parts }) => {
      expect(runChain(manifest, script, [])).toEqual({ ran: [...parts].sort(), passed: true });
      for (const red of parts)
        expect(runChain(manifest, script, [], red)).toEqual({ ran: [...parts].sort(), passed: false });
    },
  );

  it.each(["test:rest", "test:coverage:rest"])(
    "%s runs every package but storage, also after core is red",
    (script) => {
      const own = script.replace(":rest", "");
      const members = packages.filter(({ scripts }) => scripts?.[own] !== undefined);
      const rest = members.map(({ name }) => name.split("/").at(-1)!).filter((name) => name !== "storage");
      expect(rest).toHaveLength(members.length - 1);
      for (const red of [undefined, "core"]) {
        const { ran, passed } = runChain(workspace, script, members, red);
        expect(ran).toEqual([...rest].sort());
        expect(passed).toBe(red === undefined);
      }
    },
  );
});
