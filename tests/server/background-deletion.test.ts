import { readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BackupWorkerClient, type BackupWorkerClientOptions } from "../../apps/server/src/backup-worker-client.js";
import { BackupWorkerTimeoutError } from "../../apps/server/src/backup-worker-errors.js";
import { DeletionCatchUp } from "../../apps/server/src/deletion-catch-up.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { databaseName, isLongWriteAnnounced } from "../../packages/storage/src/database-open.js";
import { LATEST_SCHEMA_VERSION, type WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { finalize, LongWriteWorld, MARKER } from "../helpers/long-write.js";
import { freePort } from "../helpers/old-writer-barrier.js";
import { letPass } from "../helpers/waits.js";
import { eventually } from "../helpers/eventually.js";

/*
 * A permanent deletion runs in the background worker: the thread that answers requests has none of its work, and a
 * caller cannot tell the difference from the answer.
 */

interface Answer {
  readonly status: number;
  readonly body: Record<string, unknown>;
}
type Ask = (method: string, path: string, body?: object) => Promise<Answer>;

const worlds: LongWriteWorld[] = [];
const workers: BackupWorkerClient[] = [];
const servers: Server[] = [];
const DELETIONS = ["project", "session", "page"] as const;

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  for (const worker of workers.splice(0)) await worker.close();
  for (const world of worlds.splice(0)) await world.dispose();
});

/** A voided Session with the marker, a Session that stays, and a page of each kind. */
function fixture() {
  const world = new LongWriteWorld();
  worlds.push(world);
  const store = world.open();
  const { id: projectId, root: projectRoot } = world.project(store, "apiary");
  const active = finalize(store, projectRoot, "active").session.id;
  const voided = finalize(store, projectRoot, "voided", MARKER).session.id;
  store.setSessionVoid({ sessionId: voided, voided: true, reason: "Recorded as a test." });
  const page = (slug: string, own?: { title: string; question: string }) => {
    const asked = store.requestKnowledgePageUpdate({ projectRoot, slug, ...own });
    if (asked.outcome !== "knowledge_page_update_requested") throw new Error(asked.outcome);
    return asked.page.id;
  };
  const customPage = page("release-process", { title: "Release process", question: "How is a release prepared?" });
  const paths = {
    project: `/api/projects/${projectId}`,
    session: `/api/sessions/${voided}`,
    page: `/api/knowledge-pages/${customPage}`,
  };
  return { world, store, projectId, active, defaultPage: page("architecture"), paths };
}
type Fixture = ReturnType<typeof fixture>;

const CONFIRMED = {
  project: { confirmationName: "apiary" },
  session: { confirm: true },
  page: { confirm: true, expectedVersionCount: 0 },
} as const;

/** Not beside the database where backups go by default, so a worker that lost its settings writes elsewhere. */
function chosenBackups({ sandbox }: LongWriteWorld): string {
  return join(sandbox.root, "chosen", "backups");
}

function newWorker({ world }: Fixture, options?: BackupWorkerClientOptions): BackupWorkerClient {
  return new BackupWorkerClient(
    world.databasePath,
    { directory: chosenBackups(world) },
    LATEST_SCHEMA_VERSION,
    options,
  );
}

function workerOf(made: Fixture, options?: BackupWorkerClientOptions): BackupWorkerClient {
  const worker = newWorker(made, options);
  workers.push(worker);
  return worker;
}

async function serve(store: WorkIntelligenceStore, backgroundStore?: BackupWorkerClient): Promise<Ask> {
  const server = createServer(createApiHandler(store, backgroundStore ? { backgroundStore } : {}));
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return asker(port);
}

function asker(port: number): Ask {
  return async (method, path, body) => {
    const answer = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: answer.status, body: (await answer.json()) as Record<string, unknown> };
  };
}

/** Holds the write lock, so no deletion is committed until `end`. */
function lingeringWriter({ world }: Fixture): { end(): void } {
  const db = new DatabaseSync(world.databasePath);
  db.exec("BEGIN IMMEDIATE");
  return { end: () => db.close() };
}

