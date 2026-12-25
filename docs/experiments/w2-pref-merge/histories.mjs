// node docs/experiments/w2-pref-merge/histories.mjs [histories 60] [steps 40] [first seed 1]
// Random histories of two real stores against a truth written by the reader's own actions. What the reader saw is read
// from the source tables, not from the product's revision. Exits 1 on any difference.
import { DAY, Pair, passTime } from "./world.mjs";

const [histories, steps, firstSeed] = process.argv.slice(2).concat([60, 40, 1].slice(process.argv.length - 2)).map(Number);
const PAGE = { slug: "fictional-page", title: "Fictional page", question: "What grows here?" };
const TABLE = "attention_preferences";

function randomOf(seed) {
  let state = seed >>> 0;
  return (n) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}

const SOURCES = {
  outstanding: {
    change(pair, store, below) {
      const open = store.db.prepare("SELECT id FROM outstanding_items WHERE status = 'pending' ORDER BY id").all();
      if (open.length > 1 && below(3) === 0) {
        passTime(1);
        store.updateOutstandingItemStatus(open[below(open.length)].id, "completed");
      } else pair.work(store, { nextSteps: [`Fictional step ${pair.keys}`] });
    },
    seen: (store) =>
      store.db.prepare("SELECT id, updated_at FROM outstanding_items WHERE status = 'pending' ORDER BY id").all(),
  },
  knowledge_page: {
    change(pair, store) {
      passTime(1000);
      const page = store.db.prepare("SELECT id FROM knowledge_pages WHERE slug = ?").get(PAGE.slug);
      if (page) store.db.prepare("UPDATE knowledge_pages SET update_requested_at = NULL WHERE id = ?").run(page.id);
      const result = store.requestKnowledgePageUpdate({ projectRoot: pair.root, ...PAGE });
      if (result.outcome !== "knowledge_page_update_requested") throw new Error(JSON.stringify(result));
    },
    seen: (store) =>
      store.db.prepare("SELECT id, version, updated_at, update_requested_at FROM knowledge_pages ORDER BY id").all(),
  },
};

const tally = { steps: 0, imports: 0, hiddenChecks: 0 };
const wrong = new Map();
const note = (what, where) => {
  const entry = wrong.get(what) ?? { count: 0, first: where };
  entry.count += 1;
  wrong.set(what, entry);
};

function run(kind, seed) {
  const below = randomOf(seed);
  const pair = new Pair();
  const source = SOURCES[kind];
  const truth = [null, null];
  const files = [null, null];
  const log = [];
  const seen = (m) => JSON.stringify(source.seen(pair.stores[m]));
  const revisionNow = (m) => pair.item(pair.stores[m], kind)?.sourceRevision;
  source.change(pair, pair.stores[0], below);
  for (let step = 0; step < steps; step += 1) {
    const m = below(2);
    const store = pair.stores[m];
    const choice = below(10);
    const where = () => `${kind} seed ${seed}: ${log.slice(-8).join(" > ")}`;
    tally.steps += 1;
    if (choice < 2) {
      log.push(`${m} changes`);
      source.change(pair, store, below);
    } else if (choice < 5) {
      const item = pair.item(store, kind);
      if (!item) continue;
      const action = ["hide", "snooze", "restore"][below(3)];
      log.push(`${m} ${action}`);
      pair.choose(store, kind, action);
      truth[m] = {
        seen: seen(m),
        revision: item.sourceRevision,
        until: action === "hide" ? Infinity : action === "snooze" ? Date.now() + 7 * DAY : 0,
      };
    } else if (choice < 6) {
      log.push("three days");
      passTime(3 * DAY);
    } else if (choice < 7) {
      log.push(`${m} exports`);
      files[m] = pair.file(store);
    } else {
      const from = below(4) === 0 ? m : 1 - m;
      if (!files[from] || below(3) > 0) files[from] = pair.file(pair.stores[from]);
      const strategy = below(2) === 0 ? "merge" : "newer-wins";
      log.push(`${m} imports ${from} (${strategy})`);
      const input = { bundle: files[from], strategy };
      const before = pair.preferences(store);
      const preview = store.previewProjectDataImport(input);
      store.importProjectData(input);
      tally.imports += 1;
      const after = pair.preferences(store);
      const old = new Map(before.map((entry) => [entry.id, JSON.stringify(entry)]));
      const added = after.filter((entry) => !old.has(entry.id)).length;
      const updated = after.filter((entry) => old.has(entry.id) && old.get(entry.id) !== JSON.stringify(entry)).length;
      if (preview.additions[TABLE] !== added || preview.updates[TABLE] !== updated)
        note("the preview's count is not what was written", where());
      if (preview.conflicts[TABLE] > 0) note("a choice is reported as a conflict", where());
      const again = store.importProjectData(input);
      if (again.additions[TABLE] + again.updates[TABLE] > 0 || again.conflicts[TABLE] > 0)
        note("the second import of one file is not empty", where());
    }
    for (const at of [0, 1]) {
      const item = pair.item(pair.stores[at], kind);
      if (!item) continue;
      tally.hiddenChecks += 1;
      const hidden = item.preference.state !== "visible";
      const own = truth[at];
      const chosen = own !== null && own.until > Date.now() && own.seen === seen(at);
      if (hidden && !chosen)
        note(
          own?.revision === revisionNow(at) && own.until > Date.now()
            ? "SAME REVISION: other content under the revision the reader put off"
            : "hidden without the reader's choice",
          where(),
        );
      if (!hidden && chosen) note("the reader's own choice is lost", where());
    }
  }
  pair.close();
}

for (const kind of Object.keys(SOURCES))
  for (let seed = firstSeed; seed < firstSeed + histories; seed += 1) run(kind, seed);
console.log(JSON.stringify(tally));
for (const [what, { count, first }] of wrong) console.log(`${what}: ${count}\n  ${first}`);
console.log(`隨機歷史：差異 ${[...wrong.values()].reduce((sum, { count }) => sum + count, 0)}`);
if (wrong.size > 0) process.exitCode = 1;
