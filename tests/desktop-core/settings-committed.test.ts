import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShellState } from "../../apps/desktop/src/main/state.js";
import type { DesktopSettingsV1 } from "../../packages/desktop-core/src/index.js";

const directories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const settings: DesktopSettingsV1 = {
  configVersion: 1,
  installId: "synthetic-install",
  desired: {
    databasePath: "/synthetic/old.sqlite",
    port: 43_100,
    launchAtLogin: false,
    backupDirectory: "/synthetic/backups",
  },
};

/** The folder of the settings cannot be flushed, after the new file already took its name. */
function failFolderSync(folder: string): void {
  const open = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation(async (path, ...rest) => {
    const handle = await open(path, ...(rest as [string]));
    if (path === folder) handle.sync = async () => Promise.reject(Object.assign(new Error("EIO"), { code: "EIO" }));
    return handle;
  });
}

// Windows never flushes a folder, so there is nothing to fail there.
describe.skipIf(process.platform === "win32")("a settings write that landed but was not flushed (#666)", () => {
  it("is a written one: no throw, memory and disk agree, and it is noted", async () => {
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-committed-")));
    directories.push(root);
    const file = join(root, "settings.json");
    writeFileSync(file, JSON.stringify(settings));
    const state = new ShellState();
    state.settings = settings;
    const lines: string[] = [];
    state.log = (line) => lines.push(line);
    failFolderSync(root);
    await state.updateSettings(file, (current) => ({ ...current, desired: { ...current.desired, port: 43_200 } }));
    expect(state.settings?.desired.port).toBe(43_200);
    expect((JSON.parse(readFileSync(file, "utf8")) as DesktopSettingsV1).desired.port).toBe(43_200);
    expect(lines).toEqual([expect.stringContaining("directory-fsync")]);
  });
});
