// A refused export says the same thing through the worker, the CLI and REST, in both languages.
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { BackupWorkerClient } from "../../apps/server/src/backup-worker-client.js";
import { runDatabaseCli } from "../../apps/server/src/cli-core.js";
import { projectExportRefusal, sendProjectDataTransferError } from "../../apps/server/src/http.js";
import {
  ProjectDataTransferError,
  WorkIntelligenceStore,
  type ProjectDataOversize,
} from "../../packages/storage/src/index.js";
import { finalizeInput, V } from "../helpers/write-bounds.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function world() {
  const directory = makeTemporaryDirectory("work-intelligence-oversize-");
  cleanups.push(() => rmSync(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const databasePath = join(directory, "work.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  cleanups.push(() => store.close());
  const root = join(directory, "orchard");
  store.updateProject(store.addProject("Orchard", root).id, { status: "tracked" });
  store.finalizeSession(finalizeInput(root, "k") as never);
  const db = new DatabaseSync(databasePath);
  db.prepare("UPDATE sessions SET summary = ?").run("w".repeat(V + 1));
  db.close();
  return { directory, databasePath, store };
}

const SAID = {
  "zh-TW":
    "沒有匯出：有 1 處超過匯入能接受的大小，匯出的檔案會無法匯入。「Synthetic k」 sessions[0].summary：2,000,001 字元（上限 2,000,000）。請縮短或刪除這些內容後再匯出，或改用整份備份。",
  "en-US":
    "Nothing was exported: 1 value is over what an import accepts, so the file could not be imported. “Synthetic k” sessions[0].summary: 2,000,001 characters (limit 2,000,000). Shorten or delete them and export again, or use a full backup.",
} as const;

describe("a refused export", () => {
  it("carries its list out of the worker", async () => {
    const { directory, databasePath, store } = world();
    const worker = new BackupWorkerClient(databasePath);
    cleanups.push(() => worker.close());
    const target = join(directory, "export.json");
    const error = await worker.exportProjectData(everyProject(store), target).then(
      () => undefined,
      (failure: unknown) => failure as ProjectDataTransferError,
    );
    expect(error).toBeInstanceOf(ProjectDataTransferError);
    expect(error!.limit).toBe("values");
    expect(error!.oversize).toMatchObject({ total: 1, items: [{ table: "sessions", column: "summary" }] });
    expect(existsSync(target)).toBe(false);
  });

  it("is worded once for the CLI and REST", async () => {
    const { directory, store } = world();
    const errors: string[] = [];
    const target = join(directory, "export.json");
    const code = await runDatabaseCli(["export", "--all", "--out", target], {
      invocationDirectory: directory,
      withStore: (task) => task(store),
      log: () => {},
      error: (message) => errors.push(message),
    });
    expect([code, existsSync(target)]).toEqual([1, false]);
    let refusal: ProjectDataTransferError | undefined;
    try {
      store.writeProjectDataExport(everyProject(store), target);
    } catch (error) {
      refusal = error as ProjectDataTransferError;
    }
    for (const language of ["zh-TW", "en-US"] as const) {
      let sent = "";
      let status = 0;
      const response = {
        writeHead: (value: number) => (status = value),
        end: (text: string) => (sent = text),
      };
      sendProjectDataTransferError(response as never, refusal, { projects: 1, language });
      expect(status).toBe(413);
      expect(JSON.parse(sent)).toEqual({ error: SAID[language], code: "payload_too_large" });
    }
    expect(errors.join("\n")).toContain("sessions[0].summary");
  });

  it("counts what it does not name, and speaks of more than one in the plural", () => {
    const one = {
      table: "work_events",
      index: 0,
      id: "e1",
      column: "summary",
      limit: "depth",
      size: 101,
      max: 100,
    } as const;
    const oversize: ProjectDataOversize = { total: 1_500, items: [one, one] };
    const refusal = new ProjectDataTransferError("export_too_large", "", "values", { oversize });
    expect(projectExportRefusal(refusal, 3, "en-US")).toBe(
      "Nothing was exported: 1,500 values are over what an import accepts, so the file could not be imported. " +
        "e1 work_events[0].summary: 101 levels (limit 100); e1 work_events[0].summary: 101 levels (limit 100). " +
        "And 1,498 more. Shorten or delete them and export again, or use a full backup.",
    );
    expect(projectExportRefusal(refusal, 3, "zh-TW")).toContain("另外還有 1,498 處。");
  });
});

describe("the remedy of a refused export", () => {
  it.each([
    [
      "zh-TW",
      "沒有匯出：有 1 處超過匯入能接受的大小，匯出的檔案會無法匯入。「Synthetic k」 work_events[0].summary：2,000,001 字元（上限 2,000,000）。請刪除該筆記錄後再匯出，或改用整份備份。",
    ],
    [
      "en-US",
      "Nothing was exported: 1 value is over what an import accepts, so the file could not be imported. “Synthetic k” work_events[0].summary: 2,000,001 characters (limit 2,000,000). Delete the record and export again, or use a full backup.",
    ],
  ] as const)("asks only for what works on a record nobody can edit (%s)", (language, said) => {
    const { directory, databasePath, store } = world();
    const target = join(directory, "export.json");
    const refusal = () => {
      try {
        store.writeProjectDataExport(everyProject(store), target);
      } catch (error) {
        return projectExportRefusal(error as ProjectDataTransferError, 1, language);
      }
      return undefined;
    };
    const db = new DatabaseSync(databasePath);
    db.prepare("UPDATE work_events SET summary = ?").run("w".repeat(V + 1));
    // With a Session's own text over a limit too, both can be done.
    expect(refusal()).toMatch(/請縮短或刪除這些內容|Shorten or delete them/);
    db.prepare("UPDATE sessions SET summary = 'Short.'").run();
    expect(refusal()).toBe(said);
    const { id } = db.prepare("SELECT id FROM sessions").get() as { id: string };
    db.close();
    store.setSessionVoid({ sessionId: id, voided: true, reason: "Too large." });
    store.deleteSession(id);
    expect(refusal()).toBeUndefined();
    expect(existsSync(target)).toBe(true);
  });
});
