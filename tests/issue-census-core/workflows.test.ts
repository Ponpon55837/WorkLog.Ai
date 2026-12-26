import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { stillOpen } from "./still-open.js";

interface Step {
  name?: string;
  run?: string;
  if?: string;
  with?: Record<string, unknown>;
}
interface Job {
  needs?: string | string[];
  steps?: Step[];
  strategy?: { matrix?: Record<string, unknown> };
}

const workflow = (name: string) =>
  parse(readFileSync(new URL(`../../.github/workflows/${name}.yml`, import.meta.url), "utf8"), { merge: true }) as {
    on: Record<string, { paths?: string[] } | null>;
    jobs: Record<string, Job>;
  };
const ci = workflow("ci");
const steps = (job: string) => ci.jobs[job]!.steps!;
const nodeOf = (job: string) => steps(job).find((step) => step.with?.["node-version"])!.with!["node-version"];
const quality = [ci.jobs["quality"]!.needs!].flat();

describe("#656 a Windows job records how long each test took", () => {
  stillOpen("uploads a report that names each test and its time", () => {
    const uploads = steps("quality-part-windows-latest").flatMap((step) => String(step.with?.["path"] ?? []));
    // The one upload is SQLite call timings.
    if (!uploads.some((path) => path.includes("sqlite-timing"))) throw new Error("The known upload is gone.");
    expect(uploads.filter((path) => /junit|vitest|test-(results|report|timing)/i.test(path))).not.toEqual([]);
  });
});

describe("#702 the Node 24.24.0 job against the Quality legs", () => {
  it("runs nothing the Ubuntu Quality legs do not run on the same Node", () => {
    expect(nodeOf("node-minimum")).toBe(nodeOf("quality-part-ubuntu-latest"));
    const shared = steps("quality-part-ubuntu-latest").find((step) => step.run?.includes("check-sqlite-version"))!;
    expect(shared.if).toBeUndefined();
    const own = steps("node-minimum").flatMap((step) => step.run ?? []);
    expect(own).toEqual([
      "pnpm install --frozen-lockfile",
      "pnpm build",
      "node scripts/check-sqlite-version.mjs",
      "pnpm --filter @work-intelligence/storage test",
      "pnpm --filter @work-intelligence/server test",
      "pnpm --filter @work-intelligence/mcp test",
    ]);
  });
});

describe("#703 a failed SQLite stress run blocks", () => {
  stillOpen("is needed by the Quality result main requires", () => {
    expect(quality).toContain("quality-part-windows-latest");
    expect(quality).toContain("sqlite-stress");
  });
});

describe("#705 when the desktop workflows run", () => {
  it("only on a pull request, by hand, or (smoke and package) for a release", () => {
    const events = (name: string) => Object.keys(workflow(name).on).sort();
    expect(events("desktop-runtime-spike")).toEqual(["pull_request", "workflow_dispatch"]);
    expect(events("desktop-smoke")).toEqual(["pull_request", "workflow_call", "workflow_dispatch"]);
    expect(events("desktop-package")).toEqual(["pull_request", "workflow_call", "workflow_dispatch"]);
  });
});
