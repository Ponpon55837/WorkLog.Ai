// #637: GET /api/insights/hotspots/sessions lists the Sessions its hotspot row counts.
import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

const resources: Array<{ server: Server; store: WorkIntelligenceStore; roots: string[] }> = [];

afterEach(async () => {
  for (const { server, store, roots } of resources.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    for (const root of roots) rmSync(root, { recursive: true, force: true });
  }
});

async function startApi() {
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  const projects = ["one", "two"].map((name) => {
    const root = mkdtempSync(join(tmpdir(), "hotspot-route-fictional-"));
    const project = store.addProject(`Fictional ${name}`, root);
    store.updateProject(project.id, { status: "tracked" });
    return { id: project.id, root };
  });
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  resources.push({ server, store, roots: projects.map((project) => project.root) });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  const request = async (path: string, body?: object, method = "POST") => {
    const init = body && {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    };
    const response = await fetch(`http://127.0.0.1:${address.port}${path}`, init);
    expect(response.status, path).toBe(200);
    return (await response.json()) as Record<string, unknown>;
  };
  return { request, projects };
}

const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

describe("REST hotspot Sessions", () => {
  it("lists the Sessions its row counts, in the period and over all time", async () => {
    const { request, projects } = await startApi();
    const [one, two] = projects;
    const finalize = async (key: string, days: number, changedFiles = ["src/window.ts"], root = one!.root) => {
      const saved = await request("/api/work/finalize", {
        projectRoot: root,
        idempotencyKey: `hotspot-route-${key}`,
        title: key,
        summary: "Fictional session.",
        changedFiles,
        verification: { status: "passed" },
        completedAt: daysAgo(days),
      });
      return (saved.session as { id: string }).id;
    };
    const recent: string[] = [];
    for (let day = 1; day <= 7; day++) recent.push(await finalize(`recent ${day}`, day));
    const old = await finalize("old", 125);
    await finalize("other project", 1, ["src/window.ts"], two!.root);
    await finalize("wide", 1, ["src/window.ts", ...Array.from({ length: 20 }, (_, i) => `wide/${i}.ts`)]);
    const voided = await finalize("voided", 1);
    await request(`/api/sessions/${voided}/void`, { voided: true, reason: "Recorded by mistake." }, "PATCH");

    for (const [from, expected] of [
      [daysAgo(90).slice(0, 10), recent],
      [undefined, [...recent, old]],
    ] as const) {
      const query = `projectId=${one!.id}&timeZone=UTC${from ? `&from=${from}` : ""}`;
      const hotspots = await request(`/api/insights/hotspots?groupBy=file&${query}`);
      const row = (hotspots.items as Array<{ path: string; sessionCount: number }>).find(
        (item) => item.path === "src/window.ts",
      );
      const members = await request(`/api/insights/hotspots/sessions?path=src/window.ts&${query}`);
      expect((members.items as Array<{ id: string }>).map((item) => item.id)).toEqual(expected);
      expect(row?.sessionCount).toBe(expected.length);
    }
  });
});