/** Reads and does not end, so the WAL cannot be emptied and no rewrite is finished until `end`. */
function lingeringReader({ world }: Fixture): { end(): void } {
  const db = new DatabaseSync(world.databasePath, { readOnly: true });
  db.exec("BEGIN");
  db.prepare("SELECT COUNT(*) FROM projects").get();
  return { end: () => db.close() };
}

function kill(worker: BackupWorkerClient): void {
  const { lifetime } = worker as unknown as { lifetime?: { child: { kill(signal: NodeJS.Signals): boolean } } };
  if (!lifetime?.child.kill("SIGKILL")) throw new Error("There was no worker to kill.");
}

describe("a permanent deletion in the background worker", () => {
  it.each(DELETIONS)(
    "deletes a %s there, says so meanwhile, and leaves nothing for the API's own store",
    async (kind) => {
      const made = fixture();
      const own = (["deleteProject", "deleteSession", "deleteKnowledgePage"] as const).map((name) =>
        vi.spyOn(made.store, name),
      );
      const worker = workerOf(made);
      const ask = await serve(made.store, worker);
      expect((await ask("GET", "/api/projects")).body).toHaveLength(1);

      const deleting = ask("DELETE", made.paths[kind], CONFIRMED[kind]);
      await eventually(() => expect(worker.activity()).toEqual(["deletion"]), { interval: 1 });
      const { status, body } = await deleting;

      expect(status).toBe(200);
      expect(body).toMatchObject({ fileRewritten: true });
      expect(worker.activity()).toEqual([]);
      expect(worker as unknown as object).toMatchObject({ lifetime: { heavy: true } });
      for (const method of own) expect(method).not.toHaveBeenCalled();
      expect(made.world.markerInFile()).toBe(kind === "page");
      // What the API remembers of the records follows the other process.
      expect((await ask("GET", "/api/projects")).body).toHaveLength(kind === "project" ? 0 : 1);
      expect((await ask("DELETE", made.paths[kind], CONFIRMED[kind])).status).toBe(404);
      if (kind === "project") expect(readdirSync(chosenBackups(made.world))).toContain(body.backupFileName);
    },
  );

  it("has what the API remembers follow, and open pages told, when a project is gone", async () => {
    const made = fixture();
    const { root } = made.world.project(made.store, "orchard");
    made.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "decided",
      title: "Synthetic decision",
      summary: "Synthetic summary.",
      changedFiles: ["src/fixture.ts"],
      workSummary: { outcomes: [], scope: [], decisions: ["Synthetic decision"], verification: [], nextSteps: [] },
    });
    const { id } = made.store.listProjects().find(({ name }) => name === "orchard")!;
    const ask = await serve(made.store, workerOf(made));
    const backlog = async () => (await ask("GET", "/api/knowledge/candidates")).body.backlog;
    expect(await backlog()).toHaveLength(1);

    const { port } = servers.at(-1)!.address() as { port: number };
    const stop = new AbortController();
    const events = await fetch(`http://127.0.0.1:${port}/api/events`, { signal: stop.signal });
    const told = (async () => {
      let text = "";
      for await (const chunk of events.body!) {
        text += Buffer.from(chunk).toString();
        if (text.includes("event: changed")) return true;
      }
      return false;
    })();
    expect((await ask("DELETE", `/api/projects/${id}`, { confirmationName: "orchard" })).status).toBe(200);
    expect(await told).toBe(true);
    stop.abort();
    expect(await backlog()).toEqual([]);
  }, 40_000);

  it("answers each refusal with the status, code and text of a deletion on the API's own thread", async () => {
    const refusals: Record<string, (made: Fixture) => [path: string, body: object]> = {
      project_not_found: () => ["/api/projects/none", CONFIRMED.project],
      project_name_mismatch: ({ paths }) => [paths.project, { confirmationName: "other" }],
      project_backup_failed: ({ paths, world }) => {
        rmSync(world.backupDirectory, { recursive: true, force: true });
        writeFileSync(world.backupDirectory, "a file where the backup folder should be");
        writeFileSync(dirname(chosenBackups(world)), "a file where the backup folder should be");
        return [paths.project, CONFIRMED.project];
      },
      project_delete_failed: ({ paths, world }) => {
        refuseInFile(world.databasePath, "projects");
        return [paths.project, CONFIRMED.project];
      },
      session_not_found: () => ["/api/sessions/none", CONFIRMED.session],
      session_not_voided: ({ active }) => [`/api/sessions/${active}`, CONFIRMED.session],
      knowledge_page_not_found: () => ["/api/knowledge-pages/none", CONFIRMED.page],
      knowledge_page_changed: ({ paths }) => [paths.page, { confirm: true, expectedVersionCount: 3 }],
      knowledge_page_default: ({ defaultPage }) => [`/api/knowledge-pages/${defaultPage}`, CONFIRMED.page],
      session_delete_failed: ({ paths, world }) => {
        refuseInFile(world.databasePath, "sessions");
        return [paths.session, CONFIRMED.session];
      },
      internal_error: ({ paths, world }) => {
        refuseInFile(world.databasePath, "knowledge_pages");
        return [paths.page, CONFIRMED.page];
      },
    };
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    for (const [code, refuse] of Object.entries(refusals)) {
      const [own, background] = [fixture(), fixture()];
      const [ownAnswer, answer] = await Promise.all([
        serve(own.store).then((ask) => ask("DELETE", ...refuse(own))),
        serve(background.store, workerOf(background)).then((ask) => ask("DELETE", ...refuse(background))),
      ]);
      expect(answer, code).toEqual(ownAnswer);
      expect(answer.body.code, code).toBe(code);
      expect(background.store.getProjectById(background.projectId), code).toBeDefined();
    }
  }, 60_000);

  it("answers an error when the worker dies before the deletion is done, which then changed nothing", async () => {
    const made = fixture();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const deletions = { deletionStarted: vi.fn(), deletionEnded: vi.fn() };
    const worker = workerOf(made, { deletions });
    const ask = await serve(made.store, worker);
    const writer = new DatabaseSync(made.world.databasePath);
    writer.exec("BEGIN IMMEDIATE");
    const deleting = worker.deleteSession(made.paths.session.split("/").at(-1)!).catch((error: unknown) => error);
    await letPass(1_500, "a deletion that could end by then would have");
    expect(worker.activity()).toEqual(["deletion"]);
    kill(worker);
    expect(await deleting).toBeInstanceOf(Error);
    writer.exec("ROLLBACK");
    writer.close();

    expect(deletions.deletionStarted).toHaveBeenCalledOnce();
    expect(deletions.deletionEnded).toHaveBeenCalledOnce();
    expect(made.store.owesFileRewrite()).toBe(false);
    expect((await ask("GET", made.paths.session)).status).toBe(200);
    expect(await ask("DELETE", made.paths.session, CONFIRMED.session)).toMatchObject({ status: 200 });
  }, 40_000);

  it("answers an error when the worker dies after the deletion is done, and has the file rewritten at once", async () => {
    const made = fixture();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const catchUp = new DeletionCatchUp(made.store, newWorker(made));
    const worker = workerOf(made, { deletions: catchUp });
    const ask = await serve(made.store, worker);
    const reader = lingeringReader(made);
    const deleting = ask("DELETE", made.paths.session, CONFIRMED.session);
    await eventually(async () => expect((await ask("GET", made.paths.session)).status).toBe(404));
    kill(worker);

    expect(await deleting).toMatchObject({ status: 500, body: { code: "internal_error" } });
    expect(made.world.markerInFile()).toBe(true);
    reader.end();
    await eventually(() => expect(made.store.owesFileRewrite()).toBe(false));
    expect(made.world.markerInFile()).toBe(false);
    expect((await ask("DELETE", made.paths.session, CONFIRMED.session)).body.code).toBe("session_not_found");
    await catchUp.stop();
  }, 60_000);

  it("has the running API pay at once what a deletion behind a reader still owes", async () => {
    const made = fixture();
    const port = await freePort();
    const environment = { WORK_INTELLIGENCE_PORT: String(port) };
    const api = made.world.sandbox.spawnEntry("apps/server/src/index.ts", [], environment);
    await api.waitForLine(/listening on/);
    const reader = lingeringReader(made);
    const answer = await asker(port)("DELETE", made.paths.session, CONFIRMED.session);
    expect(answer).toMatchObject({ status: 200, body: { fileRewritten: false } });
    reader.end();
    await api.waitForLine(/was rewritten after an interrupted permanent deletion/);
    expect(made.store.owesFileRewrite()).toBe(false);
    expect(made.world.markerInFile()).toBe(false);
  }, 60_000);
});

