// Two machines with the same reminder, each with its own choice. After a file goes from one to the other, the receiver's
// choice and what it had seen are still its own; only the records that came with the file can bring the reminder back.
//   node run-machines.mjs
import { join } from "node:path";
import { DAY, folder, open, patched, Project, tick } from "./world.mjs";
import { KINDS } from "./kinds.mjs";

const pairOf = (p, { kind, sourceId }) =>
  JSON.stringify(
    p.store.db
      .prepare(
        "SELECT source_revision, state, snoozed_until FROM attention_preferences WHERE kind = ? AND source_id = ?",
      )
      .get(kind, sourceId),
  );
/** What the other machine does before it sends its file, and whether the receiver's hidden reminder comes back. */
const EVENTS = {
  沒有動: { act: () => {}, back: false },
  收了無關紀錄: { act: (p) => p.session(), back: false },
  收了相關紀錄: { act: (p, r, d) => d.related(p, r), back: true, records: true },
  作廢一筆看過的: { act: (p, r) => p.void(r.truth.newest(), true), back: false, records: true },
  收了相關紀錄並自己隱藏: {
    act: (p, r, d) => {
      d.related(p, r);
      p.prefer(r.kind, r.sourceId, "hide");
    },
    back: true,
    records: true,
  },
  把提醒取消隱藏: { act: (p, r) => p.prefer(r.kind, r.sourceId, "restore"), back: false, hides: true },
};

let red = 0;
let cases = 0;
for (const [name, definition] of Object.entries(KINDS)) {
  for (const [event, { act, back, records, hides }] of Object.entries(EVENTS)) {
    if (records && !definition.related) continue;
    // An open request does not travel with the file, so the receiver has no reminder to hide.
    if (name === "報告請求") continue;
    for (const choice of ["hide", "snooze"]) {
      const a = new Project(open(patched, join(folder("a"), "work.db")), "Apiary");
      const reminder = definition.setup(a);
      if (hides) a.prefer(reminder.kind, reminder.sourceId, "hide");
      const b = Object.create(Project.prototype);
      Object.assign(b, { store: open(patched, join(folder("b"), "work.db")), root: folder("copy"), id: a.id });
      b.import(a.export());
      b.store.db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(b.root, b.id);
      b.store.updateProject(b.id, { status: "tracked" });
      b.prefer(reminder.kind, reminder.sourceId, choice);
      const kept = pairOf(b, reminder);
      act(a, reminder, definition);
      b.import(a.export());
      cases += 1;
      const problems = [];
      if (pairOf(b, reminder) !== kept) problems.push("本機的一對被改了");
      const item = b.item(reminder.kind, reminder.sourceId);
      if (item?.hidden !== !back)
        problems.push(`應該${back ? "出現" : "隱藏"}，實際 ${item ? (item.hidden ? "隱藏" : "出現") : "沒有"}`);
      if (choice === "snooze") {
        tick(8 * DAY);
        if (b.item(reminder.kind, reminder.sourceId)?.hidden !== false) problems.push("延後到期後沒有出現");
      }
      if (problems.length > 0) {
        red += 1;
        console.log(`紅：${name}｜${event}｜${choice}：${problems.join("；")}`);
      }
      a.store.close();
      b.store.close();
    }
  }
}
console.log(`兩台機器 ${cases} 例，紅 ${red}`);
process.exitCode = red ? 1 : 0;
