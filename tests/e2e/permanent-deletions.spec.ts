// What a permanent deletion shows while it is carried out, and how each way it can end is told.
import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { send, type Shop } from "./click-a/shop.js";
import { closeEditorShop, DAY, openEditorShop, type Seeded } from "./helpers/editors.js";
import { tt, ttPattern } from "./helpers/i18n.js";

let shop: Shop;
let seeded: Seeded;

interface Deletion {
  name: string;
  /** Opens the page the button is on, with the record still there. */
  open: (page: Page) => Promise<Locator>;
  confirm: Parameters<typeof tt>[0];
  /** What is deleted, as its REST route names it. */
  url: () => Promise<string>;
  done: (page: Page) => Locator;
  failed: (page: Page) => Locator;
  /** What is said when another tab deleted it first. */
  gone: (page: Page) => Locator;
}

const DELETIONS: Deletion[] = [
  {
    name: "a voided work",
    async open(page) {
      await page.goto(`${shop.server.url}/sessions?session=${seeded.work}`);
      return page.getByRole("button", { name: tt("session.deletePermanently"), exact: true });
    },
    confirm: "session.deletePermanently",
    url: async () => `${shop.server.url}/api/sessions/${seeded.work}`,
    done: (page) => page.getByText(ttPattern("session.sessionDeleted")),
    failed: (page) => page.getByText(tt("session.couldNotDeleteSession")).or(page.getByRole("alert")),
    gone: (page) => page.getByText(tt("format.sessionNotFoundRefresh")),
  },
  {
    name: "a report version",
    async open(page) {
      await page.goto(`${shop.server.url}/reports/overview?period=day&date=${DAY}`);
      const card = page.getByTestId("report-synthesis");
      await card
        .locator("summary")
        .filter({ hasText: tt("reports.pastVersions") })
        .click();
      return card.getByRole("button", { name: tt("reports.removeVersion", { title: "A day at the shop" }) });
    },
    confirm: "reports.removeVersionConfirm",
    url: async () => {
      const answer = await fetch(`${shop.server.url}/api/reports/summaries?period=day&date=${DAY}`);
      const body = (await answer.json()) as { summaries: { id: string }[] };
      return `${shop.server.url}/api/reports/summaries/${body.summaries[0]!.id}`;
    },
    done: (page) => page.getByText(tt("reports.reportVersionRemoved")),
    failed: (page) => page.getByTestId("report-synthesis").getByRole("alert"),
    gone: (page) => page.getByText(tt("reports.thisReportVersionCannotBe")),
  },
];

test.beforeEach(async ({ request }) => {
  ({ shop, seeded } = await openEditorShop(request));
  await send(request, "patch", `${shop.server.url}/api/sessions/${seeded.work}/void`, {
    voided: true,
    reason: "Twice",
  });
});

test.afterEach(async () => {
  await closeEditorShop(shop, seeded);
});

/** Holds every deletion until `release`, which says how it ends, and counts them. */
async function holdDeletions(page: Page) {
  let sent = 0;
  let end: (how: (route: Route) => Promise<void>) => void = () => undefined;
  const ending = new Promise<(route: Route) => Promise<void>>((resolve) => (end = resolve));
  await page.route("**/api/**", async (route) => {
    if (route.request().method() !== "DELETE") return await route.fallback();
    sent += 1;
    await (
      await ending
    )(route);
  });
  return { sent: () => sent, release: (how: (route: Route) => Promise<void>) => end(how) };
}

/** Confirms a deletion and checks what shows while it waits. */
async function startDeletion(page: Page, deletion: Deletion) {
  const held = await holdDeletions(page);
  const button = await deletion.open(page);
  await button.click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt(deletion.confirm), exact: true })
    .click();
  await expect.poll(held.sent).toBe(1);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toHaveAttribute("aria-busy", "true");
  await expect(button).toBeFocused();
  await button.click({ force: true });
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(held.sent()).toBe(1);
  return { button, held };
}

for (const deletion of DELETIONS) {
  test.describe(deletion.name, () => {
    test("is deleted once, however often the button is pressed", async ({ page }) => {
      const { button, held } = await startDeletion(page, deletion);
      held.release((route) => route.continue());
      await expect(deletion.done(page).first()).toBeVisible();
      await expect(button).toHaveCount(0);
      expect(held.sent()).toBe(1);
    });

    for (const [name, end] of [
      [
        "a failure",
        (route: Route) => route.fulfill({ status: 500, json: { error: "The database is busy.", code: "internal" } }),
      ],
      ["a lost connection", (route: Route) => route.abort("connectionreset")],
    ] as const) {
      test(`says so after ${name}, and can be asked again`, async ({ page }) => {
        const { button, held } = await startDeletion(page, deletion);
        held.release(end);
        await expect(deletion.failed(page).first()).toBeVisible();
        await expect(button).not.toHaveAttribute("aria-busy", "true");
        await button.click();
        await expect(page.getByRole("dialog")).toBeVisible();
      });
    }

    test("says so when another tab deleted it first", async ({ page, request }) => {
      const url = await deletion.url();
      const { button, held } = await startDeletion(page, deletion);
      const first = await request.delete(url, { data: { confirm: true }, headers: { origin: shop.server.url } });
      expect(first.ok(), await first.text()).toBeTruthy();
      held.release((route) => route.continue());
      await expect(deletion.gone(page).first()).toBeVisible();
      await expect(button.and(page.locator("[aria-busy=true]"))).toHaveCount(0);
    });
  });
}

test("the second click of a double click does not confirm", async ({ page }) => {
  const held = await holdDeletions(page);
  await (await DELETIONS[0]!.open(page)).click();
  const question = page.getByRole("dialog");
  const confirm = question.getByRole("button", { name: tt("session.deletePermanently"), exact: true });
  await expect(confirm).toBeVisible();
  // Where the question opens under the pointer, the press that is left of a double click lands on this button.
  const { x, y } = (await confirm.boundingBox())!;
  await page.mouse.move(x + 5, y + 5);
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
  await expect(question).toBeVisible();
  expect(held.sent()).toBe(0);
  await confirm.click();
  await expect.poll(held.sent).toBe(1);
  held.release((route) => route.continue());
  await expect(question).toHaveCount(0);
});
