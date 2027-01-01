import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import type { ProjectDataImportPreview } from "@work-intelligence/core";
import { useProjectDataTransferStore } from "../../../apps/web/src/stores/project-data-transfer.js";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

const mocks = vi.hoisted(() => ({ confirmAction: vi.fn(async () => true) }));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction: mocks.confirmAction }));

const PREVIEW = "/api/import/staged/stage-1/preview";
const APPLY = "/api/import/staged/stage-1";
const FILE = [
  { id: "hive", name: "Hive" },
  { id: "orchard", name: "Orchard" },
];

let harness: ReturnType<typeof createStoreHarness>;
let refusal: Response | undefined;

const takeBackOf = (request: StoreRequest): string[] => (request.body as { takeBack?: string[] }).takeBack ?? [];

/** As the API plans the file: a deleted project stays out unless it is taken back, and the digest names the choice. */
function planned(takeBack: readonly string[]): ProjectDataImportPreview {
  return {
    outcome: "project_data_import_preview",
    planDigest: `plan:${[...takeBack].sort().join("+")}`,
    strategy: "newer-wins",
    additions: { projects: takeBack.length, sessions: takeBack.length * 10 },
    skipped: {},
    conflicts: {},
    updates: {},
    keptLocal: {},
    renumbered: {},
    replacedLocal: {},
    writesData: takeBack.length > 0,
    selectedProjects: FILE.map(({ id, name }) => ({
      id,
      name,
      sourceRootPath: `/work/${id}`,
      rootPath: `/work/${id}`,
      ...(takeBack.includes(id)
        ? { resolution: "new" }
        : { resolution: "conflict", deletedHere: { projects: 1, sessions: 10 } }),
    })),
    deletedAlone: {},
    remappedPaths: [],
    autoRemaps: [],
    conflictDetails: [],
    conflictDetailsTruncated: false,
    conflictGroups: [],
  };
}

function respond(request: StoreRequest): unknown {
  const { pathname } = request.url;
  if (pathname === "/api/import/staged") {
    const header = { schemaVersion: 91, exportedAt: "2026-09-27T00:00:00.000Z", scope: {}, projects: FILE };
    return jsonResponse({ stagingId: "stage-1", expiresAt: "", header, preview: planned([]) }, 201);
  }
  if (pathname === PREVIEW) return refusal ?? planned(takeBackOf(request));
  if (pathname === APPLY && request.method === "POST") {
    return { ...planned(takeBackOf(request)), outcome: "project_data_imported", importedAt: "", changed: true };
  }
  return {};
}

const sent = (path: string) =>
  harness.calls.filter(({ url, method }) => url.pathname === path && method === "POST").map(takeBackOf);

async function staged() {
  const store = useProjectDataTransferStore();
  await store.loadImportFile(new File(["{}"], "export.json"));
  return store;
}

const settled = (store: ReturnType<typeof useProjectDataTransferStore>) =>
  eventually(() => expect(store.importPreviewLoading).toBe(false));

beforeEach(() => {
  refusal = undefined;
  mocks.confirmAction.mockClear();
  harness = createStoreHarness(respond);
});

afterEach(async () => {
  await harness.cleanup();
});

describe("putting deleted projects back", () => {
  it("lists the deleted projects with none chosen", async () => {
    const store = await staged();
    expect(store.importProjectsDeletedHere.map(({ id }) => id)).toEqual(["hive", "orchard"]);
    expect(store.importTakeBack).toEqual([]);
    expect(sent(PREVIEW)).toEqual([]);
  });

  it("has no preview to import until the one with the choice is in, and keeps the list meanwhile", async () => {
    const store = await staged();
    store.choosePutBack("hive", true);
    await nextTick();
    expect([store.importPreview, store.importPreviewLoading]).toEqual([null, true]);
    expect(store.importProjectsDeletedHere).toHaveLength(2);
    await store.applyProjectDataImport();
    expect([mocks.confirmAction.mock.calls.length, sent(APPLY)]).toEqual([0, []]);

    await settled(store);
    expect(store.importPreview?.additions.sessions).toBe(10);
    expect(store.importProjectsDeletedHere).toHaveLength(2);
    expect([sent(PREVIEW), sent(APPLY)]).toEqual([[["hive"]], []]);
  });

  it("shows the preview of the last of several quick choices", async () => {
    const store = await staged();
    store.choosePutBack("hive", true);
    await nextTick();
    store.choosePutBack("orchard", true);
    await nextTick();
    store.choosePutBack("hive", false);
    await nextTick();
    await settled(store);
    expect(store.importPreview?.planDigest).toBe("plan:orchard");
  });

  it("keeps the preview asked for when the data here changes meanwhile", async () => {
    const store = await staged();
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (answer = resolve));
    harness.setResponder(async (request) => {
      await held;
      request.signal?.throwIfAborted();
      return respond(request);
    });
    store.choosePutBack("hive", true);
    await eventually(() => expect(sent(PREVIEW)).toEqual([["hive"]]));
    await harness.invalidateAll();
    answer();
    await settled(store);
    expect(store.importPreview?.planDigest).toBe("plan:hive");
    expect(store.importError).toBe("");
  });

  it("imports the choice that was previewed and says which projects it put back", async () => {
    const store = await staged();
    store.choosePutBack("orchard", true);
    await nextTick();
    await settled(store);
    await store.applyProjectDataImport();
    const [request] = harness.calls.filter(({ url }) => url.pathname === APPLY);
    expect(request?.body).toMatchObject({ takeBack: ["orchard"], expectedPlanDigest: "plan:orchard" });
    expect(store.importResultTakeBack).toEqual(["orchard"]);
    expect(store.importTakeBack).toEqual([]);
  });

  it("sends no project to put back when none is chosen", async () => {
    const store = await staged();
    await store.applyProjectDataImport();
    const [request] = harness.calls.filter(({ url }) => url.pathname === APPLY);
    expect(request?.body).not.toHaveProperty("takeBack");
    expect(store.importResultTakeBack).toEqual([]);
  });

  it("keeps the choice and offers no import when its preview fails, until it is asked for again", async () => {
    const store = await staged();
    refusal = jsonResponse({ error: "Fictional failure.", code: "internal_error" }, 500);
    store.choosePutBack("hive", true);
    await nextTick();
    await settled(store);
    expect(store.importPreview).toBeNull();
    expect(store.importError).not.toBe("");
    expect([store.importTakeBack, store.importProjectsDeletedHere.length]).toEqual([["hive"], 2]);

    refusal = undefined;
    await store.previewProjectDataImport();
    expect(store.importPreview?.planDigest).toBe("plan:hive");
  });

  it("forgets the choice with the file", async () => {
    const store = await staged();
    store.choosePutBack("hive", true);
    store.discardImportFile();
    expect([store.importTakeBack, store.importProjectsDeletedHere]).toEqual([[], []]);
  });
});
