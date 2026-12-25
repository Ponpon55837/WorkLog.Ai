// Random histories on the real store: Sessions, corrections, closing by the web, by a later Session and by a cleanup,
// reopening, voiding, dates in four zones and a clock that sleeps across midnights. After every step every read of the
// prototype is compared with the truth. `faults` runs a wrong version; the count of differences is the answer.
import { ReviewDates } from "./review-date.mjs";
import { Truth } from "./truth.mjs";
import { DAY, MINUTE, passTime, randomOf, setClock, World } from "./world.mjs";
import { addCalendarDays, calendarDateIn } from "../../../packages/core/dist/index.js";

const ZONES = ["Asia/Taipei", "America/Los_Angeles", "UTC", "Pacific/Auckland"];
const VIEWS = ["now", "later", "all"];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export function runHistory(seed, steps, faults = {}, seen = {}) {
  setClock("2030-03-01T02:00:00.000Z");
  const random = randomOf(seed);
  const world = new World();
  const differences = [];
  try {
    world.addProject("Orchard");
    world.addProject("Apiary");
    const dates = new ReviewDates(world.db, faults);
    const truth = new Truth();
    const sessions = [];
    let words = 0;
    let stale;
    const count = (name) => (seen[name] = (seen[name] ?? 0) + 1);
    const differ = (what, step) => differences.push(`seed ${seed} step ${step}: ${what}`);
    const steps_ = (n) => Array.from({ length: n }, () => `Fictional follow-up number ${(words += 1)} of the orchard`);
    const pendingIds = () => world.listed("pending").map((item) => item.id);
    const some = (ids, most) => [...new Set(Array.from({ length: 1 + random.below(most) }, () => random.pick(ids)))];

    const act = {
      session() {
        const list = steps_(random.below(4));
        const project = random.pick(world.projects);
        sessions.push({ id: world.finalize(project, list).id, project, list, voided: false });
      },
      defer() {
        const ids = pendingIds();
        if (ids.length === 0) return;
        const chosen = some(ids, 3);
        const zone = random.pick(ZONES);
        const date = addCalendarDays(calendarDateIn(zone, Date.now()), 1 + random.below(4));
        const result = dates.defer({ itemIds: chosen, date, timeZone: zone });
        if (result.outcome !== "deferred") throw new Error(JSON.stringify(result));
        truth.set(chosen, zone, date);
      },
      cancel() {
        const waiting = [...truth.dates.keys()].filter((id) => truth.waits(id, Date.now()) && pendingIds().includes(id));
        if (waiting.length === 0) return;
        const chosen = some(waiting, 2);
        dates.defer({ itemIds: chosen, date: null });
        truth.set(chosen, "UTC", null);
      },
      closeOnWeb() {
        const ids = pendingIds();
        if (ids.length === 0) return;
        world.store.batchUpdateOutstandingItemStatus({
          itemIds: some(ids, 3),
          status: random.pick(["completed", "not_needed"]),
          expectedStatus: "pending",
        });
      },
      closeByAgent() {
        const ids = pendingIds();
        if (ids.length === 0) return;
        const project = random.pick(world.projects);
        world.finalize(project, [], { resolvedOutstandingItemIds: some(ids, 3) });
      },
      closeByCleanup() {
        const project = random.pick(world.projects);
        const items = world.listed("pending", project.id);
        if (items.length === 0) return;
        const evidence = world.finalize(project, []);
        const opened = world.store.createOutstandingCleanupRequest({
          projectId: project.id,
          idempotencyKey: `fictional-request-${(world.keys += 1)}`,
        });
        if (opened.outcome !== "created" && !opened.request) throw new Error(JSON.stringify(opened));
        // A date set while an Agent holds the request must not make its snapshot stale.
        const [item] = items;
        const date = addCalendarDays(calendarDateIn("UTC", Date.now()), 2);
        dates.defer({ itemIds: [item.id], date, timeZone: "UTC" });
        truth.set([item.id], "UTC", date);
        world.keys += 1;
        const result = world.store.submitOutstandingCleanupProposals({
          requestId: opened.request.id,
          idempotencyKey: `fictional-cleanup-${world.keys}`,
          examinedItemIds: items.slice(0, 100).map((candidate) => candidate.id),
          proposals: [
            { itemId: item.id, status: "completed", evidenceSessionIds: [evidence.id], reason: "Fictional proof." },
          ],
        });
        count(`cleanup:${result.outcome}`);
        if (world.listed("completed", project.id).every((closed) => closed.id !== item.id))
          differ(`the cleanup verdict was refused: ${JSON.stringify(result).slice(0, 200)}`, "cleanup");
        world.store.cancelOutstandingCleanupRequest(opened.request.id);
      },
      reopen() {
        const closed = [...world.listed("completed"), ...world.listed("not_needed")].map((item) => item.id);
        if (closed.length > 0) world.store.updateOutstandingItemStatus(random.pick(closed), "pending");
      },
      rewrite() {
        const open = sessions.filter((session) => !session.voided && session.list.length > 0);
        if (open.length === 0) return;
        const session = random.pick(open);
        const at = random.below(session.list.length);
        const kind = random.below(3);
        if (kind === 0) session.list = session.list.map((text, i) => (i === at ? `${text} (again)` : text));
        else if (kind === 1) session.list = [...steps_(1), ...session.list];
        else session.list = session.list.filter((_, i) => i !== at);
        world.rewriteSteps(session.id, session.list);
      },
      voided() {
        if (sessions.length === 0) return;
        const session = random.pick(sessions);
        session.voided = !session.voided;
        world.store.setSessionVoid({ sessionId: session.id, voided: session.voided, reason: "Fictional void." });
      },
      sleep: () => passTime(random.pick([MINUTE, 5 * 60 * MINUTE, DAY / 2, DAY, 3 * DAY])),
      toMidnight() {
        const next = [...truth.dates.values()].filter((at) => at > Date.now()).sort((a, b) => a - b)[0];
        if (next !== undefined) setClock(next - 1 + random.below(2));
      },
      choose() {
        const view = random.pick(VIEWS);
        stale = { view, ids: dates.ids({ view }).ids };
      },
      submitChosen() {
        if (!stale) return;
        const pending = new Set(pendingIds());
        const itemIds = stale.ids.filter((id) => pending.has(id)).slice(0, 100);
        const { view } = stale;
        stale = undefined;
        if (itemIds.length === 0) return;
        const outside = dates.outsideView(itemIds, view);
        const expected = itemIds.filter((id) => view !== "all" && truth.waits(id, Date.now()) !== (view === "later"));
        if (expected.length > 0) count("staleSelection");
        if (!same([...outside].sort(), [...expected].sort())) differ(`the batch chosen in ${view} refuses others`, "guard");
        const kept = itemIds.filter((id) => !outside.includes(id));
        if (kept.length > 0)
          world.store.batchUpdateOutstandingItemStatus({ itemIds: kept, status: "completed", expectedStatus: "pending" });
      },
    };
    const weights = {
      session: 5, defer: 6, cancel: 2, closeOnWeb: 2, closeByAgent: 2, closeByCleanup: 1, reopen: 4, rewrite: 3,
      voided: 1, sleep: 3, toMidnight: 3, choose: 2, submitChosen: 2,
    };
    const deck = Object.entries(weights).flatMap(([name, weight]) => Array(weight).fill(name));

    for (let step = 0; step < steps; step += 1) {
      const name = step < 3 ? "session" : random.pick(deck);
      act[name]();
      count(name);
      truth.observe([...world.listed("completed"), ...world.listed("not_needed")].map((item) => item.id));
      // Items of a voided Session are in no list; what they hold is judged once the Session is back.
      const now = Date.now();
      const projectId = random.pick([undefined, ...world.projects.map((project) => project.id)]);
      const pending = world.listed("pending", projectId);
      const pageSize = 1 + random.below(5);
      for (const view of VIEWS) {
        const expected = truth.view(pending, view, now);
        if (view === "later" && expected.length > 0) count("waiting");
        const read = [];
        let total;
        for (let page = 1; page === 1 || (page - 1) * pageSize < total; page += 1) {
          const answer = dates.list({ projectId, view, page, pageSize });
          total = answer.total;
          read.push(...answer.items);
        }
        if (total !== expected.length) differ(`${name}: total of ${view} is ${total}, not ${expected.length}`, step);
        if (!same(read.map((item) => item.id), expected.map((item) => item.id))) differ(`${name}: the pages of ${view}`, step);
        for (const item of read)
          if ((item.until === null ? undefined : Date.parse(item.until)) !== (truth.waits(item.id, now) ? truth.dates.get(item.id) : undefined))
            differ(`${name}: the date shown in ${view}`, step);
        const walked = [];
        for (let after = 0; after !== undefined; ) {
          const page = dates.ids({ projectId, view, after, limit: 1 + random.below(4) });
          walked.push(...page.ids);
          after = page.next;
        }
        if (!same([...walked].sort(), expected.map((item) => item.id).sort())) differ(`${name}: select-all of ${view}`, step);
      }
    }
    return differences;
  } finally {
    world.close();
  }
}
