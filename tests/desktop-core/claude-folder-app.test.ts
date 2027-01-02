/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  InMemoryOperationJournalStore,
  launcherShimPath,
  OperationCoordinator,
  OperationJournal,
  type AgentsState,
  type RepairApi,
} from "../../packages/desktop-core/dist/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";
import { eventually } from "../helpers/eventually.js";

// The App's own reads of Claude Code's folder, with CLAUDE_CONFIG_DIR naming another one, and the card that shows the
// moved-folder sentence. The DOM helpers are replaced by plain records, so the page can be read without a browser.
interface FakeNode {
  text?: string;
  children: FakeNode[];
  dataset: Record<string, string>;
  classList: { add(name: string): void };
  append(...nodes: FakeNode[]): void;
}

const fake = (text?: string, children: FakeNode[] = []): FakeNode => ({
  ...(text === undefined ? {} : { text }),
  children,
  dataset: {},
  classList: { add: () => undefined },
  append(...nodes) {
    this.children.push(...nodes);
  },
});

vi.mock("electron", () => ({ app: {}, shell: {}, dialog: {}, ipcMain: { handle: () => undefined } }));
vi.mock("../../apps/desktop/src/renderer/repair/focus.js", () => ({
  captureFocus: () => null,
  restoreSnapshot: () => undefined,
}));
vi.mock("../../apps/desktop/src/renderer/repair/page-bar.js", () => ({ pageBar: () => fake() }));
vi.mock("../../apps/desktop/src/renderer/repair/dom.js", () => ({
  element: (_tag: string, options: { text?: string } = {}, children: FakeNode[] = []) => fake(options.text, children),
  section: (_title: unknown, ...children: FakeNode[]) => fake(undefined, children),
  cardBody: (card: FakeNode) => card,
  hint: (text: string) => fake(text),
  path: (text: string) => fake(text),
  actions: (...children: FakeNode[]) => fake(undefined, children),
  facts: () => fake(),
  button: (label: string) => fake(label),
  checkbox: (label: string) => fake(label),
  setLanguage: () => undefined,
}));

const { createAgentsPage } = await import("../../apps/desktop/src/main/agents.js");
const { createFirstRun } = await import("../../apps/desktop/src/main/first-run.js");
const { mountAgents } = await import("../../apps/desktop/src/renderer/repair/agents-view.js");

let root: string;
let home: string;
let custom: string;
let otherDatabase: string;

/** Every text the Agent page draws for a state. */
async function draw(state: AgentsState): Promise<(string | undefined)[]> {
  const drawn: FakeNode[] = [];
  const app = {
    isConnected: false,
    replaceChildren: (...nodes: FakeNode[]) => drawn.push(...nodes),
    setAttribute: () => undefined,
  };
  const texts = (node: FakeNode): (string | undefined)[] => [node.text, ...node.children.flatMap(texts)];

  mountAgents(app as never, () => undefined, { agentsGetState: async () => state } as unknown as RepairApi);
  await eventually(() => expect(drawn.length).toBeGreaterThan(0));
  return drawn.flatMap(texts);
}

/** A registration written by hand in the custom folder, on a database that is not the App's. */
beforeEach(() => {
  root = makeTemporaryDirectory("wi-claude-folder-");
  home = join(root, "home");
  custom = join(root, "custom");
  otherDatabase = join(root, "other.sqlite");
  const checkout = join(root, "checkout");
  mkdirSync(home, { recursive: true });
  mkdirSync(custom);
  mkdirSync(join(checkout, "apps", "mcp", "dist"), { recursive: true });
  writeFileSync(join(checkout, "apps", "mcp", "dist", "index.js"), "//\n");
  writeFileSync(otherDatabase, "");
  writeFileSync(
    join(custom, ".claude.json"),
    JSON.stringify({
      mcpServers: {
        "work-intelligence": {
          type: "stdio",
          command: "node",
          args: [join(checkout, "apps", "mcp", "dist", "index.js")],
          env: { WORK_INTELLIGENCE_DB: otherDatabase },
        },
      },
    }),
  );
  vi.stubEnv("HOME", home);
  vi.stubEnv("USERPROFILE", home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", custom);
  vi.stubEnv("CODEX_HOME", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

describe("the App follows CLAUDE_CONFIG_DIR", () => {
  it("offers, on the first run, the database a registration in that folder names", async () => {
    const previewed: string[] = [];
    const firstRun = createFirstRun({
      state: { locale: "en", needsSetup: true, settings: null, touch: () => undefined },
      paths: {},
      supervisor: {
        previewMany: async (paths: string[]) => {
          previewed.push(...paths);
          return [];
        },
      },
      legacy: { refresh: async () => ({ kind: "not-installed" }), latest: () => null },
      log: () => undefined,
      prepareRuntime: async () => undefined,
      environment: {},
      storage: { classify: async () => ({ risk: "none" }) },
    } as never);

    await firstRun.begin();

    expect(previewed).toContain(otherDatabase);
  });

  it("shows on the Agent page the checkout that a registration in that folder runs", () => {
    const appDatabase = join(root, "app.sqlite");
    writeFileSync(appDatabase, "");
    const runtimeRoot = join(root, "runtime");
    mkdirSync(join(runtimeRoot, "bin"), { recursive: true });
    writeFileSync(launcherShimPath(runtimeRoot, process.platform), "#!/bin/sh\n", { mode: 0o755 });
    const skill = join(root, "SKILL.md");
    writeFileSync(skill, "# skill\n");
    const page = createAgentsPage({
      state: { databasePath: () => appDatabase, locale: "zh-TW", owner: "none" } as never,
      coordinator: new OperationCoordinator(new OperationJournal(new InMemoryOperationJournalStore())),
      paths: { runtimeRoot },
      skillSourcePath: skill,
      log: () => undefined,
      offerDatabase: async () => undefined,
    });

    const card = page.snapshot().cards.find((entry) => entry.id === "claude-code");

    expect(card?.otherDatabase?.display).toContain("other.sqlite");
  });
});

describe("the Agent card", () => {
  it("draws the moved-folder sentence", async () => {
    vi.useFakeTimers();
    const state = {
      locale: "en",
      launcherReady: true,
      busy: false,
      undoAvailable: false,
      selfTest: { outcome: "not-run" },
      result: null,
      preview: null,
      cards: [
        {
          id: "codex",
          state: "not-configured",
          mcp: "none",
          hooks: "none",
          detected: true,
          movedNotice: "the moved-folder sentence",
        },
      ],
    } as unknown as AgentsState;

    expect(await draw(state)).toContain("the moved-folder sentence");
  });
});

describe("the Agent page with a unit left alone", () => {
  it("says how many were written and kept, and lists each kept unit with its reason", async () => {
    vi.useFakeTimers();
    const kept = (label: string) => [{ label, reasons: [`${label} reason`] }];
    const state = {
      locale: "en",
      launcherReady: true,
      busy: false,
      undoAvailable: false,
      selfTest: { outcome: "not-run" },
      result: { kind: "applied", changed: 4, kept: kept("written-over") },
      preview: { id: "p", mode: "install", adopt: false, files: [], conflicts: [], kept: kept("still-previewed") },
      cards: [],
    } as unknown as AgentsState;

    const drawn = await draw(state);

    expect(drawn).toContain("Wrote 4 item(s); 1 item(s) left untouched. Restart the Agents.");
    expect(drawn).toContain("written-over — written-over reason");
    expect(drawn).toContain("still-previewed — still-previewed reason");
  });
});
