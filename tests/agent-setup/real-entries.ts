import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { applyAgentSetupPlan, createAgentSetupPlan, type AgentSetupPlanOptions } from "@work-intelligence/agent-setup";
import type { SetupFixture } from "./fixture.js";

/** The option shapes of the real entry points: the App's and the command line's. */

/** This computer's rules. A checkout that is taken over has a real path here, which only these rules can read. */
export const HOST: NodeJS.Platform = process.platform === "win32" ? "win32" : "linux";

const POWERSHELL = {
  head: "${PPID+true}\n${PPID+exit}\n& ",
  tail: "; if (-not $?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }",
};

export const shim = (place: string, platform: NodeJS.Platform = "linux"): string =>
  platform === "win32"
    ? `C:\\apps\\${place}\\bin\\work-intelligence-launcher.cmd`
    : `/opt/${place}/bin/work-intelligence-launcher`;

/** A Claude Code hook on this computer that runs `call`; Windows needs the PowerShell form around it. */
export const hostHook = (call: string): Record<string, unknown> =>
  HOST === "win32"
    ? { type: "command", shell: "powershell", command: `${POWERSHELL.head}${call}${POWERSHELL.tail}` }
    : { type: "command", command: call };

/** The launcher's path as the App quotes it on this computer. */
export const quotedShim = (place: string): string =>
  HOST === "win32" ? `"${shim(place, HOST)}"` : `'${shim(place, HOST)}'`;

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
    ...(platform === "linux" || platform === HOST ? { appDatabasePath: database(fixture) } : {}),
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
