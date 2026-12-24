/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryOperationJournalStore,
  OperationCoordinator,
  OperationJournal,
  launcherShimPath,
  type ShellLocale,
} from "../../packages/desktop-core/dist/index.js";

const { ensured, registrations, plans, showOpenDialog } = vi.hoisted(() => ({
  ensured: vi.fn(),
  registrations: vi.fn(),
  plans: vi.fn(),
  showOpenDialog: vi.fn(),
}));

vi.mock("electron", () => ({ app: {}, shell: {}, dialog: { showOpenDialog, showMessageBox: vi.fn() } }));
vi.mock("../../packages/desktop-core/dist/index.js", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ensureBundledRuntime: ensured,
  collectOldRuntimes: async () => ({ removed: [], deferred: [], failed: [] }),
}));
// The real functions, watched: what language each was given.
vi.mock("../../packages/agent-setup/dist/index.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, (...args: unknown[]) => unknown>>();
  return {
    ...actual,
    findCheckoutRegistrations: registrations.mockImplementation(actual.findCheckoutRegistrations!),
    createAgentSetupPlan: plans.mockImplementation(actual.createAgentSetupPlan!),
  };
});

const { createAgentsPage } = await import("../../apps/desktop/src/main/agents.js");
const { createFirstRun } = await import("../../apps/desktop/src/main/first-run.js");
const { createRuntimeProvisioner } = await import("../../apps/desktop/src/main/runtime-provision.js");

const HAN = /\p{Script=Han}/u;

let root: string;

function appState(locale: ShellLocale) {
  return {
    locale,
    databasePath: () => null,
    needsSetup: true,
    settings: null,
    touch: () => undefined,
    setOwner: () => undefined,
  };
}

function agentsPage(state: ReturnType<typeof appState>) {
  const skill = join(root, "SKILL.md");
  writeFileSync(skill, "# skill\n");
  return createAgentsPage({
    state: state as never,
    coordinator: new OperationCoordinator(new OperationJournal(new InMemoryOperationJournalStore())),
    paths: { runtimeRoot: join(root, "runtime") },
    skillSourcePath: skill,
    log: () => undefined,
    offerDatabase: async () => undefined,
  });
}

function firstRunPage(state: ReturnType<typeof appState>) {
  return createFirstRun({
    state: state as never,
    supervisor: { previewMany: async () => [] },
    backend: {},
    legacy: { refresh: async () => ({ kind: "none" }), latest: () => null },
    window: { window: () => ({}) },
    log: () => undefined,
    prepareRuntime: async () => undefined,
    onStarted: () => undefined,
    environment: {},
    storage: { classify: async () => ({ risk: "none", evidence: [], symlinked: false }) },
    copyRunner: async () => ({ ok: false, reason: "cancelled" }),
  } as never);
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wi-wiring-"));
  const home = join(root, "home");
  mkdirSync(join(home, ".codex"), { recursive: true });
  mkdirSync(join(home, ".claude"), { recursive: true });
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("CODEX_HOME", "");
  vi.stubEnv("CLAUDE_CONFIG_DIR", "");
  vi.stubEnv("WORK_INTELLIGENCE_CONFIG_DIR", join(root, "config"));
  const shim = launcherShimPath(join(root, "runtime"), process.platform);
  mkdirSync(join(root, "runtime", "bin"), { recursive: true });
  writeFileSync(shim, "#!/bin/sh\n", { mode: 0o755 });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  registrations.mockClear();
  plans.mockClear();
  rmSync(root, { recursive: true, force: true });
});

const lastArgument = (spy: typeof plans, index: number): unknown => spy.mock.lastCall?.[index];

/** Every place in the App that hands its language on: what it does, and what the callee was given. */
const SITES: ReadonlyArray<readonly [string, (locale: ShellLocale) => Promise<unknown>]> = [
  [
    "the Agent page's look for registrations",
    async (locale) => {
      agentsPage(appState(locale)).snapshot();
      return lastArgument(registrations, 0);
    },
  ],
  [
    "the Agent page's setup preview",
    async (locale) => {
      await agentsPage(appState(locale)).preview(false);
      return lastArgument(plans, 0);
    },
  ],
  [
    "the Agent page's removal preview",
    async (locale) => {
      await agentsPage(appState(locale)).previewRemove();
      return lastArgument(plans, 0);
    },
  ],
  [
    "the first run's look for registrations",
    async (locale) => {
      await firstRunPage(appState(locale)).begin();
      return lastArgument(registrations, 0);
    },
  ],
  [
    "the runtime install",
    async (locale) => {
      vi.stubGlobal("__WI_BUNDLED_RUNTIME_SHA256__", "0".repeat(64));
      ensured.mockResolvedValue({ status: "installed", runtimeId: "rt-1", elapsedMs: 1, aclReads: 0 });
      await createRuntimeProvisioner({
        packaged: true,
        paths: { runtimeRoot: "/r" },
        resourcesPath: "/res",
        log: () => undefined,
        state: { locale },
      }).prepare(false);
      return ensured.mock.lastCall?.[2];
    },
  ],
];

describe.each(SITES)("%s gets the App's language", (_name, givenTo) => {
  it.each([
    ["en", "en-US"],
    ["zh-TW", "zh-TW"],
  ] as const)("%s as %s", async (locale, language) => {
    expect(await givenTo(locale)).toMatchObject({ language });
  });
});

describe("words the App keeps follow a change of language", () => {
  it.each([
    ["a setup preview", (page: ReturnType<typeof agentsPage>) => page.preview(false)],
    ["a removal preview", (page: ReturnType<typeof agentsPage>) => page.previewRemove()],
  ])("makes %s again under the same id, and it can still be applied", async (_name, open) => {
    // A settings file the setup cannot read gives both previews a sentence of their own.
    writeFileSync(join(root, "home", ".claude.json"), "{ not json");
    const state = appState("zh-TW");
    const page = agentsPage(state);
    await open(page);
    const words = () => {
      const preview = page.snapshot().preview!;
      return [...preview.actions, ...preview.conflicts, ...preview.files.map((file) => file.label)];
    };
    const id = page.snapshot().preview!.id;
    const chinese = words();
    expect(chinese.some((line) => HAN.test(line))).toBe(true);

    state.locale = "en";
    expect(words().filter((line) => HAN.test(line))).toEqual([]);
    expect(words()).toHaveLength(chinese.length);
    expect(page.snapshot().preview!.id).toBe(id);

    state.locale = "zh-TW";
    expect(words()).toEqual(chinese);
  });

  it("words a refused first-run file in the language of each read", async () => {
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: ["\\\\server\\share\\db.sqlite"] });
    const state = appState("zh-TW");
    const page = firstRunPage(state);
    await page.chooseFile();
    expect(page.snapshot().pathProblem).toMatch(HAN);
    state.locale = "en";
    expect(page.snapshot().pathProblem).toBeDefined();
    expect(page.snapshot().pathProblem).not.toMatch(HAN);
  });
});
