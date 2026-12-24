// One row with a given pair of vectors on two computers, and one import: every cell of the rule, for each table.
import { history, versions } from "./lab.mjs";
import { World } from "./truth.mjs";
import { RULES, importFile } from "./rule.mjs";

const COLUMN = { sessions: "title", knowledge: "body", session_decisions: "review_reason", outstanding_items: "status", knowledge_pages: "title" };
const TIME = { sessions: "content_updated_at", session_decisions: "reviewed_at" };
export const VECTORS = [{}, { A: 1 }, { B: 1 }, { A: 1, B: 1 }];
export const CELLS = {
  "same content": { file: { A: 2, B: 1 }, here: { A: 1, B: 2 }, same: true },
  "file covers": { file: { A: 2, B: 1 }, here: { A: 1, B: 1 } },
  "here covers": { file: { A: 1, B: 1 }, here: { A: 1, B: 2 } },
  diverged: { file: { A: 2, B: 1 }, here: { A: 1, B: 2 } },
  "unknown (file has none)": { file: {}, here: { A: 1, B: 1 } },
  "unknown (none here)": { file: { A: 1 }, here: {} },
  "equal, other content": { file: { A: 1, B: 1 }, here: { A: 1, B: 1 } },
};
const clean = (vv) => JSON.stringify(versions.joined(vv, {}));

export function runPairs({ table, strategy, decision }) {
  history.useClock();
  const world = new World(`pairs-${table}-${strategy}-${decision ? "wrong" : ""}`, 2, {});
  history.seedRows(world);
  world.share();
  const [a, b] = world.machines;
  const { id } = a.store.db.prepare(`SELECT id FROM ${table} ORDER BY id LIMIT 1`).get();
  const key = `${table} ${id}`;
  const one = ({ file, here, same }, newer, pick) => {
    const words = table === "outstanding_items" ? ["completed", "not_needed"] : ["From the file.", "From here."];
    for (const { store } of [a, b]) {
      const mine = store === b.store;
      const at = `2031-01-0${mine === (newer === "local") ? 2 : 1}T00:00:00.000Z`;
      if (table === "session_decisions") store.db.prepare("UPDATE session_decisions SET review_status = 'rejected', reviewed_by = 'user' WHERE id = ?").run(id);
      store.db.prepare(`UPDATE ${table} SET ${COLUMN[table]} = ?, ${TIME[table] ?? "updated_at"} = ? WHERE id = ?`).run(mine && !same ? words[1] : words[0], at, id);
      versions.write(store.db, table, id, mine ? here : file);
    }
    const read = () => versions.contentsOf(b.store.db).get(key);
    const [was, sent] = [read(), versions.contentsOf(a.store.db).get(key)];
    const { listed, dispositions, result } = importFile(b, versions.exported(a), { strategy, rule: RULES.causes, decision, choices: new Map(pick ? [[key, pick]] : []) });
    const now = read();
    const entry = dispositions.get(key);
    const conflicts = result.conflictDetails ?? result.conflicts?.details ?? [];
    return {
      row: was === sent ? "same" : now === sent ? "file" : now === was ? "here" : "neither",
      plan: entry?.disposition ?? "none",
      product: Array.isArray(conflicts) ? (conflicts.find((each) => each.table === table && each.id === id)?.category ?? "") : "",
      reason: entry?.category ?? "",
      why: listed.get(key)?.why ?? "",
      file: clean(file), here: clean(here), after: clean(versions.read(b.store.db, table, id)),
    };
  };
  const grid = [];
  for (const [cell, given] of Object.entries(CELLS))
    for (const newer of ["file", "local"])
      for (const pick of ["", "file", "local"]) if (!(given.same && pick)) grid.push({ table, strategy, cell, newer, pick, ...one(given, newer, pick) });
  const found = [];
  let cases = 0;
  for (const file of VECTORS)
    for (const here of VECTORS)
      for (const same of [true, false])
        for (const newer of ["file", "local"]) {
          cases += 1;
          const { row, why, after } = one({ file, here, same }, newer);
          const name = `${table} file ${JSON.stringify(file)} here ${JSON.stringify(here)} ${same ? "same" : "other"} content, ${newer} newer`;
          const none = clean(file) === "{}" || clean(here) === "{}";
          if (same && why) found.push(`${name}: listed`);
          if (same && ["A", "B"].some((author) => (JSON.parse(after)[author] ?? 0) !== Math.max(file[author] ?? 0, here[author] ?? 0))) found.push(`${name}: vector ${after}`);
          if (!same && none && row !== "here") found.push(`${name}: overwritten`);
          if (!same && none && !why) found.push(`${name}: not listed`);
          // Two vectors that both have an edit the other lacks: what each upgrade gives its own rows.
          if (!same && !none && clean(file) === '{"A":1}' && clean(here) === '{"B":1}' && (row !== "here" || !why)) found.push(`${name}: a first version decided`);
        }
  world.close();
  return { grid, cases, found };
}
