// The numbers on a project's own page are the ones its list and its deletion give, whether it is recorded or not.
// Synthetic data only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { addWork, read, send } from "./click-a/shop.js";
import { textIn, tt } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

const STATUSES = ["tracked", "paused", "ignored", "unregistered"] as const;

let server: OwnServer;
let root: string;

test.beforeEach(async () => {
  server = await startOwnServer("project-counts");
  root = mkdtempSync(join(tmpdir(), "project-counts-fictional-"));
});

test.afterEach(async () => {
  await server.stop();
  rmSync(root, { recursive: true, force: true });
});

for (const [index, status] of STATUSES.entries()) {
  test(`a project that is ${status} says what its list holds and what its deletion takes`, async ({
    page,
    request,
  }) => {
    const { id } = await send<{ id: string }>(request, "post", `${server.url}/api/projects`, {
      name: "Harbour shop",
      rootPath: root,
    });
    await send(request, "patch", `${server.url}/api/projects/${id}`, { status: "tracked" });
    const shop = { server, id, root };
    const voided = await addWork(request, shop, "Recorded twice");
    await send(request, "patch", `${server.url}/api/sessions/${voided}/void`, { voided: true, reason: "Twice" });
    await addWork(request, shop, "Still at it", { verification: { status: "in_progress" } });
    for (let work = 0; work <= index; work += 1) await addWork(request, shop, `Paint door ${work}`);
    const { pageInfo } = await read<{ pageInfo: { total: number } }>(
      request,
      `${server.url}/api/sessions?projectId=${id}&pageSize=1`,
    );
    expect(pageInfo.total).toBe(index + 2);
    await send(request, "patch", `${server.url}/api/projects/${id}`, { status });

    await page.goto(`${server.url}/projects?project=${id}`);
    const work = page.getByTestId("project-work");
    await expect(work.getByText(tt("manage.workCount", { n: pageInfo.total }), { exact: true })).toBeVisible();
    const seeWork = work.getByRole("link", { name: tt("manage.seeWork") });
    if (status === "tracked") {
      await expect(work.getByText(tt("manage.workShownOnceRecorded"))).toHaveCount(0);
      await seeWork.click();
      await expect(page.getByText(tt("ui.listTotal", { count: pageInfo.total }), { exact: true })).toBeVisible();
      await page.goBack();
    } else {
      await expect(work.getByText(tt("manage.workShownOnceRecorded"))).toBeVisible();
      await expect(seeWork).toHaveCount(0);
    }

    const sessions = pageInfo.total + 1;
    await expect(
      page.getByText(tt("manage.deleteThisProjectVoidedHint", { n: sessions, voided: 1 }), { exact: true }),
    ).toBeVisible();
    const deletion = await request.delete(`${server.url}/api/projects/${id}`, {
      data: { confirmationName: "Harbour shop" },
      headers: { origin: server.url },
    });
    const { deletedCounts } = (await deletion.json()) as { deletedCounts: { sessions: number } };
    expect(deletedCounts.sessions).toBe(sessions);
  });
}

for (const status of ["tracked", "paused"] as const) {
  test(`an empty project that is ${status} says 0, and its deletion takes none`, async ({ page, request }) => {
    const { id } = await send<{ id: string }>(request, "post", `${server.url}/api/projects`, {
      name: "Harbour shop",
      rootPath: root,
    });
    await send(request, "patch", `${server.url}/api/projects/${id}`, { status });
    await page.goto(`${server.url}/projects?project=${id}`);
    const work = page.getByTestId("project-work");
    await expect(work.getByText(tt("manage.workCount", { n: 0 }), { exact: true })).toBeVisible();
    await expect(page.getByText(tt("manage.deleteThisProjectCountHint", { n: 0 }), { exact: true })).toBeVisible();
    const deletion = await request.delete(`${server.url}/api/projects/${id}`, {
      data: { confirmationName: "Harbour shop" },
      headers: { origin: server.url },
    });
    const { deletedCounts } = (await deletion.json()) as { deletedCounts: { sessions: number } };
    expect(deletedCounts.sessions).toBe(0);
  });
}