/*
 * One worker, two deletions, the second waiting for the first, whose worker ends before it answers. Then each is either
 *   not committed and all there,   or   committed, its text in the file only while a rewrite is owed.
 * The worker takes them in turn, so the second is never begun.
 */
describe("a deletion that waits behind one that does not end", () => {
  /** Never reached: the test itself lets the time run out, so no machine is too slow for what comes before. */
  const LIMIT_MS = 654_321;
  const OTHER_MARKER = "wvkqjzx".repeat(6);

  it.each([
    { ends: "runs out of time before it is committed", timesOut: true, committed: false },
    { ends: "runs out of time after it is committed", timesOut: true, committed: true },
    { ends: "is committed and has its worker killed", timesOut: false, committed: true },
  ])(
    "is untouched when the first $ends, and both can be asked for again",
    async ({ timesOut, committed }) => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const made = fixture();
      const orchard = made.world.project(made.store, "orchard");
      const inOrchard = `/api/sessions/${finalize(made.store, orchard.root, "first", OTHER_MARKER).session.id}`;
      const catchUp = new DeletionCatchUp(made.store, newWorker(made));
      const options: BackupWorkerClientOptions = { deletions: catchUp };
      const worker = workerOf(made, options);
      const ask = await serve(made.store, worker);
      const before = [await ask("GET", inOrchard), await ask("GET", made.paths.session)];
      // The worker has started and opened its store, so the limit is the deletion's own.
      await expect(worker.deleteSession("none")).rejects.toMatchObject({ code: "session_not_found" });
      const backupsOfOrchard = () =>
        readdirSync(chosenBackups(made.world))
          .filter((name) => name.endsWith(".sqlite"))
          .filter((name) => {
            const backup = new DatabaseSync(join(chosenBackups(made.world), name), { readOnly: true });
            try {
              expect(backup.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
              return backup.prepare("SELECT 1 FROM projects WHERE id = ?").get(orchard.id) !== undefined;
            } finally {
              backup.close();
            }
          });

      if (timesOut) options.operationTimeoutMs = LIMIT_MS;
      let runOut: (() => void) | undefined;
      const start = setTimeout;
      vi.stubGlobal("setTimeout", (run: () => void, delay?: number) => {
        if (delay === LIMIT_MS) runOut ??= run;
        return start(run, delay);
      });
      const inTheWay = committed ? lingeringReader(made) : lingeringWriter(made);
      const first = worker.deleteProject(orchard.id, "orchard").catch((error: unknown) => error);
      await letPass(200, "the first deletion is begun before the second is sent");
      const second = worker.deleteSession(made.paths.session.split("/").at(-1)!).catch((error: unknown) => error);
      if (committed) {
        await eventually(async () => expect((await ask("GET", inOrchard)).status).toBe(404));
      }
      if (timesOut) runOut!();
      else kill(worker);
      vi.unstubAllGlobals();
      const [firstEnd, secondEnd] = await Promise.all([first, second]);

      expect(firstEnd instanceof BackupWorkerTimeoutError).toBe(timesOut);
      for (const end of [firstEnd, secondEnd]) expect(end).toBeInstanceOf(Error);
      expect(secondEnd).not.toBeInstanceOf(BackupWorkerTimeoutError);
      expect(made.store.owesFileRewrite()).toBe(committed);
      expect(made.world.markerInFile(OTHER_MARKER)).toBe(true);
      if (committed) expect(backupsOfOrchard()).toHaveLength(1);
      inTheWay.end();
      expect((await ask("GET", inOrchard)).status).toBe(committed ? 404 : 200);
      if (!committed) expect(await ask("GET", inOrchard)).toEqual(before[0]);
      expect(await ask("GET", made.paths.session)).toEqual(before[1]);

      // What is owed is paid with nobody asking; the text of what was not deleted is not lost with it.
      await eventually(() => expect(made.store.owesFileRewrite()).toBe(false));
      expect(made.world.markerInFile(OTHER_MARKER)).toBe(!committed);
      expect(made.world.markerInFile()).toBe(true);

      options.operationTimeoutMs = undefined;
      const again = await ask("DELETE", `/api/projects/${orchard.id}`, { confirmationName: "orchard" });
      expect(again).toMatchObject(
        committed
          ? { status: 404, body: { code: "project_not_found" } }
          : { status: 200, body: { fileRewritten: true } },
      );
      expect(await ask("DELETE", made.paths.session, CONFIRMED.session)).toMatchObject({
        status: 200,
        body: { fileRewritten: true },
      });
      expect([OTHER_MARKER, MARKER].filter((text) => made.world.markerInFile(text))).toEqual([]);
      expect(backupsOfOrchard().length).toBeGreaterThan(0);
      await catchUp.stop();
    },
    90_000,
  );
});

