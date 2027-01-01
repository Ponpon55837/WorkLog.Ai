import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runDatabaseCli, type DatabaseCliDependencies } from "../../apps/server/src/cli-core.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import type { DisplayLanguage } from "../../scripts/entry/display-language.mjs";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const byteLimit = vi.hoisted(() => ({ value: 256 * 1024 * 1024 }));

vi.mock("@work-intelligence/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../packages/core/src/index.js")>()),
  MAX_PROJECT_DATA_ROWS: 6,
}));

vi.mock("../../apps/server/src/http.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../apps/server/src/http.js")>();
  return Object.defineProperty({ ...original }, "MAX_PROJECT_IMPORT_BYTES", {
    get: () => byteLimit.value,
    enumerable: true,
  });
});

const roots: string[] = [];
const stores: WorkIntelligenceStore[] = [];
const servers: Server[] = [];

/** Alpha holds three rows (project, Session, event) and Beta six, so only Alpha fits under the limit of 6. */
function fixture() {
  const root = makeTemporaryDirectory("work-intelligence-export-refusal-");
  roots.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const [alpha, beta] = [
    ["Alpha", 1],
    ["Beta", 3],
  ].map(([name, sessions]) => {
    const projectRoot = join(root, String(name));
    const project = store.addProject(String(name), projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    for (let index = 0; index < Number(sessions); index += 1) {
      store.finalizeSession({
        projectRoot,
        idempotencyKey: `${name}-${index}`,
        title: `${name} Session ${index}`,
        summary: "Synthetic.",
      });
    }
    return project.id;
  });
  return { root, store, alpha: alpha as string, beta: beta as string };
}

async function listen(store: WorkIntelligenceStore): Promise<string> {
  const server = createServer(createApiHandler(store));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  return `http://127.0.0.1:${address.port}`;
}

function exportRequest(baseUrl: string, language: DisplayLanguage, body: object): Promise<Response> {
  return fetch(`${baseUrl}/api/export`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-work-intelligence-locale": language },
    body: JSON.stringify(body),
  });
}

async function cliExport(
  store: WorkIntelligenceStore,
  root: string,
  args: string[],
  language: DisplayLanguage = "zh-TW",
): Promise<{ code: number; errors: string }> {
  const errors: string[] = [];
  const dependencies: DatabaseCliDependencies = {
    invocationDirectory: root,
    language,
    withStore: <T>(task: (active: WorkIntelligenceStore) => T) => task(store),
    log: () => undefined,
    error: (message) => errors.push(message),
  };
  const code = await runDatabaseCli(["export", ...args], dependencies);
  return { code, errors: errors.join("\n") };
}

const jsonFiles = (root: string): string[] => readdirSync(root).filter((name) => name.includes(".json"));

afterEach(async () => {
  byteLimit.value = 256 * 1024 * 1024;
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()));
  for (const store of stores.splice(0)) store.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("REST export over the row limit, without a background child", () => {
  it.each([
    ["zh-TW" as const, "資料超過 6 筆，匯出的檔案會無法匯入。請分成幾次匯出，每次少選幾個專案，或用整份備份。"],
    [
      "en-US" as const,
      "The data has more than 6 records, so the exported file could not be imported. Export fewer projects at a time, or use a full backup.",
    ],
  ])("answers 413 with the reason in %s", async (language, message) => {
    const { store, alpha, beta } = fixture();
    const response = await exportRequest(await listen(store), language, { projectIds: [alpha, beta] });

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({ code: "payload_too_large", error: message });
  });

  it("does not suggest fewer projects when one project was asked for, and exports one that fits", async () => {
    const { store, alpha, beta } = fixture();
    const baseUrl = await listen(store);

    const refused = await exportRequest(baseUrl, "zh-TW", { projectIds: [beta] });
    expect(await refused.json()).toMatchObject({
      error: "資料超過 6 筆，匯出的檔案會無法匯入。請改用整份備份。",
    });
    expect((await exportRequest(baseUrl, "zh-TW", { projectIds: [alpha] })).status).toBe(200);
  });
});

describe("REST export over the byte limit", () => {
  it("answers 413 instead of a file that an import refuses", async () => {
    const { store, alpha } = fixture();
    const baseUrl = await listen(store);
    byteLimit.value = 100;

    const refused = await exportRequest(baseUrl, "en-US", { projectIds: [alpha] });

    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({
      error: "The file is larger than 256 MiB, so it could not be imported after export. Use a full backup.",
    });
  });
});

describe("CLI export over an import limit", () => {
  it("says the data has too many records and leaves no file", async () => {
    const { store, root } = fixture();
    const result = await cliExport(store, root, ["--all", "--out", "all.json"]);

    expect(result.code).toBe(1);
    expect(result.errors).toContain(
      "資料超過 6 筆，匯出的檔案會無法匯入。請分成幾次匯出，每次少選幾個專案，或用整份備份。",
    );
    expect(jsonFiles(root)).toEqual([]);
  });

  it("exports one project that fits", async () => {
    const { store, root } = fixture();

    expect((await cliExport(store, root, ["--project", "Alpha", "--out", "alpha.json"])).code).toBe(0);
    expect(jsonFiles(root)).toEqual(["alpha.json"]);
  });

  it("stops writing at the byte limit, as the REST export does, and leaves no file", async () => {
    const { store, root } = fixture();
    byteLimit.value = 100;
    const write = vi.spyOn(store, "writeProjectDataExport");

    const result = await cliExport(store, root, ["--project", "Alpha", "--out", "alpha.json"], "en-US");

    expect(write.mock.calls[0]?.[2]).toBe(100);
    expect(write.mock.results[0]?.type).toBe("throw");
    expect(result.errors).toContain(
      "The file is larger than 256 MiB, so it could not be imported after export. Use a full backup.",
    );
    expect(jsonFiles(root)).toEqual([]);
  });

  it("never overwrites an existing file", async () => {
    const { store, root } = fixture();
    const target = join(root, "kept.json");
    writeFileSync(target, "kept");

    expect((await cliExport(store, root, ["--all", "--out", "kept.json"])).code).toBe(1);
    expect(existsSync(target) && readFileSync(target, "utf8")).toBe("kept");
  });
});
