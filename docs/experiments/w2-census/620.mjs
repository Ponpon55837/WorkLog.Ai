import { World, accept, done, expectOutcome, symptom, tick } from "./lib.mjs";

const SLUG = "architecture";
const ROUTES = "src/harbor/routes.ts";
const PADDING = " The verified rule for this fictional topic stays small and cites its sources.".repeat(6);
const day = (n, hour = 10) => new Date(Date.UTC(2029, 10, n, hour)).toISOString();

function setup() {
  const w = new World("harbor");
  const at = (key, when, changedFiles) => w.session(key, { completedAt: when, ...(changedFiles ? { changedFiles } : {}) });
  const routing = at("routing", day(10), [ROUTES]);
  const queue = at("queue", day(10, 11), ["src/harbor/queue.ts"]);
  const docs = at("docs", day(12), ["docs/harbor.md"]);
  tick();
  w.store.requestKnowledgePageUpdate({ projectRoot: w.root, slug: SLUG });
  const read = (reviewOnly = true) => {
    tick();
    return w.store.getKnowledgePageContext({ projectRoot: w.root, slug: SLUG, ...(reviewOnly ? { reviewOnly } : {}) });
  };
  const section = (heading, id) => ({ heading, content: `${heading} is settled.${PADDING}`, sourceSessionIds: [id] });
  const context = read(false);
  tick();
  expectOutcome(
    w.store.saveKnowledgePage({
      projectRoot: w.root,
      slug: SLUG,
      idempotencyKey: "v1",
      sections: [section("Routing", routing), section("Queueing", queue), section("Docs", docs)],
      reviewToken: context.reviewToken,
    }),
    "knowledge_page_saved",
  );
  const late = at("late", day(9));
  const confirm = ({ reviewToken, sessions }) => {
    tick();
    const last = sessions.filter(({ reasons }) => !reasons || reasons.includes("new")).at(-1)?.id;
    return w.store.markKnowledgePageChecked({
      projectRoot: w.root,
      slug: SLUG,
      reviewToken,
      ...(last ? { throughSessionId: last } : {}),
    });
  };
  const files = (changedFiles = [ROUTES], sessionId = late) => {
    tick();
    return expectOutcome(
      w.store.updateSessionMetadata({ sessionId, projectRoot: w.root, changedFiles }),
      "updated",
    );
  };
  const link = (sessionId, relatedSessionId) => {
    tick();
    w.store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked: true }, "web");
  };
  const page = () => w.store.listKnowledgePages({ projectRoot: w.root }).items[0];
  /** The headings the late Session waits under, and the page's own state. */
  const see = () => ({
    sections: (read().sections ?? [])
      .filter((item) => [...(item.lateSessionIds ?? []), ...(item.newSessionIds ?? [])].includes(late))
      .map((item) => item.heading),
    status: page().status,
  });
  return { w, routing, late, at, read, confirm, files, link, see, page };
}
const waiting = { sections: ["Routing"], status: "has_new_data" };
const quiet = { sections: [], status: "fresh" };
{
  const x = setup();
  x.at("next", day(14), [ROUTES]);
  x.confirm(x.read(false));
  accept(4, "row 1, before the files: quiet", x.see(), quiet);
  x.files();
  symptom("row 1: files added after the confirmation bring the late Session back", x.see(), waiting);
  x.confirm(x.read(false));
  accept(2, "row 1: a new token clears it", x.see(), quiet);
  x.files();
  accept(3, "row 1: the same files again: quiet", x.see(), quiet);
  tick();
  x.w.store.updateSessionWorkSummary({ sessionId: x.late, idempotencyKey: "words", mode: "patch", workSummary: { outcomes: ["Unrelated words."] } });
  accept(3, "row 1: an unrelated summary change: quiet", x.see(), quiet);
}
{
  const x = setup();
  x.at("next", day(14), [ROUTES]);
  const stale = x.read(false);
  x.files();
  x.confirm(stale);
  symptom("row 2: a token read before the files does not clear it", x.see(), waiting);
  x.confirm(x.read(false));
  accept(2, "row 2: a token read after them does", x.see(), quiet);
}
for (const forward of [true, false]) {
  const x = setup();
  x.at("next", day(14), [ROUTES]);
  x.confirm(x.read(false));
  x.link(...(forward ? [x.late, x.routing] : [x.routing, x.late]));
  symptom(`row 3: a link ${forward ? "to" : "from"} a cited source brings the late Session back`, x.see(), waiting);
  x.confirm(x.read(false));
  accept(2, "row 3: a new token clears it", x.see(), quiet);
  x.link(...(forward ? [x.late, x.routing] : [x.routing, x.late]));
  accept(3, "row 3: the same link again: quiet", x.see(), quiet);
}
{
  const x = setup();
  x.at("next", day(14), [ROUTES]);
  x.files();
  accept(2, "row 4 (control): files before the read are listed late", x.see(), waiting);
  x.confirm(x.read(false));
  x.w.void(x.late);
  accept(3, "a voided late Session does not wait", x.see().sections, []);
}
{
  const x = setup();
  x.at("next", day(14), [ROUTES]);
  x.confirm(x.read(false));
  const other = new World("elsewhere", x.w.store);
  const foreign = other.session("foreign", { completedAt: day(9) });
  x.link(foreign, x.routing);
  accept(3, "a link from another project: the page stays fresh", x.see(), quiet);
}
done(620);
