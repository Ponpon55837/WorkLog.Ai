import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { useMetadataBackfillStore } from "../../../apps/web/src/stores/metadata-backfill.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { eventually } from "../../helpers/eventually.js";

const mocks = vi.hoisted(() => ({ showToast: vi.fn(), confirmAction: vi.fn(async () => true) }));

vi.mock("../../../apps/web/src/composables/useToast", () => ({
  useToast: () => ({ showToast: mocks.showToast }),
}));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction: mocks.confirmAction }));

interface FakeRequest {
  id: string;
  projectId?: string;
  status: string;
}

const listPath = "/api/backfill/metadata-requests";

let harness: ReturnType<typeof createStoreHarness>;
/** The server's requests, newest first. */
let requests: FakeRequest[];
let createAnswer: () => unknown;
let gate: Promise<void>;

function respond({ url, method, body }: StoreRequest): unknown {
  if (url.pathname === "/api/projects") {
    return ["project-1", "project-2"].map((id) => ({ id, rootPath: `/projects/${id}`, status: "tracked" }));
  }
  if (url.pathname === "/api/backfill/metadata/preview") {
    const id = url.searchParams.get("projectRoot")?.split("/").pop();
    return {
      outcome: "backfill_preview",
      ...(id ? { project: { id } } : {}),
      items: [{ sessionId: "session-1", gaps: ["verification"] }],
    };
  }
  if (url.pathname === listPath && method === "POST") return gate.then(createAnswer);
  if (url.pathname === listPath) {
    const projectId = url.searchParams.get("projectId") ?? undefined;
    const requestId = url.searchParams.get("requestId");
    const found = requests.filter((item) => item.projectId === projectId && (!requestId || item.id === requestId));
    return { outcome: "metadata_backfill_requests", requests: found.slice(0, 1) };
  }
  if (url.pathname.endsWith("/cancel") && method === "POST") {
    const request = requests.find((item) => url.pathname === `${listPath}/${item.id}/cancel`)!;
    request.status = "cancelled";
    return { outcome: "metadata_backfill_request_cancelled", request: { ...request } };
  }
  throw new Error(`Unexpected ${method} ${url.pathname} ${JSON.stringify(body)}`);
}

/** The answer of a create: the scope's open request, older than its newest ended one. */
function duplicateOf(id: string): () => unknown {
  return () => ({
    outcome: "metadata_backfill_request",
    duplicate: true,
    request: { ...requests.find((item) => item.id === id)! },
  });
}

/** Holds the next create's answer back until the returned function is called. */
function holdCreate(): () => void {
  let release = () => {};
  gate = new Promise((resolve) => {
    release = resolve;
  });
  return release;
}

async function scanned(projectId = "") {
  const store = useMetadataBackfillStore();
  await useProjectsStore().loadProjects();
  store.projectId = projectId;
  return store;
}

beforeEach(() => {
  requests = [
    { id: "newer-completed", status: "completed" },
    { id: "older-pending", status: "pending" },
    { id: "other-project", projectId: "project-2", status: "failed" },
  ];
  createAnswer = duplicateOf("older-pending");
  gate = Promise.resolve();
  harness = createStoreHarness(respond);
  mocks.showToast.mockClear();
});

afterEach(async () => {
  await harness.cleanup();
});

describe("metadata backfill request shown after a create", () => {
  it("shows the request the create answered with, not the newest one, and keeps it on refresh", async () => {
    const store = await scanned();
    await store.loadMetadataBackfillRequest();
    expect(store.metadataBackfillRequest?.id).toBe("newer-completed");

    await store.previewMetadataBackfill();
    expect(store.metadataBackfillRequest?.id).toBe("older-pending");
    expect(store.metadataBackfillRequestIsActive).toBe(true);

    await store.refreshMetadataBackfillRequest();
    expect(store.metadataBackfillRequest?.id).toBe("older-pending");
  });

  it("drops it when the user changes projects", async () => {
    const store = await scanned();
    await store.previewMetadataBackfill();

    // What the project filter does.
    store.projectId = "project-2";
    store.requestId = "";
    await store.loadMetadataBackfillRequest();

    expect(store.metadataBackfillRequest?.id).toBe("other-project");
  });

  it("cancels it and goes on showing it as cancelled", async () => {
    const store = await scanned();
    await store.previewMetadataBackfill();

    await store.cancelMetadataBackfillRequest();
    expect(harness.count(`${listPath}/older-pending/cancel`, "POST")).toBe(1);
    await store.refreshMetadataBackfillRequest();

    expect(store.metadataBackfillRequest).toMatchObject({ id: "older-pending", status: "cancelled" });
  });

  it("shows the new request a create made after the shown one was cancelled", async () => {
    const store = await scanned();
    await store.previewMetadataBackfill();
    await store.cancelMetadataBackfillRequest();
    createAnswer = () => {
      requests.unshift({ id: "created", status: "pending" });
      return { outcome: "metadata_backfill_request", duplicate: false, request: { ...requests[0]! } };
    };

    await store.previewMetadataBackfill();
    await store.refreshMetadataBackfillRequest();

    expect(store.requestId).toBe("created");
    expect(store.metadataBackfillRequest).toMatchObject({ id: "created", status: "pending" });
  });

  it("shows no request when none is needed, though an ended one was selected", async () => {
    const store = await scanned();
    store.requestId = "newer-completed";
    await store.loadMetadataBackfillRequest();
    createAnswer = () => ({ outcome: "metadata_backfill_not_needed", reason: "nothing" });

    await store.previewMetadataBackfill();

    expect(store.metadataBackfillRequest).toBeNull();
    expect(store.requestId).toBe("newer-completed");
  });

  it("replaces the request an Attention link selected once a create answers with another", async () => {
    requests.push({ id: "linked-failed", status: "failed" });
    const store = await scanned();
    store.requestId = "linked-failed";
    await store.loadMetadataBackfillRequest();
    expect(store.metadataBackfillRequest?.id).toBe("linked-failed");

    await store.previewMetadataBackfill();

    expect(store.requestId).toBe("older-pending");
    expect(store.metadataBackfillRequest?.id).toBe("older-pending");
  });

  it.each([
    ["a request", duplicateOf("older-pending")],
    ["nothing needed", () => ({ outcome: "metadata_backfill_not_needed", reason: "nothing" })],
  ])("leaves the new project alone when %s arrives late", async (_name, answer) => {
    const store = await scanned();
    createAnswer = answer;
    const release = holdCreate();
    const previewed = store.previewMetadataBackfill();
    await eventually(() => expect(harness.count(listPath, "POST")).toBe(1));

    store.projectId = "project-2";
    store.requestId = "";
    await store.loadMetadataBackfillRequest();
    release();
    await previewed;

    expect(store.requestId).toBe("");
    expect(store.metadataBackfillRequest?.id).toBe("other-project");
  });
});
