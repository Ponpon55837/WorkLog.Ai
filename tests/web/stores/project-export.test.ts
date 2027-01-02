import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { nextTick } from "vue";
import { createStoreHarness, jsonResponse, type StoreRequest } from "../helpers/store-harness.js";
import { useProjectDataTransferStore } from "../../../apps/web/src/stores/project-data-transfer.js";
import { useProjectExportStore } from "../../../apps/web/src/stores/project-export.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { nextTask } from "../../helpers/waits.js";
import { eventually } from "../../helpers/eventually.js";

const CHOICE_KEY = "work-intelligence:export-projects";
const storage = new Map<string, string>();
let harness: ReturnType<typeof createStoreHarness>;
let listed: string[];

const settle = () => eventually(() => expect(useProjectExportStore().preview).toBeDefined());
const gone = () => jsonResponse({ code: "project_not_found", error: "Project not found" }, 404);
const idsOf = (request: StoreRequest) => (request.body as { projectIds: string[] }).projectIds;

/** A preview whose numbers name the set it was asked for: project-3 counts 8 (2^3), so no two sets share an answer. */
function previewOf(projectIds: string[]) {
  const sessions = projectIds.reduce((total, id) => total + 2 ** Number(id.split("-")[1]), 0);
  return {
    projectIds,
    counts: { sessions, knowledge: 0, knowledgePages: 0 },
    linksLeftOut: [],
    editedReports: 0,
  };
}

function answer(request: StoreRequest): unknown {
  const path = request.url.pathname;
  if (path === "/api/projects") return listed.map((id) => ({ id, name: `Project ${id}`, status: "tracked" }));
  if (path === "/api/export/projects") return { projects: listed.map((projectId) => ({ projectId, sessions: 5 })) };
  if (idsOf(request).some((id) => !listed.includes(id))) return gone();
  return path === "/api/export/preview" ? previewOf(idsOf(request)) : { exported: true };
}

function sentTo(path: string): string[][] {
  return harness.calls.filter((call) => call.url.pathname === path).map(idsOf);
}

async function openPage() {
  const store = useProjectExportStore();
  store.setActive(true);
  await useProjectsStore().loadProjects();
  return store;
}

beforeEach(() => {
  storage.clear();
  listed = ["project-1", "project-2", "project-3"];
  vi.stubGlobal("window", {
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
    },
    setTimeout: () => 0,
  });
  vi.stubGlobal("document", { createElement: () => ({ click: () => undefined }) });
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:fictional" }));
  harness = createStoreHarness(answer);
});

afterEach(async () => {
  await harness.cleanup();
  vi.unstubAllGlobals();
});

describe("what an export sends", () => {
  it("never asks anything about an empty choice, and does not read it as every project", async () => {
    const store = await openPage();
    await store.exportChosen();
    store.allChosen = true;
    store.clearChoice();
    await store.exportChosen();
    expect(store.exportCount).toBe(0);
    expect(sentTo("/api/export")).toEqual([]);
  });

  it.each([1, 2, 3])("sends exactly the %i chosen of 3, and shows the numbers of that set", async (size) => {
    const store = await openPage();
    const chosen = listed.slice(0, size);
    for (const id of [...chosen].reverse()) store.chooseProject(id, true);
    await settle();
    await store.exportChosen();
    expect(sentTo("/api/export")).toEqual([chosen]);
    expect(store.preview?.counts).toEqual(previewOf(chosen).counts);
  });

  it("sends the choice as it was at the press when it changes on the way", async () => {
    const store = await openPage();
    store.chooseProject("project-1", true);
    let finish: (value: unknown) => void = () => undefined;
    harness.setResponder((request) =>
      request.url.pathname === "/api/export" ? new Promise((resolve) => (finish = resolve)) : answer(request),
    );
    const exporting = store.exportChosen();
    store.chooseProject("project-2", true);
    await store.exportChosen();
    expect(store.exportCount).toBe(1);
    finish({ exported: true });
    await exporting;
    expect(sentTo("/api/export")).toEqual([["project-1"]]);
    expect(store.exportCount).toBe(2);
  });

  it("chooses the projects listed now, not ones added later", async () => {
    const store = await openPage();
    store.allChosen = true;
    listed.push("project-4");
    await harness.invalidateAll();
    expect(store.projects).toHaveLength(4);
    expect(store.chosenIds).toEqual(["project-1", "project-2", "project-3"]);
    expect(store.allChosen).toBe(false);
  });
});

