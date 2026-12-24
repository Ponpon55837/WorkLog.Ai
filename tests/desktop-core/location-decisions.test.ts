/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { linkSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CandidateRegistry, REPAIR_CHANNELS, REPAIR_PAGE_URL } from "../../packages/desktop-core/src/index.js";

// One rule for every place that decides on a location (#666): it is judged at that moment, never read from an earlier
// verdict. Each case here judges the file first (as the start-up, the row or the detection does), then makes a hard link
// to it, which changes the verdict and not the path, and only then presses the button.

type Handler = (event: unknown, raw: unknown) => Promise<unknown>;
const { showOpenDialog, handlers } = vi.hoisted(() => ({
  showOpenDialog: vi.fn(),
  handlers: new Map<string, unknown>(),
}));
vi.mock("electron", () => ({
  app: {},
  shell: {},
  dialog: { showOpenDialog, showMessageBox: vi.fn() },
  ipcMain: { handle: (channel: string, handler: unknown) => handlers.set(channel, handler) },
}));

const { createStorageRiskService } = await import("../../apps/desktop/src/main/storage-risk.js");
const { createApproveMigration } = await import("../../apps/desktop/src/main/approve-migration.js");
const { verdictFor } = await import("../../apps/desktop/src/main/unfinished-change.js");
const { offerCandidate } = await import("../../apps/desktop/src/main/candidate-offer.js");
const { registerRepairIpc } = await import("../../apps/desktop/src/main/ipc.js");
const { createFirstRun } = await import("../../apps/desktop/src/main/first-run.js");

const IDENTITY = { realPath: "/synthetic/identity.sqlite", fileId: null, lineageId: null };
const NEEDS_UPDATE = {
  outcome: "checked",
  preflight: { type: "preflight-result", status: "ok", identity: IDENTITY, schemaVersion: 46 },
  willMigrate: true,
};
const directories: string[] = [];

