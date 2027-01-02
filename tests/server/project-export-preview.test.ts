// What an export would hold and leave out, over REST, and a choice of no project on every way in.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runDatabaseCli } from "../../apps/server/src/cli-core.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const root = makeTemporaryDirectory("work-intelligence-export-preview-");
let store: WorkIntelligenceStore;
let server: Server;
let projectIds: [string, string];

beforeAll(async () => {
  store = new WorkIntelligenceStore(join(root, "source.sqlite"));
  const made = ["alpha", "beta"].map((name) => {
    const projectRoot = join(root, name);
    mkdirSync(projectRoot);
    const { id } = store.addProject(name, projectRoot);
    store.updateProject(id, { status: "tracked" });
    const work = store.finalizeSession({ projectRoot, idempotencyKey: name, title: name, summary: "Synthetic." });
    if (work.outcome !== "finalized") throw new Error("Expected a Session.");
    return { id, session: work.session.id };
  });
  store.linkSessions(
    {
      sessionId: made[0]!.session,
      relatedSessionId: made[1]!.session,
      relation: "related",
      linked: true,
    },
    "agent",
  );
  projectIds = [made[0]!.id, made[1]!.id];
  server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  store.close();
  rmSync(root, { recursive: true, force: true });
});

async function api(path: string, body?: unknown): Promise<{ status: number; body: unknown }> {
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  const response = await fetch(`http://127.0.0.1:${address.port}${path}`, {
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
    headers: { "content-type": "application/json" },
  });
  return { status: response.status, body: await response.json() };
}

describe("the numbers before an export", () => {
  it("counts each project's records, and the voided ones among them", async () => {
    const counts = { sessions: 1, knowledge: 0, knowledgePages: 0 };
    const answer = (voided: (projectId: string) => number) => ({
      status: 200,
      body: {
        projects: [...projectIds]
          .sort()
          .map((projectId) => ({ projectId, ...counts, voidedSessions: voided(projectId) })),
      },
    });
    expect(await api("/api/export/projects")).toEqual(answer(() => 0));
    const sessionId = store.listSessions({ projectId: projectIds[0] })[0]!.id;
    store.setSessionVoid({ sessionId, voided: true, reason: "Recorded twice" });
    expect(await api("/api/export/projects")).toEqual(answer((projectId) => (projectId === projectIds[0] ? 1 : 0)));
    store.setSessionVoid({ sessionId, voided: false });
  });

  it("says what the chosen projects hold and leave out", async () => {
    expect(await api("/api/export/preview", { projectIds: [projectIds[0]] })).toEqual({
      status: 200,
      body: {
        projectIds: [projectIds[0]],
        counts: { sessions: 1, knowledge: 0, knowledgePages: 0 },
        linksLeftOut: [{ projectId: projectIds[1], links: 1 }],
        editedReports: 0,
      },
    });
  });

  it("answers 404 with every project that is gone", async () => {
    const { status, body } = await api("/api/export/preview", { projectIds: ["gone-one", projectIds[0], "gone-two"] });
    expect(status).toBe(404);
    expect(body).toMatchObject({ code: "project_not_found", error: expect.stringMatching(/gone-one.*gone-two/) });
  });
});

describe("values nobody can read", () => {
  const exported = async (): Promise<[header: string | null, file: string]> => {
    const { port } = server.address() as { port: number };
    const response = await fetch(`http://127.0.0.1:${port}/api/export`, {
      method: "POST",
      body: JSON.stringify({ projectIds: [projectIds[0]] }),
      headers: { "content-type": "application/json" },
    });
    return [response.headers.get("x-work-intelligence-unreadable-cells"), await response.text()];
  };
  const printed = async (language: "zh-TW" | "en-US"): Promise<string[]> => {
    const lines: string[] = [];
    const code = await runDatabaseCli(["export", "--project", "alpha"], {
      invocationDirectory: makeTemporaryDirectory("cli-", root),
      withStore: (task) => task(store),
      log: (line) => lines.push(line),
      error: (line) => lines.push(line),
      language,
    });
    expect(code).toBe(0);
    return lines;
  };

  it("are counted by the export that writes them, over REST and on the command line", async () => {
    expect((await exported())[0]).toBe("0");
    expect(await printed("en-US")).toHaveLength(1);

    const { work_summary_json: intact } = store.databaseHandle
      .prepare("SELECT work_summary_json FROM sessions WHERE project_id = ?")
      .get(projectIds[0]) as { work_summary_json: string };
    const damage = store.databaseHandle.prepare("UPDATE sessions SET work_summary_json = ? WHERE project_id = ?");
    damage.run('{"torn', projectIds[0]);
    const [count, file] = await exported();
    expect(count).toBe("1");
    expect(JSON.parse(file).tables.sessions[0].work_summary_json).toBe('{"torn');
    expect((await printed("zh-TW"))[1]).toContain("有 1 處讀不出來");
    expect((await printed("en-US"))[1]).toContain("1 in the exported data cannot be read");
    damage.run(intact, projectIds[0]);
  });
});

describe("a choice of no project", () => {
  it.each(["/api/export", "/api/export/preview"])("is refused by %s, and is not every project", async (path) => {
    const { status, body } = await api(path, { projectIds: [] });
    expect(status).toBe(400);
    expect(body).toMatchObject({ code: "invalid_input" });
  });

  it("asks the preview for the ids, where the export's empty body means a full backup", async () => {
    expect((await api("/api/export/preview", {})).status).toBe(400);
  });

  it.each([["--project"], ["--project="], ["--project", ""]])(
    "is refused by the command line: %s %s",
    async (...args) => {
      const directory = makeTemporaryDirectory("cli-", root);
      const code = await runDatabaseCli(["export", ...args], {
        invocationDirectory: directory,
        withStore: (task) => task(store),
        log: () => undefined,
        error: () => undefined,
      });
      expect(code).not.toBe(0);
      expect(readdirSync(directory)).toEqual([]);
    },
  );
});
