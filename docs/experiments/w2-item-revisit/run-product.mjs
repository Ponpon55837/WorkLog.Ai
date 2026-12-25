// node docs/experiments/w2-item-revisit/run-product.mjs [--merge-kept-whole]
// The option keeps a preference this computer holds whole when a file is merged (the change this design asks for in
// `LOCAL_DERIVED_FIELDS`), set on the built module in memory; no product file is changed.
// What the released code does today: the table of the issue, what a stored item date meets in the paths this design does
// not change (attention, cleanup, context, export, import, deletion), and what those paths would have to change.
import { ReviewDates } from "./review-date.mjs";
import { DAY, passTime, setClock, World } from "./world.mjs";

const fixed = process.argv.includes("--merge-kept-whole");
if (fixed) {
  const { LOCAL_DERIVED_FIELDS } = await import("../../../packages/storage/dist/project-data-transfer.js");
  LOCAL_DERIVED_FIELDS.attention_preferences = ["source_revision", "state", "snoozed_until", "revision", "updated_at"];
}
let failed = 0;
function show(name, actual, expected) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) failed += 1;
  console.log(`${ok ? "as expected" : "UNEXPECTED"} | ${name} | ${JSON.stringify(actual)}${ok ? "" : ` expected ${JSON.stringify(expected)}`}`);
}
const TAIPEI = "Asia/Taipei";
const reminder = (world, project, view) => world.store.getAttention({ projectId: project.id, kind: "outstanding", view }).items;
const counts = (world, project) => [
  reminder(world, project).map((item) => item.count),
  reminder(world, project, "suppressed").map((item) => item.count),
  world.listed("pending", project.id).length,
];
const preferences = (world) =>
  world.db.prepare("SELECT source_id, state, snoozed_until, source_revision, revision FROM attention_preferences ORDER BY source_id").all();
const revisionOf = (world, id) =>
  world.db.prepare("SELECT lower(hex(updated_at)) || '0000000000000000' AS r FROM outstanding_items WHERE id = ?").get(id).r;

{
  const world = new World();
  const project = world.addProject("Orchard");
  world.finalize(project, ["Wait for a week of fictional samples", "Check the fictional label now"]);
  show("issue table, start: [reminder, put off, list]", counts(world, project), [[2], [], 2]);
  const [item] = reminder(world, project);
  world.store.updateAttentionPreference({
    projectId: project.id, kind: "outstanding", sourceId: item.sourceId, sourceRevision: item.sourceRevision,
    expectedRevision: 0, action: "snooze",
  });
  show("issue table, reminder put off seven days", counts(world, project), [[], [2], 2]);
  world.finalize(project, ["A third fictional follow-up"]);
  show("issue table, one more item", counts(world, project), [[3], [], 3]);

  const dates = new ReviewDates(world.db);
  const waiting = world.listed("pending", project.id).find((entry) => entry.text.startsWith("Wait"));
  const before = reminder(world, project)[0].sourceRevision;
  let refused;
  try {
    world.store.updateAttentionPreference({
      projectId: project.id, kind: "outstanding", sourceId: waiting.id, sourceRevision: revisionOf(world, waiting.id),
      expectedRevision: 0, action: "snooze",
    });
  } catch (error) {
    refused = error.code;
  }
  show("today's service, asked for one item", refused, "not_found");
  dates.defer({ itemIds: [waiting.id], date: "2030-03-08", timeZone: TAIPEI });
  show("the project reminder is unchanged by an item date", reminder(world, project)[0].sourceRevision === before, true);
  show("views [all, now, later] of the project", ["all", "now", "later"].map((view) => dates.list({ projectId: project.id, view }).total), [3, 2, 1]);
  const context = world.store.getContext(project.root);
  show("the Agent's context still counts it", context.pendingOutstandingItemsTotal ?? context.outcome, 3);

  const session = world.db.prepare("SELECT source_session_id AS id FROM outstanding_items WHERE id = ?").get(waiting.id).id;
  world.store.setSessionVoid({ sessionId: session, voided: true, reason: "Fictional void." });
  world.store.deleteSession(session);
  show("rows left behind for the item once its Session is deleted for good (to fix: 0)", preferences(world).filter((row) => row.source_id === waiting.id).length, 1);
  world.close();
}

