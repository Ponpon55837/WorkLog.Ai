// The Session editor against another writer: every order of the three things that can meet while text is typed.
//   save    the tab sends its edits and gets the answer (refused: the other write moved the version)
//   notice  the change notification of the other write reaches the tab
//   reload  the reads of the Session that are in flight, and those after them, get their answers
// Whatever the order, typed text is in exactly one place the user can reach: the field, the set-aside list or the store.
/* global requestAnimationFrame, URL */
import { expect, test } from "@playwright/test";
import { gate, GREEN, holdChangeStream, refreshAll, seed } from "./order.mjs";

const TYPED = "Typed while another writer saved.";
const ORDERS = ["save", "notice", "reload"].flatMap((first, _, all) =>
  all
    .filter((step) => step !== first)
    .map((second) => [first, second, all.find((step) => ![first, second].includes(step))]),
);

const dialog = (page) => page.getByRole("dialog", { name: "編輯 Session" });
const summary = (editor) =>
  editor
    .locator("label")
    .filter({ has: editor.page().locator(".ui-field__label").getByText("主摘要", { exact: true }) })
    .locator("textarea");
const press = (editor) => editor.getByRole("button", { name: "儲存變更" }).click();

async function sessionOf(request, project) {
  const { items } = await (await request.get(`/api/sessions?projectId=${project.id}`)).json();
  return items[0].id;
}
const stored = async (request, id) => (await (await request.get(`/api/sessions/${id}`)).json()).session;

/** Opens the editor as the original test had it: just after a save of its own, on text that holds a private block. */
async function typeAfterOwnSave(page, id) {
  await page.goto(`/sessions?session=${id}`);
  for (const text of ["Deploy checked <private>x</private>.", TYPED]) {
    await page.getByRole("button", { name: "編輯 Session" }).click();
    await expect(dialog(page)).toBeVisible();
    await summary(dialog(page)).fill(text);
    if (text === TYPED) return;
    await press(dialog(page));
    await expect(dialog(page)).toBeHidden();
  }
}

for (const order of ORDERS) {
  test(`order: ${order.join(", ")}`, GREEN, async ({ page, request }) => {
    const id = await sessionOf(request, await seed(request));
    await holdChangeStream(page);
    await typeAfterOwnSave(page, id);

    const release = gate("the release of the Session reads");
    const reading = gate("a Session read in flight");
    let pending = 0;
    await page.route(`**/api/sessions/${id}`, async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      pending += 1;
      reading.open();
      await release.wait();
      // A read replaced by a later one has nobody left to answer.
      await route.continue().catch((error) => {
        if (!route.request().failure()) throw error;
      });
    });
    for (const end of ["requestfinished", "requestfailed"])
      page.on(end, (sent) => {
        if (sent.method() === "GET" && new URL(sent.url()).pathname === `/api/sessions/${id}`) pending -= 1;
      });
    // A read of the version before the other write: the oldest answer a tab can get late.
    await refreshAll(page);
    await reading.wait();
    const other = await request.patch(`/api/sessions/${id}/metadata`, {
      data: { changedFiles: ["src/a.ts", "src/b.ts"] },
    });
    expect(other.ok()).toBeTruthy();

    const steps = {
      save: async () => {
        const answer = page.waitForResponse((response) => response.request().method() !== "GET");
        await press(dialog(page));
        expect((await answer).status(), "the save is refused").toBe(409);
      },
      notice: () => refreshAll(page),
      reload: async () => {
        release.open();
        await expect.poll(() => pending, "the reads end").toBe(0);
      },
    };
    for (const step of order) await steps[step]();

    await expect(dialog(page)).toContainText("這次沒有儲存任何內容");
    await expect(summary(dialog(page))).toHaveValue(TYPED);
    expect((await stored(request, id)).summary).toBe("Deploy checked <private>x</private>.");
    await press(dialog(page));
    await expect(dialog(page)).toBeHidden();
    expect((await stored(request, id)).summary).toBe(TYPED);
  });
}

// Not an order of requests: a press that starts in the dialog and ends outside is a click on the common ancestor, the
// backdrop, and that used to close the editor. Selecting text with the mouse did it. Repaired, so it is declared green.
test(
  "repro: text selected with the mouse past the edge closes the editor",
  GREEN,
  async ({ page, request }) => {
    const id = await sessionOf(request, await seed(request));
    await holdChangeStream(page);
    await typeAfterOwnSave(page, id);
    const field = await summary(dialog(page)).boundingBox();
    await page.mouse.move(field.x + field.width / 2, field.y + 15);
    await page.mouse.down();
    await page.mouse.move(5, field.y + 15, { steps: 4 });
    await page.mouse.up();
    // A closed dialog leaves within these frames; before that it is still in the document.
    await page.evaluate(async () => {
      for (let frame = 0; frame < 20; frame += 1) await new Promise((done) => requestAnimationFrame(done));
    });
    await expect(summary(dialog(page))).toHaveValue(TYPED);
  },
);

test("control: the same selection, released inside", GREEN, async ({ page, request }) => {
  const id = await sessionOf(request, await seed(request));
  await holdChangeStream(page);
  await typeAfterOwnSave(page, id);
  const field = await summary(dialog(page)).boundingBox();
  await page.mouse.move(field.x + field.width / 2, field.y + 15);
  await page.mouse.down();
  await page.mouse.move(field.x + 5, field.y + 15, { steps: 4 });
  await page.mouse.up();
  await expect(summary(dialog(page))).toHaveValue(TYPED);
});