test("on a phone in English the hint of a paused project leaves the number on one line", async ({ page, request }) => {
  const { id } = await send<{ id: string }>(request, "post", `${server.url}/api/projects`, {
    name: "Harbour shop",
    rootPath: root,
  });
  await send(request, "patch", `${server.url}/api/projects/${id}`, { status: "tracked" });
  await addWork(request, { server, id, root }, "Paint the door");
  await addWork(request, { server, id, root }, "Oil the hinge");
  await send(request, "patch", `${server.url}/api/projects/${id}`, { status: "paused" });
  await page.addInitScript(() => window.localStorage.setItem("work-intelligence:locale", "en-US"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${server.url}/projects?project=${id}`);
  await page.getByRole("button", { name: "Harbour shop", exact: true }).click();
  const work = page.getByTestId("project-work");
  const count = work.getByText(textIn("en-US", "manage.workCount", { n: 2 }), { exact: true });
  const hint = work.getByText(textIn("en-US", "manage.workShownOnceRecorded"), { exact: true });
  await expect(hint).toBeVisible();
  for (const text of [count, hint]) {
    const lines = await text.evaluate((node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return new Set([...range.getClientRects()].map(({ top }) => top)).size;
    });
    expect(lines).toBe(1);
  }
  expect(await work.evaluate((row) => row.scrollWidth - row.clientWidth)).toBe(0);
});

test("counts that cannot be read are said to be unconfirmed until a read succeeds", async ({ page, request }) => {
  const { id } = await send<{ id: string }>(request, "post", `${server.url}/api/projects`, {
    name: "Harbour shop",
    rootPath: root,
  });
  await send(request, "patch", `${server.url}/api/projects/${id}`, { status: "tracked" });
  const shop = { server, id, root };
  await addWork(request, shop, "Paint the door");
  await page.goto(`${server.url}/projects?project=${id}`);
  const work = page.getByTestId("project-work");
  const counted = (n: number) => work.getByText(tt("manage.workCount", { n }), { exact: true });
  const deletion = (n: number) => page.getByText(tt("manage.deleteThisProjectCountHint", { n }), { exact: true });
  const unconfirmed = async () => {
    await expect(work.getByText(tt("manage.workCountUnknown"), { exact: true })).toBeVisible();
    await expect(page.getByText(tt("manage.deleteThisProjectUnknownHint"), { exact: true })).toBeVisible();
    for (const n of [0, 1]) {
      await expect(counted(n)).toHaveCount(0);
      await expect(deletion(n)).toHaveCount(0);
    }
  };
  await expect(counted(1)).toBeVisible();

  // Read again over an answer that was there, then as the first read of the page.
  await page.route("**/api/export/projects", (route) =>
    route.fulfill({ status: 503, json: { error: "fixture", code: "service_unavailable" } }),
  );
  await addWork(request, shop, "Oil the hinge");
  await unconfirmed();
  await page.reload();
  await unconfirmed();
  // The project can be deleted all the same: its name is what confirms that, not a number.
  await page.getByRole("button", { name: tt("projects.permanentlyDelete", { name: "Harbour shop" }) }).click();
  const dialog = page.getByRole("dialog");
  const confirm = dialog.getByRole("button", { name: tt("projects.deletePermanently"), exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("textbox").fill("Harbour shop");
  await expect(confirm).toBeEnabled();
  await dialog.getByRole("button", { name: tt("common.cancel"), exact: true }).click();

  await page.unroute("**/api/export/projects");
  await page.getByRole("button", { name: tt("common.refresh"), exact: true }).click();
  await expect(counted(2)).toBeVisible();
  await expect(deletion(2)).toBeVisible();
});
