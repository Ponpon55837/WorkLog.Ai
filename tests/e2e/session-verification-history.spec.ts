import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import { Client } from "../../apps/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import { StdioClientTransport } from "../../apps/mcp/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
import { tt } from "./helpers/i18n.js";

const projectRoot = fileURLToPath(new URL("../../e2e-gap-history-fixture", import.meta.url));
const mcpEntry = fileURLToPath(new URL("../../apps/mcp/dist/index.js", import.meta.url));
// Synthetic gap text stored by the fixtures, not interface copy.
const SAFARI = "Safari 真實用戶端";
const WINDOWS = "Windows 桌面端";
const FIRST_GAP = "起點";
const markup = `<b>粗體</b> **not bold**\n第二行 ${"x".repeat(260)}`;

// The Verification history sits inside the process record.
async function openHistory(panel: Locator): Promise<void> {
  await panel.locator("summary", { hasText: tt("session.sectionEvents") }).click();
  await panel.locator("summary", { hasText: tt("session.verificationChangeHistory") }).click();
}

async function seed(request: APIRequestContext, key: string, gaps: string[], status = "passed"): Promise<string> {
  const project = await request.post("/api/projects", { data: { rootPath: projectRoot, name: "Gap history fixture" } });
  const { id } = (await project.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBe(true);
  const response = await request.post("/api/work/finalize", {
    data: {
      projectRoot,
      idempotencyKey: `gap-history-${key}-${process.pid}`,
      title: `Gap history ${key}`,
      summary: "Synthetic gap history record.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status, summary: "Unit tests.", gaps },
    },
  });
  expect(response.ok()).toBe(true);
  return ((await response.json()) as { session: { id: string } }).session.id;
}

/** An update made the way an Agent makes it, then read back the way an Agent reads it. */
async function agentUpdateAndRead(sessionId: string, gaps: string[]): Promise<unknown> {
  const client = new Client({ name: "gap-history-e2e", version: "1.0.0" });
  const env = {
    ...(process.env as Record<string, string>),
    WORK_INTELLIGENCE_DB: process.env.WORK_INTELLIGENCE_E2E_DB!,
  };
  await client.connect(
    new StdioClientTransport({ command: process.execPath, args: [mcpEntry], env, stderr: "ignore" }),
  );
  try {
    const call = async (dispatcher: string, operation: string, args: Record<string, unknown>) => {
      const result = (await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } })) as {
        isError?: boolean;
        content: Array<{ text: string }>;
      };
      expect(result.isError ?? false, result.content[0]?.text).toBe(false);
      return JSON.parse(result.content[0]!.text) as Record<string, unknown>;
    };
    await call("work_write_overwrite", "work_update_session_metadata", {
      sessionId,
      verification: { status: "passed", summary: "Unit tests.", gaps },
    });
    return (await call("work_read", "work_get_session", { sessionId, select: ["session.verification"] }))
      .verificationHistory;
  } finally {
    await client.close();
  }
}

test("shows which gaps each Verification update added and removed @cross-browser", async ({ page, request }, info) => {
  const sessionId = await seed(request, `main-${info.project.name}`, [SAFARI]);
  await page.goto(`/sessions?session=${sessionId}`);
  // The case also narrows the window, where the same panel is a dialog, so it is found by element.
  const panel = page.locator(".ui-side-panel");
  await panel.getByRole("button", { name: tt("session.editSession") }).click();
  const editor = page.getByRole("dialog", { name: tt("session.editSession") });
  await editor.getByLabel(tt("session.verificationGaps")).fill(WINDOWS);
  await editor.getByRole("button", { name: tt("common.saveChanges") }).click();
  await expect(editor).toBeHidden();

  const agentHistory = await agentUpdateAndRead(sessionId, [WINDOWS, markup]);
  const detail = (await (await request.get(`/api/sessions/${sessionId}`)).json()) as { verificationHistory: unknown };
  expect(agentHistory).toEqual(detail.verificationHistory);

  await page.reload();
  await openHistory(panel);
  const rows = panel.getByTestId("verification-gap-changes");
  await expect(rows).toHaveCount(2);
  const agentRow = rows.nth(0);
  const webRow = rows.nth(1);
  const webSummary = webRow.locator("summary");
  await expect(agentRow.locator("summary")).toHaveText(tt("session.gapsAddedCount", { added: 1 }));
  await expect(webSummary).toHaveText(tt("session.gapsAddedAndRemoved", { added: 1, removed: 1 }));
  await expect(webRow.getByText(SAFARI)).toBeHidden();

  await agentRow.locator("summary").focus();
  await page.keyboard.press("Enter");
  // toHaveText would collapse the newline this is about.
  await expect.poll(() => agentRow.locator("li span").last().innerText()).toBe(markup);
  // WebKit leaves summaries out of the plain Tab order, so reach the next one directly there.
  if (info.project.name === "webkit") await webSummary.focus();
  else await page.keyboard.press("Tab");
  await expect(webSummary).toBeFocused();
  await page.keyboard.press("Space");
  await expect(webRow.getByText(SAFARI)).toBeVisible();
  await expect(webRow.getByText(WINDOWS)).toBeVisible();
  await expect(webRow.getByText(tt("session.gapsRemovedNote"))).toBeVisible();
  await page.screenshot({ path: info.outputPath("gap-history-dark.png") });
  await page.keyboard.press("Space");
  await expect(webRow.getByText(SAFARI)).toBeHidden();

  await page.setViewportSize({ width: 375, height: 740 });
  await expect(agentRow.locator("li span").last()).toBeVisible();
  expect(
    await agentRow.evaluate((element) => ({
      page: document.documentElement.scrollWidth <= window.innerWidth,
      row: element.scrollWidth <= element.clientWidth,
    })),
  ).toEqual({ page: true, row: true });
  await agentRow.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("gap-history-375.png") });
});

