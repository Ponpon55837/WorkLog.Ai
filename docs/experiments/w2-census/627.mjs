import { World, accept, done, note, setNow, symptom, tick } from "./lib.mjs";
import { openWeb } from "./web.mjs";

const DONE = "Run the fictional end-to-end check.";
const DROPPED = "Update the retired fictional template.";
const OPEN = "Link the fictional weekly report.";
const w = new World();
const id = w.session("s", { nextSteps: [DONE, DROPPED, OPEN] });
const pending = (status = "pending") => w.store.listOutstandingItems({ projectId: w.project.id, status, pageSize: 50 }).items;
const set = (text, from, status) => {
  tick();
  const item = pending(from).find((entry) => entry.text === text);
  return w.store.batchUpdateOutstandingItemStatus({ itemIds: [item.id], status, expectedStatus: from });
};
const web = await openWeb();
// One clock for every render: the panel also says how long ago the work was.
const at = Date.now();
const read = async () => {
  setNow(at);
  const detail = w.store.getSessionDetail(id);
  return { panel: await web.panel({ detail }), markdown: web.markdown(detail) };
};
const before = await read();
note("closing", [set(DONE, "pending", "completed").outcome, set(DROPPED, "pending", "not_needed").outcome]);
note("the list keeps", pending().map((item) => item.text));
const after = await read();
symptom("Markdown says which items are closed", after.markdown !== before.markdown, true);
const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
symptom("the panel says which items are closed", text(after.panel) !== text(before.panel), true);
accept(1, "the original words stay in both", [DONE, DROPPED, OPEN].every((item) => after.panel.includes(item) && after.markdown.includes(item)), true);
set(DONE, "completed", "pending");
const reopened = await read();
accept(2, "reopening one changes both again", [reopened.markdown !== after.markdown, text(reopened.panel) !== text(after.panel)], [true, true]);
note("Markdown", after.markdown.slice(-220));
await web.close();
done(627);