afterEach(() => {
  handlers.clear();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** A file on this machine's own disk, and the second name that makes its location one the App never updates in. */
function world() {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-location-")));
  directories.push(directory);
  const databasePath = join(directory, "work-intelligence.sqlite");
  const other = join(directory, "other-name.sqlite");
  writeFileSync(databasePath, "synthetic");
  return {
    databasePath,
    hardLink: () => linkSync(databasePath, other),
    unlink: () => rmSync(other),
    storage: createStorageRiskService(),
  };
}

/** A backend that records what it is asked to start, and answers with a failure so that nothing goes on after it. */
function recordingBackend() {
  const starts: Array<{ readonly allowSchemaMigration: boolean }> = [];
  return {
    starts,
    backend: {
      recovery: { cancel: () => undefined },
      presenter: () => ({ present: () => undefined }),
      start: async (_kind: string, override: { readonly allowSchemaMigration: boolean }) => {
        starts.push(override);
        return { ok: false, code: "SYNTHETIC_STOP" };
      },
    } as never,
  };
}

describe("one classifier, asked again (README case 1)", () => {
  it("sees a hard link made after its first verdict, and sees it go", async () => {
    const { databasePath, hardLink, unlink, storage } = world();
    expect((await storage.classify(databasePath)).risk).not.toBe("hard-link");
    hardLink();
    expect((await storage.classify(databasePath)).risk).toBe("hard-link");
    unlink();
    expect((await storage.classify(databasePath)).risk).not.toBe("hard-link");
  });
});

describe("the App's own database", () => {
  it("「更新資料庫」 is refused for a hard link made after the start-up verdict, and allowed again once it is gone", async () => {
    const { databasePath, hardLink, unlink, storage } = world();
    const { starts, backend } = recordingBackend();
    const approve = createApproveMigration({
      state: { databasePath: () => databasePath, locale: "en" },
      supervisor: {
        running: undefined,
        preview: async () => NEEDS_UPDATE,
        queryActivity: async () => ({ status: "ok", busy: [], pendingImport: false }),
      } as never,
      storage,
      backend,
      success: { opens: () => 0, finish: () => undefined } as never,
      info: { snapshot: async () => ({}) } as never,
      operationRunning: () => false,
      busyReason: () => ({ source: "unknown" }),
      log: () => undefined,
    });
    await storage.classify(databasePath);
    hardLink();
    expect(await approve()).toMatchObject({ ok: false, reason: "invalid", message: expect.any(String) });
    expect(starts).toEqual([]);
    unlink();
    await approve();
    expect(starts).toMatchObject([{ allowSchemaMigration: true }]);
  });

  it("whether SQLite may undo an unfinished change follows the storage as it is now", async () => {
    let risk = "none";
    const storage = createStorageRiskService({
      classifier: async () => ({ risk, evidence: [], symlinked: false }) as never,
    });
    expect(await verdictFor(storage, "/synthetic/db.sqlite")).toBe("allowed");
    risk = "cloud-sync";
    expect(await verdictFor(storage, "/synthetic/db.sqlite")).toBe("location");
  });
});

describe("a switch to a chosen database", () => {
  it("is judged when it is confirmed, not when the row was made", async () => {
    const { databasePath, hardLink, unlink, storage } = world();
    const { starts, backend } = recordingBackend();
    const candidates = new CandidateRegistry(() => "00000000-0000-4000-8000-000000000001");
    const contents = { id: 1 };
    const supervisor = {
      running: undefined,
      preview: async () => NEEDS_UPDATE,
      queryActivity: async () => ({ status: "ok", busy: [], pendingImport: false }),
    };
    const state = { candidates, busy: false, busyAction: null, locale: "en", touch: () => undefined };
    registerRepairIpc({
      state,
      supervisor,
      storage,
      backend,
      window: { contents: () => contents },
      success: { opens: () => 0, finish: () => undefined },
      info: { snapshot: async () => ({}) },
      paths: { settingsFile: "/synthetic/settings.json" },
      currentOperation: () => null,
      log: () => undefined,
    } as never);
    const id = await offerCandidate({ state, supervisor, storage } as never, databasePath);
    const press = () =>
      (handlers.get(REPAIR_CHANNELS.confirmDatabase) as Handler)(
        { sender: contents, senderFrame: { url: REPAIR_PAGE_URL, parent: null } },
        { candidateId: id, allowMigration: true, acknowledgeStorageRisk: true },
      );
    hardLink();
    expect(await press()).toEqual({ ok: false, reason: "invalid" });
    expect(starts).toEqual([]);
    // The row then shows the verdict that refused it.
    expect(candidates.get(id)?.storageRisk).toBe("hard-link");
    unlink();
    expect(await press()).toMatchObject({ ok: false, errorCode: "SYNTHETIC_STOP" });
    expect(starts).toMatchObject([{ allowSchemaMigration: true }]);
  });
});

describe("the first-run page", () => {
  async function chosen() {
    const place = world();
    const { starts, backend } = recordingBackend();
    const copies: string[] = [];
    showOpenDialog.mockResolvedValue({ canceled: false, filePaths: [place.databasePath] });
    const firstRun = createFirstRun({
      state: { locale: "en", needsSetup: true, settings: null, touch: () => undefined, setOwner: () => undefined },
      paths: {},
      supervisor: { previewMany: async () => [NEEDS_UPDATE], stop: async () => undefined },
      backend,
      legacy: { latest: () => null, blocks: async () => false, allow: () => undefined },
      window: { window: () => ({}) },
      log: () => undefined,
      prepareRuntime: async () => undefined,
      onStarted: () => undefined,
      environment: {},
      storage: place.storage,
      copyRunner: async (source: string) => {
        copies.push(source);
        return { ok: false, reason: "cancelled" };
      },
    } as never);
    expect((await firstRun.chooseFile()).ok).toBe(true);
    const sourceId = firstRun.snapshot().sources[0]!.id;
    const use = () =>
      firstRun.useSource({ sourceId, launchAtLogin: false, allowMigration: true, acknowledgeStorageRisk: true });
    return { ...place, firstRun, starts, copies, use, copy: () => firstRun.copyToLocal(sourceId, false) };
  }

  it("「沿用這個資料庫」 is judged at the click, and the page then offers the copy by the same verdict", async () => {
    const { firstRun, hardLink, unlink, use, copy, starts, copies, databasePath } = await chosen();
    expect(firstRun.snapshot().sources[0]).toMatchObject({ canUse: true });
    hardLink();
    const refused = await use();
    expect(refused).toMatchObject({ ok: false, reason: "invalid" });
    expect(starts).toEqual([]);
    const shown = refused.ok ? undefined : refused.state?.sources[0];
    expect(shown).toMatchObject({ canUse: false, storageRisk: { risk: "hard-link", canCopyToLocal: true } });
    await copy();
    expect(copies).toEqual([databasePath]);
    unlink();
    expect(await use()).toMatchObject({ ok: false, errorCode: "SYNTHETIC_STOP" });
    expect(starts).toMatchObject([{ allowSchemaMigration: true }]);
  });

  it("「複製到本機」 is judged at the click too: offered only while the storage forbids the update", async () => {
    const { copy, hardLink, unlink, copies, databasePath } = await chosen();
    expect(await copy()).toMatchObject({ ok: false, reason: "invalid" });
    hardLink();
    expect(await copy()).toMatchObject({ ok: false, reason: "cancelled" });
    expect(copies).toEqual([databasePath]);
    unlink();
    expect(await copy()).toMatchObject({ ok: false, reason: "invalid" });
    expect(copies).toHaveLength(1);
  });
});
