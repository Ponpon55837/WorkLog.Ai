import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { saveKnowledgePageAfterReading } from "../helpers/agent-store.js";
import { startOwnServer, type OwnServer } from "../helpers/own-server.js";

/** A fictional shop on a server of its own, filled through the REST API. */
export interface Shop {
  server: OwnServer;
  id: string;
  root: string;
}

export async function send<T>(
  request: APIRequestContext,
  method: "post" | "patch",
  url: string,
  data: object,
): Promise<T> {
  const response = await request[method](url, { data, headers: { origin: new URL(url).origin } });
  expect(response.ok(), `${url}: ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

export async function read<T>(request: APIRequestContext, url: string): Promise<T> {
  const response = await request.get(url);
  expect(response.ok(), `${url}: ${await response.text()}`).toBeTruthy();
  return (await response.json()) as T;
}

export async function openShop(request: APIRequestContext): Promise<Shop> {
  const server = await startOwnServer("click-a");
  const root = mkdtempSync(join(tmpdir(), "click-a-fictional-"));
  const { id } = await send<{ id: string }>(request, "post", `${server.url}/api/projects`, {
    name: "Harbour shop",
    rootPath: root,
  });
  await send(request, "patch", `${server.url}/api/projects/${id}`, { status: "tracked" });
  return { server, id, root };
}

export async function closeShop(shop: Shop | undefined): Promise<void> {
  if (!shop) return;
  await shop.server.stop();
  rmSync(shop.root, { recursive: true, force: true });
}

export async function addWork(
  request: APIRequestContext,
  { server, root }: Shop,
  title: string,
  more: { verification?: object; nextSteps?: string[] } = {},
): Promise<string> {
  const { session } = await send<{ session: { id: string } }>(request, "post", `${server.url}/api/work/finalize`, {
    projectRoot: root,
    idempotencyKey: title,
    title,
    summary: `Summary of ${title}.`,
    changedFiles: [],
    verification: more.verification ?? { status: "passed" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: more.nextSteps ?? [] },
  });
  return session.id;
}

/** A knowledge page as an Agent writes it; no REST route makes one. */
export function addPage(
  { server, root }: Shop,
  slug: string,
  sections: { heading: string; content: string; sourceSessionIds: string[] }[],
): string {
  const store = new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });
  try {
    store.requestKnowledgePageUpdate({ projectRoot: root, slug, title: slug, question: "What is where?" });
    const saved = saveKnowledgePageAfterReading(store, { projectRoot: root, slug, idempotencyKey: slug, sections });
    if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the fictional page to save.");
    return saved.page.id;
  } finally {
    store.close();
  }
}

/** Puts text in the focused field the way a paste does: the field's own limits apply. */
export async function paste(page: Page, text: string): Promise<void> {
  await page.evaluate((value) => document.execCommand("insertText", false, value), text);
}
