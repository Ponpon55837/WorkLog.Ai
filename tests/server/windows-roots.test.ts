import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectRecord } from "../../packages/core/src/index.js";

// What asks whether a path is in a project, asked on Windows: another drive and a share are outside one (#659). The
// rules for paths follow `process.platform`, which a test sets, so every system runs these; the folders exist nowhere.
vi.mock("node:path", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:path")>();
  const followsPlatform = (name: string) => {
    const rules = () => (process.platform === "win32" ? original.win32 : original.posix) as unknown as Rules;
    return typeof rules()[name] === "function" ? (...args: unknown[]) => rules()[name]!(...args) : undefined;
  };
  const functions = Object.keys(original.posix).flatMap((name) => {
    const follower = followsPlatform(name);
    return follower ? [[name, follower] as const] : [];
  });
  return { ...original, ...Object.fromEntries(functions) };
});
vi.mock("../../apps/server/src/http.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../apps/server/src/http.js")>()),
  inspectProjectFolder: () => "found",
}));
type Rules = Record<string, (...args: unknown[]) => unknown>;

const { runTrackCommand } = await import("../../apps/server/src/track-cli.js");
const { runUsageCommand } = await import("../../apps/server/src/usage-cli.js");
const { WorkIntelligenceStore } = await import("../../packages/storage/src/index.js");
const { normalizeChangedFilePath } = await import("../../packages/storage/src/session-record-codecs.js");

const LOCAL = "c:\\work\\orchard";
const SHARED = "\\\\host\\share\\grove";
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
let store: InstanceType<typeof WorkIntelligenceStore>;
let shared: ProjectRecord;

beforeEach(() => {
  store = new WorkIntelligenceStore(":memory:");
  Object.defineProperty(process, "platform", { ...platform, value: "win32" });
  shared = store.addProject("Grove", SHARED);
  store.updateProject(shared.id, { status: "tracked" });
});
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  store.close();
});

const withStore = <T>(task: (active: typeof store) => T) => task(store);

describe("on Windows, a project on a share and a folder on a drive", () => {
  it("do not overlap when a project moves, as two folders on one share can", () => {
    const moving = store.addProject("Orchard", "D:\\old");
    expect(store.updateProjectLocation(moving.id, LOCAL).rootPath).toBe(LOCAL);
    expect(() => store.updateProjectLocation(moving.id, `${SHARED}\\sub`)).toThrow("project_location_conflict");
  });

  it("do not overlap when a folder is tracked, as two folders on one share can", async () => {
    const preview = async (folder: string) => {
      const printed: string[] = [];
      const print = (message: string) => void printed.push(message);
      const dependencies = { withStore, log: print, error: print, invocationDirectory: "C:\\" };
      expect(await runTrackCommand([folder], { ...dependencies, language: "en-US", isInteractive: () => false })).toBe(
        0,
      );
      return printed.join("\n");
    };
    expect(await preview(LOCAL)).not.toContain("Grove");
    expect(await preview(`${SHARED}\\sub`)).toContain('overlaps project "Grove"');
  });

  it("are two places to the usage report, which takes every project in a folder of none", async () => {
    store.updateProject(store.addProject("Meadow", "D:\\meadow").id, { status: "tracked" });
    const printed: string[] = [];
    const print = (message: string) => void printed.push(message);
    await runUsageCommand(["--for-agent"], {
      withStore,
      log: print,
      error: print,
      invocationDirectory: LOCAL,
      context: { dirs: { claudeProjectsDir: "", codexSessionsDir: "" } },
      language: "en-US",
    });
    const named = /^Projects: (.*)$/m.exec(printed.join("\n"))?.[1];
    expect(named?.split(", ").sort()).toEqual(["Grove", "Meadow"]);
  });

  it("keep their files apart: a changed file is stored only for the project it is in", () => {
    expect(normalizeChangedFilePath(LOCAL, "src\\a.ts")).toBe("src/a.ts");
    expect(normalizeChangedFilePath(SHARED, `${SHARED}\\a.ts`)).toBe("a.ts");
    for (const path of [`${SHARED}\\a.ts`, "//host/share/a.ts", "D:\\a.ts"])
      expect(() => normalizeChangedFilePath(LOCAL, path), path).toThrow("must remain inside the tracked project root");
    expect(() => normalizeChangedFilePath(SHARED, `${LOCAL}\\a.ts`)).toThrow("must remain inside");
  });
});
