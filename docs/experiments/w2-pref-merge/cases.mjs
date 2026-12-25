// node docs/experiments/w2-pref-merge/cases.mjs
// Named cases on two real stores: `value` is what the built storage package does, `right` what it should do.
import { DAY, Pair, passTime } from "./world.mjs";

const TABLE = "attention_preferences";
const DECISION = { text: "Use the fictional cedar label", origin: "agent_autonomous" };
let differs = 0;
const show = (name, value, right) => {
  const same = JSON.stringify(value) === JSON.stringify(right);
  if (!same) differs += 1;
  console.log(`${same ? "right" : "WRONG"} | ${name} | ${JSON.stringify(value)}${same ? "" : ` | right: ${JSON.stringify(right)}`}`);
};
const using = (run, options) => {
  const pair = new Pair(options);
  try {
    run(pair, ...pair.stores);
  } finally {
    pair.close();
  }
};
const carry = (pair, from, to, strategy = "newer-wins") => to.importProjectData({ bundle: pair.file(from), strategy });
const state = (pair, store, kind) => pair.item(store, kind)?.preference.state;

for (const action of ["hide", "snooze"])
  using((pair, here, there) => {
    pair.work(here, { nextSteps: ["First fictional step"] });
    pair.choose(here, "outstanding", action);
    carry(pair, here, there);
    pair.work(there, { nextSteps: ["Second fictional step"] });
    pair.choose(there, "outstanding", action);
    carry(pair, there, here);
    show(`${action}: two steps only the other computer put off`, state(pair, here, "outstanding"), "visible");
  });

using((pair, here, there) => {
  pair.work(here, { nextSteps: ["First fictional step"] });
  pair.choose(here, "outstanding", "restore");
  carry(pair, here, there);
  pair.work(here, { nextSteps: ["Second fictional step"] });
  pair.choose(here, "outstanding", "hide");
  passTime(DAY);
  pair.choose(there, "outstanding", "restore");
  carry(pair, there, here);
  show("own choice on unchanged content after a newer file", state(pair, here, "outstanding"), "hidden");
});

using((pair, here, there) => {
  pair.work(here, { nextSteps: ["First fictional step"] });
  carry(pair, here, there);
  pair.choose(here, "outstanding", "hide");
  pair.choose(there, "outstanding", "hide");
  const results = ["merge", "newer-wins"].map((strategy) => carry(pair, there, here, strategy).conflicts[TABLE]);
  show("both computers chose by themselves: conflicts reported [merge, newer-wins]", results, [0, 0]);
});

using((pair, here, there) => {
  pair.work(here, { nextSteps: ["First fictional step"] });
  pair.choose(here, "outstanding", "hide");
  carry(pair, here, there);
  const bundle = pair.file(here);
  const { planDigest } = there.previewProjectDataImport({ bundle });
  pair.choose(there, "outstanding", "snooze");
  let outcome;
  try {
    outcome = there.importProjectData({ bundle, expectedPlanDigest: planDigest }).outcome;
  } catch (error) {
    outcome = error.code;
  }
  show("a reminder put off between preview and confirmation", outcome, "project_data_imported");
});

using((pair, here) => {
  const request = here.createReportSynthesisRequest({
    period: "day",
    date: "2030-03-01",
    timeZone: "UTC",
    projectId: pair.projectId,
  }).request;
  const [, there] = pair.stores;
  if (!pair.item(here, "synthesis")) throw new Error("No reminder of the request");
  pair.choose(here, "synthesis", "hide");
  carry(pair, here, there);
  const count = (sql) => there.db.prepare(sql).get(request.id).n;
  show(
    "a file's open request is not carried: [requests, preferences of it]",
    [
      count("SELECT count(*) AS n FROM report_synthesis_requests WHERE id = ?"),
      count("SELECT count(*) AS n FROM attention_preferences WHERE source_id = ?"),
    ],
    [0, 0],
  );
});