describe("the catch-up of owed rewrites", () => {
  function heldCatchUp() {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const running: Array<{ resolve(finished: boolean): void; reject(error: Error): void }> = [];
    const finishOwedDeletion = vi.fn(
      () => new Promise<boolean>((resolve, reject) => running.push({ resolve, reject })),
    );
    const interrupt = vi.fn(() => running.at(-1)?.reject(new Error("killed")));
    const worker = { finishOwedDeletion, interrupt, stopNow: async () => undefined };
    return { catchUp: new DeletionCatchUp({ owesFileRewrite: () => true }, worker), finishOwedDeletion, running, said };
  }
  const settled = () => new Promise((wake) => setImmediate(wake));

  it("looks once more when it was asked while it ran, however often", async () => {
    const { catchUp, finishOwedDeletion, running } = heldCatchUp();
    for (let asked = 0; asked < 3; asked += 1) catchUp.start();
    expect(finishOwedDeletion).toHaveBeenCalledTimes(1);
    running[0]!.resolve(true);
    await settled();
    expect(finishOwedDeletion).toHaveBeenCalledTimes(2);
    running[1]!.resolve(true);
    await settled();
    expect(finishOwedDeletion).toHaveBeenCalledTimes(2);

    catchUp.start();
    expect(finishOwedDeletion).toHaveBeenCalledTimes(3);
    const stopped = catchUp.stop();
    catchUp.start();
    running[2]!.resolve(true);
    await stopped;
    expect(finishOwedDeletion).toHaveBeenCalledTimes(3);
  });

  it("gives way to deletions without a word, and looks again after the last of them", async () => {
    const { catchUp, finishOwedDeletion, said } = heldCatchUp();
    catchUp.start();
    catchUp.deletionStarted();
    catchUp.deletionStarted();
    await settled();
    catchUp.start();
    catchUp.deletionEnded();
    await settled();
    expect(finishOwedDeletion).toHaveBeenCalledTimes(1);
    expect(said).not.toHaveBeenCalled();
    catchUp.deletionEnded();
    expect(finishOwedDeletion).toHaveBeenCalledTimes(2);
  });

  it("does not have a deletion refused that arrives while it holds the database", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const made = fixture();
    const catchUp = new DeletionCatchUp(made.store, newWorker(made));
    const ask = await serve(made.store, workerOf(made, { deletions: catchUp }));
    const debt = new DatabaseSync(made.world.databasePath);
    debt.exec("UPDATE change_revisions SET rewrite_owed_revision = data_revision");
    debt.close();
    const reader = lingeringReader(made);
    catchUp.start();
    await eventually(() => expect(isLongWriteAnnounced(databaseName(made.world.databasePath))).toBe(true));
    const deleting = ask("DELETE", made.paths.session, CONFIRMED.session);
    await eventually(async () => expect((await ask("GET", made.paths.session)).status).toBe(404));
    reader.end();
    expect(await deleting).toMatchObject({ status: 200, body: { fileRewritten: true } });
    expect(made.store.owesFileRewrite()).toBe(false);
    await catchUp.stop();
  }, 40_000);
});

function refuseInFile(databasePath: string, table: "projects" | "sessions" | "knowledge_pages"): void {
  const db = new DatabaseSync(databasePath);
  db.exec(
    `CREATE TRIGGER refuse_deletion BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT, 'synthetic detail'); END`,
  );
  db.close();
}
