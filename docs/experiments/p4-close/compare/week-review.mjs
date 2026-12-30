/*
 * #579: from the first page to the words of one verification gap of this week, in two weeks: by the partially verified
 * number (now), and by the report (now, and in 1.7.36, where the number is plain text). Steps, and the rows of other
 * Sessions above the one looked for in the list that is used.
 */
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { open, project, workspace } from "./builds.mjs";
import { closeBrowser, person } from "./browser.mjs";

const GAP = "Untested on the fictional phone";
/** works of the week, newest first; which are partially verified; every how many was not verified at all. */
const WEEKS = {
  "a quiet week: 12 works, 2 partially verified": { works: 12, partial: [4, 9], notRunEvery: 5 },
  "a busy week: 160 works, 1 partially verified": { works: 160, partial: [150], notRunEvery: 2 },
};

const riskTab = (user) => user.page.getByRole("tab", { name: new RegExp(user.word("labels.risks")) });
const gap = (user) => user.page.getByText(GAP).first();

async function byTheNumber(user) {
  await user.click(user.page.getByRole("button", { name: user.word("dashboard.openOverview") }), "this week's figures");
  await user.click(user.page.getByTestId("partially-verified-sessions").first(), "partially verified number");
  const rows = user.page.getByTestId("session-row");
  await rows.first().waitFor();
  await user.click(rows.first(), "Session");
  await gap(user).waitFor();
  return 0;
}

async function byTheReport(user) {
  await user.click(user.page.getByRole("link", { name: user.word("nav.reports") }).first(), "reports");
  await user.click(riskTab(user), "risks");
  const list = user.page.getByRole("list", { name: user.word("reports.notFullyVerified") }).getByRole("listitem");
  await list.first().waitFor();
  while (!(await gap(user).isVisible())) {
    const before = await list.count();
    await user.click(user.page.getByTestId("unverified-more"), "more");
    await list.nth(before).waitFor();
  }
  return (await list.allInnerTexts()).findIndex((text) => text.includes(GAP));
}

async function byTheOldReport(user) {
  await user.click(
    user.page.getByRole("link", { name: user.word("dashboard.thisWeekSReport") }).first(),
    "this week's report",
  );
  await user.click(riskTab(user), "risks");
  const rows = user.page.getByRole("list", { name: user.word("reports.reportRisksList") }).getByRole("listitem");
  await rows.first().waitFor();
  const at = (await rows.allInnerTexts()).findIndex((text) => text.includes("verification.gaps"));
  await user.click(rows.nth(at).getByRole("button").first(), "partial verification risk");
  await gap(user).waitFor();
  return at;
}

export async function weekReview() {
  const rows = [];
  for (const [week, { works, partial, notRunEvery }] of Object.entries(WEEKS)) {
    const folder = workspace();
    const files = { "1.7.36": join(folder, "old.sqlite"), now: join(folder, "now.sqlite") };
    const old = await open("1.7.36", files["1.7.36"]);
    const { root } = project(old.store, folder, "orchard");
    for (let index = 0; index < works; index += 1) {
      const verification = partial.includes(index)
        ? { status: "passed", gaps: [`${GAP} ${index}.`] }
        : { status: index % notRunEvery === 1 ? "not_run" : "passed" };
      old.store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `w${index}`,
        title: `Fictional work ${index}`,
        summary: "Fictional completed work.",
        completedAt: new Date(Date.now() - index * 1_000).toISOString(),
        changedFiles: ["src/a.ts"],
        verification,
        workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
      });
    }
    await old.close();
    copyFileSync(files["1.7.36"], files.now);
    for (const [version, way, walk] of [
      ["1.7.36", "by the report", byTheOldReport],
      ["now", "by the report", byTheReport],
      ["now", "by the number", byTheNumber],
    ]) {
      const side = await open(version, files[version]);
      side.settle();
      const user = await person(side);
      await user.goto("/");
      const rowsAbove = await walk(user);
      const { steps, how } = user.taken();
      rows.push({ week, version, way, steps, rowsAbove, how });
      await user.close();
      await side.close();
    }
  }
  await closeBrowser();
  return { rows };
}
