/// <reference path="../../apps/desktop/src/main/build-flags.d.ts" />
import { describe, expect, it, vi } from "vitest";
import { comparisonText, restoreMessages } from "../../packages/desktop-core/dist/index.js";

const shown = vi.hoisted(() => vi.fn(async (_box: { detail: string }) => ({ response: 1 })));
vi.mock("electron", () => ({ dialog: { showMessageBox: shown } }));

const { createRestoreDialogs } = await import("../../apps/desktop/src/main/restore-dialogs.js");

describe("the restore confirmation", () => {
  it("shows what the comparison says, before the rest of the question", async () => {
    const dialogs = createRestoreDialogs({
      state: { locale: "en" } as never,
      window: { window: () => null } as never,
      autoConfirm: false,
    });
    const comparison = { kind: "compared", onlyCurrent: 4, onlyBackup: 5, stateChanged: 6 } as const;
    const details = { database: "/synthetic/data.sqlite", time: "today", size: "1 KB", remapped: 0, comparison };
    expect(await dialogs.confirm(details)).toBe(false);
    const detail = shown.mock.calls[0]![0].detail;
    expect(detail.startsWith(`${comparisonText(restoreMessages("en"), comparison)}\n\n`)).toBe(true);
  });
});