{
  setClock("2030-04-01T02:00:00.000Z");
  const here = new World();
  const there = new World();
  const project = here.addProject("Orchard");
  here.finalize(project, ["Wait for a fictional device"]);
  const [item] = here.listed("pending");
  const a = new ReviewDates(here.db);
  const b = new ReviewDates(there.db);
  a.defer({ itemIds: [item.id], date: "2030-06-01", timeZone: TAIPEI });
  const carry = (from, to) => {
    const result = to.store.importProjectData({ bundle: from.store.exportProjectData({ type: "all" }), remap: [], strategy: "newer-wins" });
    return result.outcome;
  };
  show("a file with an item date is accepted", carry(here, there), "project_data_imported");
  there.db.prepare("UPDATE projects SET status = 'tracked'").run();
  show("a new computer starts with the item in sight", preferences(there).map((row) => row.state), ["visible"]);
  show("... and it is not waiting", b.list({ view: "later" }).total, 0);

  passTime(DAY);
  b.defer({ itemIds: [item.id], date: "2030-05-01", timeZone: TAIPEI });
  carry(there, here);
  show("each computer keeps its own date (June here, May there)", [a, b].map((dates) => dates.list({ view: "later" }).items[0]?.until), [
    "2030-05-31T16:00:00.000Z",
    "2030-04-30T16:00:00.000Z",
  ]);

  // There the item is closed, reopened and put off again; then its file comes here, where the old date is still stored.
  passTime(DAY);
  there.store.updateOutstandingItemStatus(item.id, "completed");
  passTime(1);
  there.store.updateOutstandingItemStatus(item.id, "pending");
  passTime(1);
  b.defer({ itemIds: [item.id], date: "2030-05-01", timeZone: TAIPEI });
  passTime(1);
  carry(there, here);
  show("the item here is now the reopened one", revisionOf(here, item.id) === revisionOf(there, item.id), true);
  show(
    "today's merge keeps the old date here but takes the file's revision: the reopened item is hidden (to fix: 0)",
    a.list({ view: "later" }).total,
    fixed ? 0 : 1,
  );
  here.close();
  there.close();
}

{
  // The same merge with the home page's own reminder, on released code alone: no prototype row is involved.
  setClock("2030-07-01T02:00:00.000Z");
  const here = new World();
  const there = new World();
  const project = here.addProject("Orchard");
  const pointer = (world) => world.store.getAttention({ kind: "outstanding" }).items[0];
  here.finalize(project, ["First fictional step"]);
  const hide = (world) => {
    const item = pointer(world);
    world.store.updateAttentionPreference({
      projectId: item.projectId, kind: item.kind, sourceId: item.sourceId, sourceRevision: item.sourceRevision,
      expectedRevision: item.preference.revision, action: "hide",
    });
  };
  hide(here);
  const carry = (from, to) => to.store.importProjectData({ bundle: from.store.exportProjectData({ type: "all" }), remap: [], strategy: "newer-wins" });
  carry(here, there);
  there.db.prepare("UPDATE projects SET status = 'tracked'").run();
  passTime(DAY);
  const fresh = there.db.prepare("SELECT root_path AS root FROM projects").get().root;
  there.finalize({ id: project.id, root: fresh }, ["Second fictional step"]);
  hide(there);
  passTime(1);
  carry(there, here);
  show(
    "released code: a reminder hidden here at one step is hidden for the two steps only the other computer hid (to fix: 1 visible)",
    here.store.getAttention({ kind: "outstanding" }).items.length,
    fixed ? 1 : 0,
  );
  here.close();
  there.close();
}
console.log(JSON.stringify({ unexpected: failed }));
if (failed > 0) process.exitCode = 1;
