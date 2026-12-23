// Case 3, a product error that HEAD no longer has. Both failed runs disabled the checkbox while the list was loading,
// background reads included. A refresh between "the box is enabled" and the press disables it, and the press does nothing.
//   red <=> `loading` disables the box AND a refresh starts between the check and the press.
// The old condition is put back in the served bundle; the source is not touched.
/* global document, Event */
import { expect, test } from "@playwright/test";
import { gate, GREEN, holdChangeStream, RED, refreshAll, seed } from "./order.mjs";

const NAME = /^選取未結項：/;

/** `loading || selectionBusy` is what the four `:disabled` bindings had; HEAD has `selectionBusy`. */
async function serveOldCondition(page) {
  const patched = gate("the bundle with the outstanding items list");
  await page.route("**/assets/SessionsView-*.js", async (route) => {
    const response = await route.fetch();
    const source = await response.text();
    const component = source.indexOf("__name:`OutstandingItemsBox`");
    const props = /setup\((\w+),/.exec(source.slice(component))?.[1];
    const busy = /(=\w+\(\(\)=>)(\w+\.value\|\|\w+\.value\|\|\w+\.value\.length>0\))/g;
    const found = [...source.matchAll(busy)];
    if (component < 0 || !props || found.length !== 1) throw new Error("STEP TIMEOUT: the bundle has another shape");
    await route.fulfill({ response, body: source.replace(busy, `$1${props}.loading||$2`) });
    patched.open();
  });
  return patched;
}

/** Opens the list; later list requests stay unanswered until `release`. */
async function openList(page, request) {
  const project = await seed(request, { nextSteps: 12 });
  const release = gate("the release of the list request");
  let held = false;
  await holdChangeStream(page);
  await page.route("**/api/outstanding-items?*", async (route) => {
    if (held) await release.wait();
    await route.continue().catch((error) => {
      if (!route.request().failure()) throw error;
    });
  });
  await page.goto(`/sessions/outstanding?itemProject=${project.id}&itemStatus=pending&itemPage=1&itemSize=10`);
  const box = page.getByRole("checkbox", { name: NAME }).first();
  await expect(box).toBeEnabled();
  return { box, release, hold: () => (held = true) };
}

/** The pointer reaches the box after the enabled check and before the press: the refresh goes exactly there. */
const refreshBeforePress = (box) =>
  box.evaluate((element) =>
    element.addEventListener("mousemove", () => document.dispatchEvent(new Event("visibilitychange")), { once: true }),
  );

test(
  "repro: old condition, refresh between the check and the press",
  RED("Clicking the checkbox did not change its state"),
  async ({ page, request }) => {
    const patched = await serveOldCondition(page);
    const { box, hold, release } = await openList(page, request);
    await patched.wait();
    hold();
    await refreshBeforePress(box);
    try {
      await box.check();
    } finally {
      release.open();
    }
  },
);

test("control: old condition, the same refresh answered before the check", GREEN, async ({ page, request }) => {
  const patched = await serveOldCondition(page);
  const { box, hold, release } = await openList(page, request);
  await patched.wait();
  hold();
  await refreshAll(page);
  await expect(box).toBeDisabled();
  release.open();
  await box.check();
  await expect(box).toBeChecked();
});

test("control: HEAD, the same refresh between the check and the press", GREEN, async ({ page, request }) => {
  const { box, hold, release } = await openList(page, request);
  hold();
  await refreshBeforePress(box);
  await box.check();
  release.open();
  await expect(box).toBeChecked();
});
