/*
 * #582: finding the section of a Knowledge page that holds a remembered word, in 1.7.36 and now, on the same database
 * (made by 1.7.36, a copy upgraded); and what the search of Sessions and Knowledge costs in both, as the palette asks.
 */
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { interleaved, open, project, quantile, workspace } from "./builds.mjs";
import { closeBrowser, person } from "./browser.mjs";

const VERSIONS = ["1.7.36", "now"];
const PAGES = 20;
const ROUNDS = 10;
/** The word a person remembers, and where it is: the number of its page in the order the list shows them. */
const LOOKUPS = [
  { term: "bilgepump", language: "English", page: 3 },
  { term: "淡水艙", language: "Chinese", page: 9 },
  { term: "windvane", language: "English", page: 14 },
  { term: "簽章輪替排程", language: "Chinese", page: 18 },
];
const FOUND = "Winter";
const HEADINGS = ["Ropes", "Fenders", "Lights", "Radio", FOUND, "Summer"];

/** The row of one page; the list draws only the rows in view, so it is scrolled to. Scrolling is no counted step. */
async function shown(page, title) {
  const rows = page.getByTestId("knowledge-page-row");
  const row = rows.filter({ hasText: title });
  await rows.first().waitFor();
  await rows.first().hover();
  for (let turn = 0; turn < 20 && (await row.count()) === 0; turn += 1) {
    await page.mouse.wheel(0, 400);
    await page.waitForTimeout(30);
  }
  return row;
}

/** Clicks through the list of pages; `known`: the title is known, else every page from the first is looked through. */
async function byThePage(user, { term, page: at }, known) {
  const { page } = user;
  await user.click(page.locator('a[href^="/knowledge"]').first(), "Knowledge");
  await user.click(page.getByRole("tab", { name: /知識頁/ }), "Knowledge pages");
  for (let number = known ? at : 1; number <= at; number += 1) {
    const title = `Fictional page ${String(number).padStart(2, "0")}`;
    await user.click(await shown(page, title), title);
    await page.getByRole("heading", { name: FOUND }).first().waitFor();
    // The browser's own find: it is not the web app's, so its two steps are counted and the place is reached directly.
    user.count("press Control+F");
    user.count(`type ${term}`);
    if (number < at && !known) {
      user.count("press Escape");
      await user.press("Escape");
    }
  }
  await page.getByText(term).first().scrollIntoViewIfNeeded();
  await page.getByText(term).first().waitFor();
}

async function byThePalette(user, { term }) {
  const { page, word } = user;
  await user.press("Control+k");
  const palette = page.getByRole("dialog", { name: word("common.searchOrJumpToA") });
  await palette.getByRole("combobox").waitFor();
  await user.type(term);
  const row = palette.getByRole("option", { name: new RegExp(`Fictional page \\d+ › ${FOUND}`) });
  await row.waitFor();
  if ((await row.getAttribute("aria-selected")) !== "true")
    throw new Error(`${term}: its section is not the first result`);
  await user.press("Enter");
  await page.getByRole("heading", { name: FOUND }).and(page.locator(":focus")).waitFor();
}
/** Whether 1.7.36's palette has anything to offer for the word. */
async function paletteFinds(user, { term }) {
  const { page, word } = user;
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: word("common.searchOrJumpToA") });
  await palette.getByRole("combobox").fill(term);
  await page.waitForLoadState("networkidle");
  return (await palette.getByRole("option").allInnerTexts()).some((text) => text.includes("Fictional page"));
}

