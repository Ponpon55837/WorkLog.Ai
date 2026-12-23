// Case 1. `unrouteAll({ behavior: "wait" })` drops the handlers first and waits for the running ones second. The first
// running handler that ends then switches interception off, which continues every other request still held; the handler of
// such a request answers a route that is gone.
//   red <=> at the call, at least two handlers run and they do not end together.
import { expect, test } from "@playwright/test";
import { gate, GREEN, RED, refreshAll, seed } from "./order.mjs";

const LIST = "**/api/knowledge?*";

/** Opens the list with its requests answered, then holds the first `count` handlers of a second wave after their fetch. */
async function secondWave(page, request, count, passThrough = { on: false }) {
  const project = await seed(request);
  const held = [];
  const arrived = gate(`${count} list requests of the second wave`);
  let holding = false;
  let running = 0;
  await page.route(LIST, async (route) => {
    if (passThrough.on) return await route.continue();
    running += 1;
    const own = holding && held.length < count ? gate("the release of a held request") : undefined;
    if (own) held.push(own);
    const response = await route.fetch();
    if (own) {
      own.ready = true;
      if (held.length === count && held.every((item) => item.ready)) arrived.open();
      await own.wait();
    }
    await route.fulfill({ response });
    if (own) own.answered.open();
    running -= 1;
  });
  await page.goto(`/knowledge/list?project=${project.id}`);
  await expect(page.getByTestId("nav-knowledge")).toBeVisible();
  await expect.poll(() => running, { message: "first wave answered" }).toBe(0);
  await page.waitForLoadState("load");
  holding = true;
  const answered = Array.from({ length: count }, () => gate("the answer of a held request"));
  held.push = (own) => {
    own.answered = answered[held.length];
    return Array.prototype.push.call(held, own);
  };
  await refreshAll(page);
  await arrived.wait();
  await expect.poll(() => running, { message: "only the held handlers still run" }).toBe(count);
  return { held };
}

/** One round trip on the same ordered channel: everything the client sent before it has been processed. */
const roundTrip = (page) => page.evaluate(() => 0);

test(
  "repro: two handlers run at unrouteAll and end one after the other",
  RED("Route is already handled!"),
  async ({ page, request }) => {
    const { held } = await secondWave(page, request, 2);
    const removed = page.unrouteAll({ behavior: "wait" });
    held[0].open();
    await held[0].answered.wait();
    await roundTrip(page);
    held[1].open();
    await removed;
    await roundTrip(page);
  },
);

test("control: one handler runs at unrouteAll, held just as long", GREEN, async ({ page, request }) => {
  const { held } = await secondWave(page, request, 1);
  const removed = page.unrouteAll({ behavior: "wait" });
  await roundTrip(page);
  await roundTrip(page);
  held[0].open();
  await removed;
  await held[0].answered.wait();
});

test("control: the same two handlers end before unrouteAll", GREEN, async ({ page, request }) => {
  const { held } = await secondWave(page, request, 2);
  held[0].open();
  await held[0].answered.wait();
  await roundTrip(page);
  held[1].open();
  await held[1].answered.wait();
  await page.unrouteAll({ behavior: "wait" });
});

test("suggestion: the handler lets later requests pass, nothing is removed", GREEN, async ({ page, request }) => {
  const passThrough = { on: false };
  const { held } = await secondWave(page, request, 2, passThrough);
  passThrough.on = true;
  held[0].open();
  await held[0].answered.wait();
  await roundTrip(page);
  held[1].open();
  await held[1].answered.wait();
});