describe("the numbers of the choice", () => {
  it("keeps a late answer for an earlier choice away from the current one", async () => {
    const answers = new Map<string, () => void>();
    const store = await openPage();
    harness.setResponder((request) => {
      if (request.url.pathname !== "/api/export/preview") return answer(request);
      return new Promise((resolve) => answers.set(idsOf(request).join(), () => resolve(answer(request))));
    });
    store.chooseProject("project-1", true);
    await eventually(() => expect(answers.size).toBe(1));
    store.chooseProject("project-2", true);
    await eventually(() => expect(answers.size).toBe(2));
    answers.get("project-1,project-2")!();
    await settle();
    answers.get("project-1")!();
    await nextTask();
    expect(store.preview).toEqual(previewOf(["project-1", "project-2"]));
  });

  it("shows no number while the new choice is unanswered, and none after it failed", async () => {
    const store = await openPage();
    store.chooseProject("project-1", true);
    await settle();
    harness.setResponder((request) =>
      request.url.pathname === "/api/export/preview"
        ? jsonResponse({ code: "internal_error", error: "x" }, 500)
        : answer(request),
    );
    store.chooseProject("project-2", true);
    await nextTick();
    expect(store.preview).toBeUndefined();
    await eventually(() => expect(store.previewFailed).toBe(true));
    expect(store.preview).toBeUndefined();
    harness.setResponder(answer);
    store.reloadPreview();
    await settle();
    expect(store.previewFailed).toBe(false);
  });

  it("asks once for the choice it settles on when several change together", async () => {
    const store = await openPage();
    for (const id of listed) store.chooseProject(id, true);
    await settle();
    expect(sentTo("/api/export/preview")).toEqual([listed]);
  });

  it("reads nothing while the page is closed", async () => {
    storage.set(CHOICE_KEY, JSON.stringify(["project-1"]));
    const store = await openPage();
    await settle();
    store.setActive(false);
    const before = harness.calls.length;
    store.chooseProject("project-2", true);
    await nextTick();
    expect(harness.calls).toHaveLength(before);
  });
});

describe("values nobody can read", () => {
  it("says how many the exported file carries, until the choice changes", async () => {
    const store = await openPage();
    const transfer = useProjectDataTransferStore();
    harness.setResponder((request) =>
      request.url.pathname === "/api/export"
        ? new Response("{}", { headers: { "x-work-intelligence-unreadable-cells": "3" } })
        : answer(request),
    );
    store.chooseProject("project-1", true);
    await store.exportChosen();
    expect(transfer.exportedUnreadable).toBe(3);
    store.chooseProject("project-2", true);
    expect(transfer.exportedUnreadable).toBe(0);
  });
});

describe("projects that change elsewhere", () => {
  it("drops a chosen project that was deleted and says so until the next change", async () => {
    const store = await openPage();
    store.allChosen = true;
    listed = ["project-1", "project-3"];
    await harness.invalidateAll();
    await nextTick();
    expect(store.chosenIds).toEqual(["project-1", "project-3"]);
    expect(store.goneCount).toBe(1);
    expect(JSON.parse(storage.get(CHOICE_KEY)!)).toEqual(["project-1", "project-3"]);
    store.chooseProject("project-1", false);
    expect(store.goneCount).toBe(0);
  });

  it.each(["preview", "export"])("reads the list again when the %s says a project is gone", async (asked) => {
    const store = await openPage();
    if (asked === "export") {
      store.allChosen = true;
      await settle();
    }
    listed = ["project-1", "project-3"];
    if (asked === "export") await store.exportChosen();
    else store.allChosen = true;
    await eventually(() => expect(store.goneCount).toBe(1));
    expect(store.chosenIds).toEqual(listed);
    await settle();
    expect(store.preview).toEqual(previewOf(listed));
  });

  it("keeps a renamed or paused project chosen under its new name", async () => {
    const store = await openPage();
    store.chooseProject("project-2", true);
    harness.setResponder((request) =>
      request.url.pathname === "/api/projects"
        ? [
            { id: "project-2", name: "Renamed", status: "paused" },
            { id: "project-1", name: "Other", status: "tracked" },
          ]
        : answer(request),
    );
    await harness.invalidateAll();
    expect(store.chosenProjects.map((project) => project.name)).toEqual(["Renamed"]);
    expect(store.goneCount).toBe(0);
  });
});

describe("the choice kept in this browser", () => {
  it("comes back on the next visit without the projects that no longer exist", async () => {
    storage.set(CHOICE_KEY, JSON.stringify(["project-2", "deleted", 7]));
    const store = await openPage();
    await nextTick();
    expect(store.chosenIds).toEqual(["project-2"]);
    expect(store.goneCount).toBe(1);
    store.chooseProject("project-1", true);
    await nextTick();
    expect(JSON.parse(storage.get(CHOICE_KEY)!)).toEqual(["project-2", "project-1"]);
  });

  it.each(["not json", "{}", "null", '"project-1"'])("starts empty when it holds %s", async (stored) => {
    storage.set(CHOICE_KEY, stored);
    expect((await openPage()).chosenIds).toEqual([]);
  });
});

it("shows the API's own sentence about rows that belong to nothing, and clears it when the choice changes", async () => {
  const store = await openPage();
  const sentence = "fictional table 3";
  store.chooseProject("project-1", true);
  harness.setResponder((request) =>
    request.url.pathname === "/api/export"
      ? jsonResponse({ code: "export_incomplete", error: sentence }, 409)
      : answer(request),
  );
  await store.exportChosen();
  expect(useProjectDataTransferStore().transferError).toBe(sentence);
  store.chooseProject("project-2", true);
  expect(useProjectDataTransferStore().transferError).toBe("");
});
