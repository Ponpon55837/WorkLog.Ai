// Case 4, a test that asked for "today" after writing. The Session is finished on one local day and the report without a
// date is read on the next.
//   red <=> midnight falls between the write and the read. A Session finished yesterday is that order, without waiting.
import { expect, test } from "@playwright/test";
import { GREEN, RED, seed } from "./order.mjs";

const localDate = (iso) => new Date(iso).toLocaleDateString("sv-SE");
const daysAgo = (days) => {
  const at = new Date();
  at.setDate(at.getDate() - days);
  return at.toISOString();
};

async function sessionsIn(request, query, project) {
  const report = await (await request.get(`/api/reports?period=day${query}&projectId=${project.id}`)).json();
  return report.totals.sessions;
}

test("repro: the day changed between the write and the read", RED("Expected: > 0"), async ({ request }) => {
  const project = await seed(request, { completedAt: daysAgo(1) });
  expect(await sessionsIn(request, "", project)).toBeGreaterThan(0);
});

test("control: the same read on the same day", GREEN, async ({ request }) => {
  const completedAt = new Date().toISOString();
  const project = await seed(request, { completedAt });
  test.skip(localDate(completedAt) !== localDate(new Date()), "midnight passed during this very test");
  expect(await sessionsIn(request, "", project)).toBeGreaterThan(0);
});

test("control: the day changed, the read names the day of the Session", GREEN, async ({ request }) => {
  const completedAt = daysAgo(1);
  const project = await seed(request, { completedAt });
  expect(await sessionsIn(request, `&date=${localDate(completedAt)}`, project)).toBeGreaterThan(0);
});