test("keeps every row of a long history reachable by Tab", async ({ page, request }) => {
  const sessionId = await seed(request, "long", [FIRST_GAP]);
  const update = async (index: number) => {
    const response = await request.patch(`/api/sessions/${sessionId}/verification`, {
      data: { status: "passed", summary: "Unit tests.", gaps: [`第 ${index} 項`] },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  for (let index = 1; index <= 12; index += 1) await update(index);

  await page.goto(`/sessions?session=${sessionId}`);
  const panel = page.getByRole("region", { name: tt("session.sessionDetails") });
  await openHistory(panel);
  const list = panel.getByRole("list", { name: tt("session.verificationChangeHistoryList") });
  // Tab from the last row the list has rendered: the next row does not exist yet, so the list itself moves focus.
  const last = Number(await list.locator("[aria-posinset]").last().getAttribute("aria-posinset"));
  expect(last).toBeLessThan(12);
  await list
    .locator(`[aria-posinset="${last}"] summary`)
    .evaluate((element: HTMLElement) => element.focus({ preventScroll: true }));
  await page.keyboard.press("Tab");
  await expect(list.locator(`[aria-posinset="${last + 1}"] summary`)).toBeFocused();
  for (let position = last + 2; position <= 12; position += 1) {
    await page.keyboard.press("Tab");
    await expect(list.locator(`[aria-posinset="${position}"] summary`)).toBeFocused();
  }
  await page.keyboard.press("Enter");
  await expect(list.locator('[aria-posinset="12"]').getByText(FIRST_GAP)).toBeVisible();
});

test("keeps an opened change on its own entry when a newer update arrives above it", async ({ page, request }) => {
  const sessionId = await seed(request, "reopen", [SAFARI]);
  const response = await request.patch(`/api/sessions/${sessionId}/verification`, {
    data: { status: "passed", summary: "Unit tests.", gaps: [WINDOWS] },
  });
  expect(response.ok()).toBe(true);

  await page.goto(`/sessions?session=${sessionId}`);
  const panel = page.getByRole("region", { name: tt("session.sessionDetails") });
  await openHistory(panel);
  const rows = panel.getByTestId("verification-gap-changes");
  await rows.locator("summary").click();
  await panel.getByRole("button", { name: tt("session.editSession") }).click();
  const editor = page.getByRole("dialog", { name: tt("session.editSession") });
  await editor.getByLabel(tt("session.verificationGaps")).fill(FIRST_GAP);
  await editor.getByRole("button", { name: tt("common.saveChanges") }).click();

  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).not.toHaveAttribute("open");
  await expect(rows.nth(1)).toHaveAttribute("open");
});

test("shows and keeps the gaps of a not_run record when only its title is saved", async ({ page, request }, info) => {
  const sessionId = await seed(request, `not-run-${info.project.name}`, [SAFARI], "not_run");
  await page.goto(`/sessions?session=${sessionId}`);
  await page
    .locator(".ui-side-panel")
    .getByRole("button", { name: tt("session.editSession") })
    .click();
  const editor = page.getByRole("dialog", { name: tt("session.editSession") });
  await expect(editor.getByLabel(tt("session.verificationGaps"))).toHaveValue(SAFARI);
  await editor.getByLabel(tt("session.title"), { exact: true }).fill("Renamed");
  await editor.getByRole("button", { name: tt("common.saveChanges") }).click();
  await expect(editor).toBeHidden();
  const detail = (await (await request.get(`/api/sessions/${sessionId}`)).json()) as { session: unknown };
  expect(detail.session).toMatchObject({ title: "Renamed", verification: { status: "not_run", gaps: [SAFARI] } });
});
