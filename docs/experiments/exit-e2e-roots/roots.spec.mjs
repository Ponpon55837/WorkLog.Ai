// The orders behind two of the failures, set with gates instead of durations. Run through run.mjs, which copies this file
// next to the repository's tests. Synthetic data only.
/* global document, Event, window, requestAnimationFrame, queueMicrotask */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

const roots = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

async function seedSession(request) {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const root = mkdtempSync(join(tmpdir(), "exit-roots-fictional-"));
  roots.push(root);
  const project = await (
    await request.post("/api/projects", { data: { name: `Roots ${tag}`, rootPath: root } })
  ).json();
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: tag,
      title: `Fictional ${tag}`,
      summary: "Fictional session.",
      changedFiles: [],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    },
  });
  expect(saved.ok()).toBeTruthy();
  return (await saved.json()).session.id;
}

/** Two frames later every focus the browser itself still owed has been given. */
const settle = (page) =>
  page.evaluate(async () => {
    for (let frame = 0; frame < 3; frame += 1) await new Promise((done) => requestAnimationFrame(done));
  });

for (const attribute of [true, false]) {
  test(`minimal: focus moved in the frame that inserted a field ${attribute ? "with" : "without"} autofocus stays`, async ({
    page,
  }) => {
    await page.setContent('<button id="before">before</button><div id="after" tabindex="-1">after</div>');
    await page.evaluate((marked) => {
      document.querySelector("#before").focus();
      const field = document.createElement("textarea");
      field.id = "field";
      field.autofocus = marked;
      document.body.append(field);
      field.focus();
      document.querySelector("#after").focus();
    }, attribute);
    await settle(page);
    expect(await page.evaluate(() => document.activeElement.id)).toBe("after");
  });
}

test("app: focus moved in the frame that opened the first dialog stays", async ({ page, request }) => {
  const id = await seedSession(request);
  await page.goto(`/sessions?session=${id}`);
  const open = page.getByRole("dialog", { name: "Session 詳情" }).getByRole("button", { name: "作廢 Session" });
  await expect(open).toBeVisible();
  // What Tab does, in the task that gave the field focus: no frame can fall between the two.
  await page.evaluate(() => {
    const onFocus = (event) => {
      if (event.target.tagName !== "TEXTAREA") return;
      document.removeEventListener("focusin", onFocus);
      window.moved = [...event.target.closest("[role=dialog]").querySelectorAll("button")].find(
        (button) => button.textContent.trim() === "取消",
      );
      queueMicrotask(() => window.moved.focus());
    };
    document.addEventListener("focusin", onFocus);
  });
  await open.click();
  await expect.poll(() => page.evaluate(() => Boolean(window.moved))).toBe(true);
  await settle(page);
  expect(await page.evaluate(() => document.activeElement === window.moved)).toBe(true);
});

test("app: the editor opened right after its own save saves again", async ({ page, request }) => {
  const id = await seedSession(request);
  // Only the refresh asked for below; the server's own notice of the save is the same event at an uncontrolled time.
  await page.route("**/api/events", () => undefined);
  let holding = false;
  let release;
  const released = new Promise((done) => (release = done));
  let held = 0;
  await page.route(`**/api/sessions/${id}`, async (route) => {
    if (holding) {
      held += 1;
      await released;
    }
    await route.continue();
  });
  await page.goto(`/sessions?session=${id}`);
  const editor = page.getByRole("dialog", { name: "編輯 Session" });
  const summary = editor
    .locator("label")
    .filter({ has: page.locator(".ui-field__label").getByText("主摘要", { exact: true }) })
    .locator("textarea");
  const edit = async (text) => {
    await page.getByRole("button", { name: "編輯 Session" }).click();
    await summary.fill(text);
    await editor.getByRole("button", { name: "儲存變更" }).click();
  };
  await expect(page.getByRole("button", { name: "編輯 Session" })).toBeVisible();
  holding = true;
  await edit("Saved once.");
  // The save is stored and its reading of the Session is on its way; the notice of that same write replaces it.
  await expect.poll(() => held).toBe(1);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(editor).toBeHidden();
  await edit("Saved twice.");
  await expect.poll(() => held).toBeGreaterThanOrEqual(2);
  release();
  await expect(editor).toBeHidden({ timeout: 4_000 });
  expect((await (await request.get(`/api/sessions/${id}`)).json()).session.summary).toBe("Saved twice.");
});
