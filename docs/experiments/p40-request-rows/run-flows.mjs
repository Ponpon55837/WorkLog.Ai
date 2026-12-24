// node --no-warnings docs/experiments/p40-request-rows/run-flows.mjs
// B. Request, save, "still correct" and withdrawal through the MCP server and the REST server, on one database file.
// Truth: the order the script called in. A request is settled when an answer succeeded whose read was made after it; the
// script keeps the positions and never looks at a token or at what the read returned.
import { patchedProduct, TODAY } from "./setup.mjs";
import { at, Report } from "../exit-open-requests/report.mjs";
import { serve } from "./entries.mjs";
import { SLUG, tick } from "./world.mjs";

const report = new Report("run-flows");
const next = await serve(await patchedProduct());
const today = await serve(TODAY);

/** Each answer: how it reads, how it writes, and whether today's product has it. */
const ANSWERS = {
  "MCP save": { read: (p) => p.read(), write: (p, read) => p.save(read.reviewToken), today: true },
  "MCP still correct": { read: (p) => p.read(), write: (p, read) => p.check(read.reviewToken), today: true },
  "Web save": { read: (p) => p.shown(), write: (p, shown) => p.webSave(shown), today: true },
  "Web still correct": { read: (p) => p.shown(), write: (p, shown) => p.webAnswer(shown, "checked") },
  "Web withdraw": { read: (p) => p.shown(), write: (p, shown) => p.webAnswer(shown, "cancelled") },
};
const DONE = new Set(["knowledge_page_saved", "knowledge_page_checked", "knowledge_page_updated"]);
const settles = (result) => DONE.has(result.outcome) || result.answered > 0;
const same = (left, right) => JSON.stringify(left) === JSON.stringify(right);

async function scenario(served, { written, places, requester, answer }) {
  const page = served.page();
  await page.request(requester);
  if (written) {
    await page.save((await page.read()).reviewToken);
    tick();
  }
  const log = written ? [] : page.pending().map((id) => ({ id, place: 0 }));
  const request = async (place) => {
    if (places.includes(place)) log.push({ id: await page.request(requester), place });
  };
  await request(0);
  const read = await answer.read(page);
  tick();
  await request(2);
  const result = await answer.write(page, read);
  tick();
  await request(4);
  const waits = log.filter(({ place }) => place > 1 || !settles(result)).map(({ id }) => id);
  return { waits: waits.sort(), pending: page.pending(), settled: settles(result), result };
}

const table = {};
for (const [name, answer] of Object.entries(ANSWERS)) {
  const wrong = [];
  const count = { cases: 0, wrong: 0, "today: lost": 0, "today: asked again": 0 };
  let settled = 0;
  for (const written of [false, true])
    for (const requester of ["mcp", "web"])
      for (let mask = 0; mask < 8; mask += 1) {
        const places = [0, 2, 4].filter((_, bit) => (mask >> bit) & 1);
        const made = { written, places, requester, answer };
        at(`${name} ${JSON.stringify(made)}`);
        const now = await scenario(next, made);
        count.cases += 1;
        if (now.settled) settled += 1;
        if (!same(now.waits, now.pending)) wrong.push({ ...made, ...now });
        if (!answer.today) continue;
        const before = await scenario(today, made);
        if (before.waits.some((id) => !before.pending.includes(id))) count["today: lost"] += 1;
        if (before.pending.some((id) => !before.waits.includes(id))) count["today: asked again"] += 1;
      }
  count.wrong = wrong.length;
  // An answer without a version has nothing to do when its read showed no request; every other write must have worked.
  const idle = answer.today ? 0 : 8;
  report.check(`${name}: the writes worked`, settled === count.cases - idle, { settled, ...count });
  table[name] = { ...count, "writes that settled": settled };
  report.check(`${name}: exactly the requests made before its read are settled`, wrong.length === 0, wrong[0]);
}
console.table(table);
report.check("today's MCP save loses requests it never saw", table["MCP save"]["today: lost"] > 0);
report.check("today's Web save loses requests it never saw", table["Web save"]["today: lost"] > 0);

