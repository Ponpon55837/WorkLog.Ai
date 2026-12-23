// What one change notification costs after a tour of every page, and whether a page is current when it is opened again.
// The measure for a page is the same page opened first in a new tab: what it reads there is what it needs.
//   unseen = read by the toured tab, not needed;  missing = needed, not read;
//   marked = its answers a change made old while another page was open;  old = still old once it is open again.
/* global document, requestAnimationFrame, URL */
import process from "node:process";
import { expect, test } from "@playwright/test";
import { GREEN, holdChangeStream, RED, refreshAll, seed, variant } from "./order.mjs";

const PAGES = ["dashboard", "knowledge", "sessions", "reports", "graph", "projects", "usage", "system-status"];

/** Records API reads; `settled` waits until the page is on `name` and neither the cache nor the network has a read open. */
async function watchReads(page) {
  const reads = [];
  const open = new Set();
  await holdChangeStream(page);
  page.on("request", (request) => {
    const { pathname, search } = new URL(request.url());
    if (!pathname.startsWith("/api/") || pathname === "/api/events") return;
    reads.push(pathname.replace("/api/", "") + search);
    open.add(request);
  });
  for (const end of ["requestfinished", "requestfailed"]) page.on(end, (request) => open.delete(request));
  const quiet = (name) =>
    page.evaluate(async (wanted) => {
      const { $pinia, $router } = document.querySelector("#app").__vue_app__.config.globalProperties;
      const cache = $pinia._s.get("_pc_query");
      for (let frame = 0; frame < 4; frame += 1) {
        await new Promise((done) => requestAnimationFrame(done));
        if ($router.currentRoute.value.name !== wanted) return false;
        if (cache.getEntries({}).some((entry) => entry.asyncStatus.value === "loading")) return false;
      }
      return true;
    }, name);
  return {
    take: () => reads.splice(0),
    settled: (name) => expect.poll(async () => (await quiet(name)) && open.size === 0, `${name} settles`).toBe(true),
  };
}

/** Keys of the queries that are on and observed, and of every answer not read again since the last change. */
const queries = (page) =>
  page.evaluate(() => {
    const { $pinia } = document.querySelector("#app").__vue_app__.config.globalProperties;
    const on = $pinia._s
      .get("_pc_query")
      .getEntries({})
      .filter((entry) => {
        const { enabled } = entry.options ?? { enabled: false };
        return typeof enabled === "function" ? enabled() : (enabled?.value ?? enabled ?? true);
      });
    const keys = (entries) => entries.map((entry) => entry.keyHash);
    const old = $pinia._s.get("_pc_query").getEntries({ predicate: (entry) => entry.when === 0 });
    return { observed: keys(on.filter((entry) => entry.active)), old: keys(old) };
  });

/** Session details filed under another Session's key: a query reads the current choice, so running an old one again mixes them. */
const mixedDetails = (page) =>
  page.evaluate(() => {
    const { $pinia } = document.querySelector("#app").__vue_app__.config.globalProperties;
    return $pinia._s
      .get("_pc_query")
      .getEntries({ predicate: (entry) => Boolean(entry.state.value.data?.session?.id) })
      .filter((entry) => !entry.keyHash.includes(entry.state.value.data.session.id)).length;
  });

const without = (all, some) => [...new Set(all)].filter((one) => !some.includes(one));

// Asking for every enabled query runs old keys with the current choice; the detail then never closes.
const verdict = variant === "refetch-all" ? RED("a closed Session stays closed") : GREEN;

test("measure: requests of one notification after a tour", verdict, async ({ page, context, request }, info) => {
  test.setTimeout(30_000);
  const sessions = [];
  for (let at = 0; at < 3; at += 1) sessions.push(await seed(request, { decisions: 1, nextSteps: 1 }));
  const found = await (await request.get("/api/sessions?limit=3")).json();
  const ids = found.items.map((session) => session.id);
  expect(ids).toHaveLength(3);

  const needed = {};
  const shown = {};
  const opened = `sessions?session=${ids.at(-1)}`;
  for (const path of [...PAGES, opened]) {
    const name = path.split("?")[0];
    const first = await context.newPage();
    const reads = await watchReads(first);
    await first.goto(`/${path}`);
    await reads.settled(name);
    reads.take();
    await refreshAll(first);
    await reads.settled(name);
    needed[path] = reads.take();
    // What is still old here never becomes new (a read the server refuses), so it says nothing about the tour.
    const { observed, old } = await queries(first);
    shown[path] = without(observed, old);
    await first.close();
  }

  const reads = await watchReads(page);
  await page.goto("/dashboard");
  await reads.settled("dashboard");
  const go = async (name) => {
    await page.getByTestId(`nav-${name}`).click();
    await reads.settled(name);
  };
  for (const name of PAGES.slice(1)) await go(name);
  // Opened Sessions leave one cached entry each: they show what a repair does with keys nobody looks at.
  for (const id of ids) {
    await page.evaluate(
      (session) =>
        document
          .querySelector("#app")
          .__vue_app__.config.globalProperties.$router.push({ path: "/sessions", query: { session } }),
      id,
    );
    await reads.settled("sessions");
  }
  reads.take();
  await refreshAll(page);
  await reads.settled("sessions");
  const withOpened = reads.take();
  const mixed = await mixedDetails(page);
  const extra = without(withOpened, needed[opened]);
  info.annotations.push({
    type: "measured",
    description: `third Session open: sent ${withOpened.length}, needed ${needed[opened].length}, unseen ${extra.length}, missing ${without(needed[opened], withOpened).length}, details under the wrong Session ${mixed}`,
  });
  if (process.env.EXIT_FLAKY_VERBOSE) info.annotations.push({ type: "measured", description: extra.join(" ") });
  await page.evaluate(() =>
    document.querySelector("#app").__vue_app__.config.globalProperties.$router.push("/sessions"),
  );
  await expect(page, "a closed Session stays closed").not.toHaveURL(/session=/);
  await reads.settled("sessions");

  const total = { sent: 0, needed: 0, unseen: 0, missing: 0, marked: 0, old: 0 };
  let from = "sessions";
  for (const name of PAGES) {
    // A change arrives while another page is open; then this one is opened again.
    const elsewhere = name === from ? "usage" : from;
    if (elsewhere !== from) await go(elsewhere);
    await refreshAll(page);
    await reads.settled(elsewhere);
    // Without this, "old 0" below could mean that nothing was ever marked.
    const marked = (await queries(page)).old.filter((key) => shown[name].includes(key)).length;
    await go(name);
    const old = (await queries(page)).old.filter((key) => shown[name].includes(key));
    reads.take();
    await refreshAll(page);
    await reads.settled(name);
    const sent = reads.take();
    const row = {
      sent: sent.length,
      needed: needed[name].length,
      unseen: without(sent, needed[name]).length,
      missing: without(needed[name], sent).length,
      marked,
      old: old.length,
    };
    for (const key of Object.keys(total)) total[key] += row[key];
    const line = Object.entries(row).map(([key, value]) => `${key} ${String(value).padStart(2)}`);
    info.annotations.push({ type: "measured", description: `${name.padEnd(14)} ${line.join("  ")}` });
    if (process.env.EXIT_FLAKY_VERBOSE)
      info.annotations.push({
        type: "measured",
        description: JSON.stringify({ unseen: without(sent, needed[name]), missing: without(needed[name], sent), old }),
      });
    from = name;
  }
  info.annotations.push({ type: "measured", description: `${variant}: ${JSON.stringify(total)}` });
});
