import nodeFs from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { inject } from "vitest";
import {
  commitCurrent,
  installRuntime,
  runtimeDirectoryFor,
  type InstalledRuntime,
  type RuntimeDefinition,
  type RuntimeKind,
  type WindowsAclReader,
} from "../../packages/desktop-core/src/runtime/index.js";
import type { DesktopRuntimeFixtures } from "./runtime-global-setup.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

export const IS_WINDOWS = process.platform === "win32";
/** The most an extra step of the launcher may take beside its own file operations done alone, as a ratio of medians. */
export const MAX_COST_OF_BARE_FILE_OPERATIONS = 5;
export const INERT_LEASE_HOST = {
  acquireLease: () => ({ refresh: () => undefined, remove: () => undefined }),
  onExit: () => undefined,
  startHeartbeat: () => undefined,
} as const;
const FAKE_EXECUTABLE = '#!/bin/sh\nprintf \'%s\\n\' "${ELECTRON_RUN_AS_NODE-unset}${ELECTRON_NO_ASAR-unset}" "$@"\n';

export const FIXTURE_FILES: Readonly<Record<string, string>> = {
  "node/bin/node": FAKE_EXECUTABLE,
  "launcher.mjs": "// launcher\n",
  "app/mcp.js": "// mcp\n",
  "app/serve.mjs": "// serve\n",
  "app/hook.js": "// hook\n",
  "app/web/index.html": "<!doctype html><p>synthetic</p>\n",
  "app/web/assets/app.js": "console.log('synthetic');\n",
};

export function fixtureDefinition(runtimeId: string, runtimeKind: RuntimeKind = "node"): RuntimeDefinition {
  return {
    runtimeId,
    runtimeKind,
    executable: "node/bin/node",
    actions: {
      mcp: { entry: "app/mcp.js" },
      serve: { entry: "app/serve.mjs", args: ["start"] },
      "codex-finalize-reminder": { entry: "app/hook.js" },
      "claude-finalize-reminder": { entry: "app/hook.js" },
    },
  };
}

function fixtures(): DesktopRuntimeFixtures {
  const provided = inject("desktopRuntimeFixtures");
  if (provided === undefined) {
    throw new Error(
      "desktop runtime fixtures are missing: run the suites through packages/desktop-core/vitest.config.ts",
    );
  }
  return provided;
}

/** Inherits the ACL the global setup locked once, so no test pays `icacls`. */
export async function makeRoot(label = "desktop-runtime"): Promise<string> {
  return makeTemporaryDirectory(`${label} 測試-`, fixtures().parent);
}

const FIXTURE_USER_SID = "S-1-5-21-1111111111-2222222222-3333333333-1001";
const FIXTURE_SDDL = `O:${FIXTURE_USER_SID}G:DUD:PAI(A;OICI;FA;;;${FIXTURE_USER_SID})(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)`;

/** Windows only: answers every path with the synthetic locked descriptor, so no test starts PowerShell. */
const inheritedAclReader: WindowsAclReader | undefined = IS_WINDOWS
  ? { read: async (paths) => ({ currentUserSid: FIXTURE_USER_SID, sddls: paths.map(() => FIXTURE_SDDL) }) }
  : undefined;

export const fixtureAcl: { readonly aclReader?: WindowsAclReader; readonly language: "zh-TW" } =
  inheritedAclReader === undefined ? { language: "zh-TW" } : { aclReader: inheritedAclReader, language: "zh-TW" };

export async function writeFiles(directory: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [relative, content] of Object.entries(files)) {
    const target = path.join(directory, relative);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, content, { mode: relative.endsWith("/node") ? 0o755 : 0o644 });
  }
}

export async function stageFixture(
  root: string,
  runtimeId: string,
  files: Readonly<Record<string, string>> = FIXTURE_FILES,
): Promise<string> {
  const directory = runtimeDirectoryFor(root, runtimeId);
  await writeFiles(directory, files);
  return directory;
}

export async function installFixture(
  root: string,
  runtimeId = "rt-1",
  options: { kind?: RuntimeKind; commit?: boolean; files?: Readonly<Record<string, string>> } = {},
): Promise<InstalledRuntime> {
  await stageFixture(root, runtimeId, options.files);
  const installed = await installRuntime(root, fixtureDefinition(runtimeId, options.kind), fixtureAcl);
  if (options.commit) await commitCurrent(root, runtimeId, fixtureAcl);
  return installed;
}

/** Waits long enough that a later write gets a different ctime even on file systems with coarse timestamps. */
export function tick(milliseconds = 25): Promise<void> {
  return new Promise((done) => setTimeout(done, milliseconds));
}

export async function flipFirstByte(file: string): Promise<void> {
  const content = await fs.readFile(file);
  content[0] = (content[0] as number) ^ 0x01;
  await fs.writeFile(file, content);
}

/** The synchronous file operations `run` starts, in order; what Node itself calls within one is not counted. */
export function fileOperations(run: () => void): string[] {
  const operations: string[] = [];
  let within = false;
  const names = (Object.keys(nodeFs) as Array<keyof typeof nodeFs>).filter((name) => name.endsWith("Sync"));
  const originals = names.map((name) => [name, Object.getOwnPropertyDescriptor(nodeFs, name)!] as const);
  for (const [name, { value }] of originals)
    Object.defineProperty(nodeFs, name, {
      configurable: true,
      writable: true,
      value: (...args: unknown[]) => {
        if (within) return Reflect.apply(value, nodeFs, args);
        operations.push(name);
        within = true;
        try {
          return Reflect.apply(value, nodeFs, args);
        } finally {
          within = false;
        }
      },
    });
  try {
    run();
  } finally {
    for (const [name, descriptor] of originals) Object.defineProperty(nodeFs, name, descriptor);
  }
  return operations;
}

/** Median milliseconds of `step` and of `bare`, one after the other in each round, so a busy runner slows both. */
export function costBeside(step: () => void, bare: () => void): { medianMs: number; bareMs: number } {
  const elapsed = (run: () => void): number => {
    const started = performance.now();
    run();
    return performance.now() - started;
  };
  const rounds = Array.from({ length: 101 }, (_, round) => {
    const bareFirst = round % 2 === 0 ? elapsed(bare) : undefined;
    const ms = elapsed(step);
    return { ms, bare: bareFirst ?? elapsed(bare) };
  });
  const median = (values: number[]): number => values.sort((left, right) => left - right)[50] ?? Number.NaN;
  return { medianMs: median(rounds.map(({ ms }) => ms)), bareMs: median(rounds.map((round) => round.bare)) };
}