function seed(store, root) {
  const { session } = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "source",
    title: "Fictional source",
    summary: "Fictional completed work.",
    completedAt: "2026-01-15T00:00:00.000Z",
    changedFiles: [],
    verification: { status: "passed" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
  });
  const filler = Array.from({ length: 12 }, (_, line) => `- Routine mooring note ${line + 1}`).join("\n");
  // The list shows the newest first, so the first page is written last.
  for (let number = PAGES; number >= 1; number -= 1) {
    const slug = `page-${number}`;
    const title = `Fictional page ${String(number).padStart(2, "0")}`;
    const words = LOOKUPS.filter(({ page }) => page === number).map(
      ({ term }) => `\n- Check the ${term} before winter.`,
    );
    store.requestKnowledgePageUpdate({ projectRoot: root, slug, title, question: "What is where?" });
    for (const start = Date.now(); Date.now() === start;);
    const { reviewToken } = store.getKnowledgePageContext({ projectRoot: root, slug });
    const saved = store.saveKnowledgePage({
      projectRoot: root,
      slug,
      idempotencyKey: slug,
      reviewToken,
      sections: HEADINGS.map((heading) => ({
        heading,
        content: heading === FOUND ? filler + words.join("") : filler,
        sourceSessionIds: [session.id],
      })),
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
  }
}

/** Sessions and Knowledge enough for a search to cost something. */
function fill(store, root) {
  const areas = ["mooring lines", "harbour lights", "淡水艙檢查", "radio watch", "簽章輪替"];
  for (let index = 0; index < 3_000; index += 1)
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s${index}`,
      title: `Fictional ${areas[index % 5]} ${index}`,
      summary: `Checked the ${areas[(index * 3) % 5]} of berth ${index % 97} and wrote down what was missing.`,
      completedAt: new Date(Date.UTC(2026, 0, 1) + index * 3_600_000).toISOString(),
      changedFiles: [`src/berth-${index % 97}.ts`],
      verification: { status: "passed" },
      workSummary: {
        outcomes: [`Berth ${index % 97} done.`],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [],
      },
    });
  for (let index = 0; index < 1_000; index += 1)
    store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `k${index}`,
      kind: "gotcha",
      title: `Fictional rule ${index} of ${areas[index % 5]}`,
      body: `Look at the ${areas[(index * 2) % 5]} of berth ${index % 97} first.`,
      appliesTo: [`src/berth-${index % 97}.ts`],
    });
}

/** The same database for both builds. */
async function both(write) {
  const folder = workspace();
  const files = { "1.7.36": join(folder, "old.sqlite"), now: join(folder, "now.sqlite") };
  const old = await open("1.7.36", files["1.7.36"]);
  const { root } = project(old.store, folder, "orchard");
  write(old.store, root);
  await old.close();
  copyFileSync(files["1.7.36"], files.now);
  const sides = {};
  for (const version of VERSIONS) {
    sides[version] = await open(version, files[version]);
    sides[version].settle();
  }
  return sides;
}

async function lookups() {
  const sides = await both(seed);
  const users = { "1.7.36": await person(sides["1.7.36"]), now: await person(sides.now) };
  const ways = {
    "1.7.36, the page's name is known": ["1.7.36", (user, lookup) => byThePage(user, lookup, true)],
    "1.7.36, only the word is known": ["1.7.36", (user, lookup) => byThePage(user, lookup, false)],
    "now, only the word is known": ["now", byThePalette],
  };
  const rows = [];
  for (const lookup of LOOKUPS) {
    await users["1.7.36"].goto("/dashboard");
    const oldPalette = await paletteFinds(users["1.7.36"], lookup);
    const taken = Object.fromEntries(Object.keys(ways).map((way) => [way, []]));
    for (let round = 0; round < ROUNDS; round += 1) {
      for (const [way, [version, walk]] of Object.entries(ways)) {
        const user = users[version];
        await user.goto("/dashboard");
        await walk(user, lookup);
        taken[way].push(user.taken());
      }
    }
    for (const [way, runs] of Object.entries(taken)) {
      const times = runs.map(({ ms }) => ms);
      const time = { medianMs: quantile(times, 0.5), p90Ms: quantile(times, 0.9) };
      rows.push({ term: lookup.term, language: lookup.language, way, steps: runs[0].steps, ...time });
    }
    if (oldPalette) throw new Error(`1.7.36's palette finds ${lookup.term}`);
  }
  for (const user of Object.values(users)) await user.close();
  for (const side of Object.values(sides)) await side.close();
  await closeBrowser();
  return rows;
}

async function latencies() {
  const sides = await both((store, root) => {
    fill(store, root);
    seed(store, root);
  });
  const readings = {};
  for (const [version, side] of Object.entries(sides)) {
    const base = await side.listen();
    const read = (path) => async () => {
      const started = performance.now();
      const response = await globalThis.fetch(`${base}/api${path}`);
      await response.text();
      if (!response.ok) throw new Error(`${version} ${path}: ${response.status}`);
      return performance.now() - started;
    };
    for (const term of ["mooring", "淡水艙", "berth 42"]) {
      const q = `q=${encodeURIComponent(term)}`;
      readings[`${version} | Sessions | ${term}`] = read(`/sessions?${q}&pageSize=5`);
      readings[`${version} | Knowledge | ${term}`] = read(`/knowledge?${q}&pageSize=5`);
      if (version === "now") readings[`${version} | Knowledge pages | ${term}`] = read(`/knowledge-pages/search?${q}`);
    }
  }
  const times = await interleaved(readings);
  for (const side of Object.values(sides)) await side.close();
  return Object.entries(times).map(([reading, time]) => {
    const [version, source, term] = reading.split(" | ");
    return { source, term, version, ...time };
  });
}

export async function pageSearch() {
  return { pages: PAGES, rounds: ROUNDS, rows: await lookups(), searches: await latencies() };
}