/** A written page with one waiting request and the ids that wait. */
async function asked(count = 1) {
  const page = next.page();
  await page.request("mcp");
  await page.save((await page.read()).reviewToken);
  tick();
  const ids = [];
  for (let i = 0; i < count; i += 1) ids.push(await page.request(i % 2 === 0 ? "mcp" : "web"));
  return { page, ids };
}

at("special reads");
{
  const { page, ids } = await asked();
  const read = await page.read({ headings: ["Rules"] });
  await page.check(read.reviewToken);
  report.check("a focused read settles nothing: it does not show the page's requests", same(page.pending(), ids), read);
}
{
  const { page, ids } = await asked();
  const read = await page.read();
  const upsert = { upsertSections: [{ heading: "More", content: "More.", sourceSessionIds: [page.source] }] };
  const section = await page.save(read.reviewToken, upsert);
  const after = page.pending();
  report.check("a section update settles nothing, as today", section.outcome === "knowledge_page_saved" && same(after, ids), section);
  const late = await page.request("web");
  await page.check(section.reviewToken);
  report.check("  and the token it returns settles what the first read showed, not what came later", same(page.pending(), [late]), {
    pending: page.pending(),
    late,
  });
}
{
  const { page, ids } = await asked();
  const [first, second] = [await page.read(), await page.read()];
  await page.save(first.reviewToken);
  const late = await page.request("mcp");
  const refused = await page.save(second.reviewToken);
  report.check("a refused save settles nothing", refused.outcome === "version_conflict" && same(page.pending(), [late]), refused);
  const retried = await page.save(refused.reviewToken);
  report.check(
    "  and the retry's token does not settle a request its read never showed",
    retried.outcome === "knowledge_page_saved" && same(page.pending(), [late]) && !page.pending().includes(ids[0]),
    retried,
  );
}
{
  const { page, ids } = await asked(13);
  const { reviewToken } = await page.read();
  await page.save(reviewToken);
  const left = page.pending();
  report.check("of 13 requests one Agent save settles the 10 oldest", same(left, ids.slice(10).sort()), left.length);
  await page.save((await page.read()).reviewToken);
  report.check("  and the next one the rest", page.pending().length === 0, page.pending());
  console.log(`          review token with 10 requests: ${reviewToken.length} characters (input limit 1000)`);
}
{
  const { page, ids } = await asked(13);
  await page.webSave(await page.shown());
  report.check("of 13 requests one Web save settles all it showed", page.pending().length === 0, ids.length);
}
{
  const { page, ids } = await asked();
  const saved = await page.save(undefined);
  report.check("a save without a token settles nothing", saved.outcome === "knowledge_page_saved" && same(page.pending(), ids), saved);
  await page.webSave(await page.shown(), null);
  report.check("a Web save that names no requests settles nothing", same(page.pending(), ids));
}
{
  const { page } = await asked();
  const { reviewToken } = await page.read();
  const body = { idempotencyKey: "replayed", sections: page.sections() };
  await page.save(reviewToken, body);
  const late = await page.request("mcp");
  await page.save(reviewToken, body);
  report.check("a replayed save settles nothing more", same(page.pending(), [late]));
}
{
  const { page, ids } = await asked();
  const path = `/api/sessions/${page.source}/void`;
  const voided = await page.web("PATCH", path, { voided: true, reason: "Fictional." });
  const during = page.pending();
  await page.web("PATCH", path, { voided: false });
  report.check("voiding a cited Session and undoing it leaves the requests as they are", voided.status === 200 && same(during, ids) && same(page.pending(), ids), voided);
}
{
  const { page, ids } = await asked(2);
  const other = await asked();
  const result = await page.web("POST", `/api/knowledge-pages/${(await page.shown()).id}/request-answers`, {
    answer: "checked",
    requestIds: [ids[0], other.ids[0], "unknown"],
  });
  report.check(
    "an answer reaches only its own page's requests",
    result.answered === 1 && same(page.pending(), [ids[1]]) && same(other.page.pending(), other.ids),
    result,
  );
}
{
  const { page } = await asked();
  const list = await page.agent("work_get_knowledge_page_context", { projectRoot: page.projectRoot, slug: SLUG });
  report.check("the Agent's read names the requests that wait", list.page.updateRequests?.length === 1, Object.keys(list.page));
}

await next.close();
await today.close();
report.finish();
process.exit();
