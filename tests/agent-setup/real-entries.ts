import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyAgentSetupPlan, createAgentSetupPlan, type AgentSetupPlanOptions } from "@work-intelligence/agent-setup";
import type { SetupFixture } from "./fixture.js";

/** The option shapes of the real entry points: the App's and the command line's. */

export const shim = (place: string, platform: NodeJS.Platform = "linux"): string =>
  platform === "win32"
    ? `C:\\apps\\${place}\\bin\\work-intelligence-launcher.cmd`
    : `/opt/${place}/bin/work-intelligence-launcher`;

function database(fixture: SetupFixture): string {
  const path = join(fixture.options.repositoryRoot, "data", "work-intelligence.sqlite");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, "");
  return path;
}

export function appInstall(
  fixture: SetupFixture,
  place: string,
  extra: Partial<AgentSetupPlanOptions> = {},
): AgentSetupPlanOptions {
  const platform = extra.platform ?? "linux";
  return {
    ...fixture.options,
    platform,
    target: { kind: "launcher", shimPath: shim(place, platform), skillSourcePath: fixture.paths.skillSource },
    // A simulated Windows computer has no real database path to compare.
    ...(platform === "linux" ? { appDatabasePath: database(fixture) } : {}),
    ...extra,
  };
}

export function appRemoval(fixture: SetupFixture): AgentSetupPlanOptions {
  const { homeDirectory } = fixture.options;
  return { homeDirectory, repositoryRoot: homeDirectory, platform: "linux", language: "zh-TW" };
}

export function apply(options: AgentSetupPlanOptions, mode: "install" | "uninstall" = "install") {
  const plan = createAgentSetupPlan(options, mode);
  applyAgentSetupPlan(plan);
  return plan;
}
