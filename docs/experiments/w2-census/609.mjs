import { PATHS, World, accept, copyOf, done, expectOutcome, importInto, symptom, tick, setNow } from "./lib.mjs";

const SLUG = "architecture";
const page = (w) => w.store.listKnowledgePages({ projectRoot: w.root }).items[0];
const see = (w) => ({ version: page(w).version, requested: page(w).updateRequestedAt !== undefined });
function sections(sessionId, words) {
  return [{ heading: "Routing", content: words, sourceSessionIds: [sessionId] }];
}
/** `order` runs at one time: a save on the Web and a request, `gap` milliseconds after the first. */
function run(path, gap, order = ["save", "request"]) {
  const a = new World();
  const s = a.session("s");
  tick();
  a.store.requestKnowledgePageUpdate({ projectRoot: a.root, slug: SLUG });
  tick();
  const read = a.store.getKnowledgePageContext({ projectRoot: a.root, slug: SLUG });
  expectOutcome(
    a.store.saveKnowledgePage({
      projectRoot: a.root,
      slug: SLUG,
      idempotencyKey: "v1",
      sections: sections(s, "Routes live in one file."),
      reviewToken: read.reviewToken,
    }),
    "knowledge_page_saved",
  );
  const b = copyOf(a);
  tick();
  const at = Date.now();
  order.forEach((step, index) => {
    setNow(at + index * gap);
    if (step === "save") a.store.updateKnowledgePage({ pageId: page(a).id, sections: sections(s, "Routes live in two files.") });
    else a.store.requestKnowledgePageUpdate({ projectRoot: a.root, slug: SLUG });
  });
  const source = see(a);
  const versions = a.store.countKnowledgePageVersions?.(page(a).id);
  const bundle = a.export();
  const first = importInto(b, bundle, path);
  const taken = see(b);
  const again = importInto(b, bundle, path);
  return { source, taken, first, again, versions, copied: b.store.countKnowledgePageVersions?.(page(b).id), late: see(b) };
}
const changed = ({ result }) => [result.additions.knowledge_pages ?? 0, result.updates?.knowledge_pages ?? 0, result.conflicts];
for (const path of PATHS) {
  const tie = run(path, 0);
  symptom(`${path}: a request made after the save in one millisecond arrives with the first import`, tie.taken, tie.source);
  accept(1, `${path}: every version arrives`, tie.copied, tie.versions);
  accept(2, `${path}: the second import of the file writes nothing`, changed(tie.again), [0, 0, 0]);
  accept(2, `${path}: the preview says what the import does`, [tie.first.preview.updates?.knowledge_pages, tie.first.preview.conflicts], [tie.first.result.updates?.knowledge_pages, 0]);
  const later = run(path, 1);
  accept(3, `${path}: a request 1 ms later stays`, later.taken, later.source);
  const answered = run(path, 1, ["request", "save"]);
  accept(3, `${path}: a request a later save answered stays answered`, answered.taken, { version: 2, requested: false });
}
done(609);
