import { World, accept, buildProjections, done, note, symptom } from "./lib.mjs";

const PATH = "src/special/widget.ts";
const w = new World();
const rule = w.record("special", { title: "Fictional alpha", body: "One fictional rule.", appliesTo: ["src/special/**"] });
let added = 0;
const fill = (total) => {
  for (; added < total - 1; added += 1)
    w.record(`f${added}`, { title: `Filler ${added}`, body: "Unrelated.", appliesTo: [`lib/area-${added}/**`] });
};
const partial = (value) => /"state":"partial"|applies_to_scan|appliesToScan|"truncated":true|"scanTruncated":true/.test(JSON.stringify(value));
function read() {
  buildProjections(w.store);
  const readers = {
    recall: w.store.recall({ projectRoot: w.root, paths: [PATH], limit: 8 }),
    context: w.store.getContext(w.root, { paths: [PATH] }),
    search: w.store.searchKnowledgeForAgent({ projectRoot: w.root, query: PATH, limit: 8 }),
    history: w.store.getFileHistory({ projectRoot: w.root, paths: [PATH] }),
  };
  return Object.fromEntries(
    Object.entries(readers).map(([name, answer]) => [
      name,
      { found: JSON.stringify(answer).includes(rule), partial: partial(answer) },
    ]),
  );
}
const complete = { found: true, partial: false };
for (const total of [1999, 2000]) {
  fill(total);
  const answers = read();
  for (const [name, answer] of Object.entries(answers)) accept(1, `${total} rows, ${name}: found, no mark`, answer, complete);
}
fill(2001);
const answers = read();
note("2,001 rows", answers);
for (const [name, answer] of Object.entries(answers))
  symptom(`2,001 rows, ${name}: found, or marked as not read to the end`, answer.found || answer.partial, true);
done(612);