using((pair, here, there) => {
  // An older step made on the other computer arrives in the place of one closed here: same number, latest time and ID.
  const older = pair.work(there, { nextSteps: ["A step this reader has never seen"] });
  const id = (store, session) => store.db.prepare("SELECT id FROM outstanding_items WHERE source_session_id = ?").get(session).id;
  const unseen = id(there, older.id);
  const [closed] = [pair.work(here, { nextSteps: ["To be closed"] })];
  let last;
  do last = pair.work(here, { nextSteps: ["The latest step"] });
  while (id(here, last.id) < unseen && here.updateOutstandingItemStatus(id(here, last.id), "completed"));
  if (id(here, closed.id) > id(here, last.id)) here.db.prepare("UPDATE outstanding_items SET id = '0' WHERE id = ?").run(id(here, closed.id));
  pair.choose(here, "outstanding", "hide");
  here.updateOutstandingItemStatus(id(here, closed.id), "completed");
  carry(pair, there, here, "merge");
  const open = here.db.prepare("SELECT id FROM outstanding_items WHERE status = 'pending'").all();
  if (!open.some((row) => row.id === unseen) || open.length !== 2) throw new Error("The case was not made");
  show("REVISION: an older unseen step in place of a closed one", state(pair, here, "outstanding"), "visible");
});

using((pair, here, there) => {
  const session = pair.work(here, { decisions: [DECISION] });
  carry(pair, here, there);
  // Older versions filled this table on each computer by itself, so the same words can have two IDs.
  there.db.prepare("UPDATE session_decisions SET id = 'local-id' WHERE session_id = ?").run(session.id);
  pair.choose(there, "decision", "hide");
  const result = carry(pair, here, there, "merge");
  if (result.replacedLocal.session_decisions !== 1) throw new Error("The decision was not replaced");
  show("a hidden decision whose ID the file replaces (same words)", state(pair, there, "decision"), "hidden");
});

using(
  (pair, here) => {
    const session = pair.work(here, { nextSteps: ["A step"], decisions: [DECISION] });
    for (const kind of ["outstanding", "decision"]) pair.choose(here, kind, "hide");
    here.setSessionVoid({ sessionId: session.id, voided: true, reason: "Fictional void." });
    here.deleteSession(session.id);
    const left = pair.preferences(here).map((row) => [row.kind, row.source_id === pair.projectId]);
    show("left after a Session is deleted for good: [kind, its source is the project]", left, [["outstanding", true]]);
    pair.work(here, { nextSteps: ["A later step"] });
    show("... and a later step", state(pair, here, "outstanding"), "visible");
  },
  { files: true },
);

using((pair, here, there) => {
  const session = pair.work(here);
  carry(pair, here, there);
  passTime(1000);
  here.updateSessionWorkSummary({
    sessionId: session.id,
    idempotencyKey: "fictional-secret",
    mode: "replace",
    reason: "Fictional correction.",
    workSummary: { outcomes: [`token ghp_${"a1B2".repeat(9)}`], scope: [], decisions: [], verification: [], nextSteps: [] },
  });
  carry(pair, here, there);
  const [mine, theirs] = pair.stores.map((store) =>
    store.db.prepare("SELECT redaction_count AS n, work_summary_json AS text FROM sessions WHERE id = ?").get(session.id),
  );
  if (mine.text !== theirs.text) throw new Error("The text was not taken");
  show("SIBLING sessions.redaction_count: masked values counted beside the same text [here, there]", [mine.n, theirs.n], [1, 1]);
});

for (const change of [{ body: "New fictional body" }, { title: "New fictional title" }])
  using((pair, here, there) => {
    const { knowledge } = here.recordKnowledge({
      projectRoot: pair.root,
      idempotencyKey: "fact",
      kind: "gotcha",
      title: "Fictional title",
      body: "Fictional body",
    });
    carry(pair, here, there);
    passTime(1000);
    there.setKnowledgeConvention({ projectRoot: pair.root, knowledgeId: knowledge.id, confirmed: true });
    here.updateKnowledge({ projectRoot: pair.root, knowledgeId: knowledge.id, ...change });
    carry(pair, here, there);
    const row = there.db
      .prepare("SELECT convention_confirmed_at AS at, convention_withdrawal_json AS withdrawal FROM knowledge WHERE id = ?")
      .get(knowledge.id);
    show(
      `SIBLING knowledge convention: ${Object.keys(change)[0]} from the file under a confirmation made here`,
      [row.at, JSON.parse(row.withdrawal)?.reason],
      [null, "import_changed"],
    );
  });

console.log(`情境：與應有結果不同 ${differs}`);
if (differs > 0) process.exitCode = 1;
