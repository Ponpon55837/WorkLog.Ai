import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { ImportDifferencesQuery, ProjectDataStagedImportOptions } from "@work-intelligence/core";
import { useImportDifferencesStore } from "../../../apps/web/src/stores/import-differences.js";
import { useProjectDataTransferStore } from "../../../apps/web/src/stores/project-data-transfer.js";
import { chosenSide } from "../../../apps/web/src/utils/import-differences.js";
import {
  DIFFERENCE_PROJECTS,
  DifferencesServer,
  differenceRow,
  manyDifferences,
  sideTaken,
} from "../../helpers/import-differences-server.js";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

const mocks = vi.hoisted(() => ({ confirmAction: vi.fn(async (_options: { message: string }) => true) }));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction: mocks.confirmAction }));

let harness: ReturnType<typeof createStoreHarness>;
let server: DifferencesServer;
let files: number;
let rowsFail: boolean;

function respond(request: StoreRequest): unknown {
  const { pathname } = request.url;
  const answer = (body: unknown) => body ?? jsonResponse({ error: "Changed.", code: "import_plan_changed" }, 409);
  if (request.method !== "POST") return {};
  if (pathname === "/api/import/staged") {
    files += 1;
    const header = { schemaVersion: 91, exportedAt: "", scope: {}, projects: DIFFERENCE_PROJECTS };
    const preview = server.preview({ strategy: "newer-wins" });
    return jsonResponse({ stagingId: `stage-${files}`, expiresAt: "", header, preview }, 201);
  }
  if (pathname.endsWith("/preview")) return server.preview(request.body as ProjectDataStagedImportOptions);
  if (pathname.endsWith("/differences")) {
    if (rowsFail) return jsonResponse({ error: "Fictional failure.", code: "internal_error" }, 500);
    return answer(server.page(request.body as ImportDifferencesQuery));
  }
  return answer(server.import(request.body as ProjectDataStagedImportOptions));
}

const imports = () =>
  harness.calls
    .filter(({ url, method }) => method === "POST" && /^\/api\/import\/staged\/stage-\d+$/.test(url.pathname))
    .map(({ body }) => body as ProjectDataStagedImportOptions);

async function staged() {
  const transfer = useProjectDataTransferStore();
  const differences = useImportDifferencesStore();
  await transfer.loadImportFile(new File(["{}"], "export.json"));
  await eventually(() => expect(differences.rowsRead || differences.rowsError !== "").toBe(true));
  return { transfer, differences };
}

beforeEach(() => {
  mocks.confirmAction.mockClear();
  files = 0;
  rowsFail = false;
  server = new DifferencesServer(manyDifferences(1_240));
  harness = createStoreHarness(respond);
});

afterEach(async () => {
  await harness.cleanup();
});

describe("differences between this computer and the file", () => {
  it("counts all of them while a page is listed", async () => {
    const { differences } = await staged();
    expect([differences.rows.length, differences.total, differences.inScope]).toEqual([50, 1_240, 1_240]);
    await differences.loadMore();
    expect([differences.rows.length, differences.total, differences.hasMore]).toEqual([100, 1_240, true]);
  });

  it("imports the choices shown, for the rows not listed too", async () => {
    const { transfer, differences } = await staged();
    const [first, second] = differences.rows;
    differences.chooseAll("local");
    differences.chooseOne(first!, "file");
    differences.chooseScope({ projectId: "orchard", table: "knowledge" });
    differences.chooseAll("file");
    differences.chooseOne(second!, "file");
    const shown = server.rows.map((row) => chosenSide(differences.differences!, differences.choices, row));
    const { waiting, ...taken } = differences.taken!;
    await transfer.applyProjectDataImport();
    const [sent] = imports();
    expect(server.rows.map((row) => sideTaken(row, sent!))).toEqual(shown);
    expect([transfer.importResult?.taken, waiting]).toEqual([taken, 0]);
    expect([server.rows[1_000]!.newer, shown[1_000]]).toEqual(["file", "local"]);
    expect(mocks.confirmAction.mock.calls[0]![0].message).toContain(String(taken.file));
  });

  it("keeps the choices over another preview of the same rows, and drops them when the rows changed", async () => {
    const { transfer, differences } = await staged();
    differences.chooseAll("local");
    await transfer.previewProjectDataImport();
    expect([differences.rule, differences.choicesDropped]).toEqual(["local", false]);

    server.revision += 1;
    await transfer.previewProjectDataImport();
    expect([differences.rule, differences.choicesDropped]).toEqual(["newer", true]);
  });

  it("starts over with another file, also one with the same rows", async () => {
    const { transfer, differences } = await staged();
    differences.chooseAll("file");
    differences.chooseOne(differences.rows[0]!, "local");
    await transfer.loadImportFile(new File(["{}"], "other.json"));
    expect([differences.rule, differences.picked, differences.choicesDropped]).toEqual(["newer", 0, false]);
    transfer.discardImportFile();
    expect([differences.differences, differences.rows]).toEqual([null, []]);
  });

  it("previews again and imports nothing when another tab imported first", async () => {
    const { transfer, differences } = await staged();
    differences.chooseAll("file");
    server.revision += 1;
    await transfer.applyProjectDataImport();
    expect(transfer.importResult).toBeNull();
    expect(transfer.importNotice).not.toBe("");
    expect([differences.rule, differences.choicesDropped]).toEqual(["newer", true]);
  });

  it("imports nothing over a list that could not be read, until it is", async () => {
    rowsFail = true;
    const { transfer, differences } = await staged();
    await transfer.applyProjectDataImport();
    expect([transfer.importReady, imports()]).toEqual([false, []]);
    rowsFail = false;
    differences.reloadRows();
    await eventually(() => expect(transfer.importReady).toBe(true));
  });

  it("tells rows of an older preview apart from a failure", async () => {
    const { differences } = await staged();
    server.revision += 1;
    differences.chooseScope({ projectId: "hive" });
    await eventually(() => expect(differences.outdated).toBe(true));
  });

  it("offers the import only for something to write", async () => {
    server = new DifferencesServer([differenceRow(1, { newer: null })]);
    const { transfer, differences } = await staged();
    expect(transfer.importWrites).toBe(false);
    differences.chooseOne(differences.rows[0]!, "file");
    await nextTick();
    expect(transfer.importWrites).toBe(true);
  });

  it("asks and sends nothing about differences when there are none", async () => {
    server = new DifferencesServer([], { writesData: true });
    const transfer = useProjectDataTransferStore();
    await transfer.loadImportFile(new File(["{}"], "export.json"));
    await transfer.applyProjectDataImport();
    expect(imports()[0]).not.toHaveProperty("choices");
    expect(harness.calls.some(({ url }) => url.pathname.endsWith("/differences"))).toBe(false);
  });
});
