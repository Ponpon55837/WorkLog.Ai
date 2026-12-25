import { World, accept, done, expectOutcome, symptom, tick } from "./lib.mjs";

/** One old page with a request, then `newer` finished pages in the same or in another project. */
function run(newer, sameProject, requested = 1) {
  const a = new World("orchard");
  const b = sameProject ? a : new World("harbor", a.store);
  const source = b.session("s");
  const wanted = [];
  for (let index = 0; index < requested; index += 1) {
    tick();
    a.store.requestKnowledgePageUpdate({ projectRoot: a.root, slug: `old-${index}`, title: "Old", question: "What?" });
    wanted.push(a.store.listKnowledgePages({ projectRoot: a.root }).items.find((page) => page.slug === `old-${index}`).id);
  }
  for (let index = 0; index < newer; index += 1) {
    const slug = `page-${index}`;
    tick();
    b.store.requestKnowledgePageUpdate({ projectRoot: b.root, slug, title: slug, question: "What?" });
    const { reviewToken } = b.store.getKnowledgePageContext({ projectRoot: b.root, slug });
    expectOutcome(
      b.store.saveKnowledgePage({
        projectRoot: b.root,
        slug,
        idempotencyKey: slug,
        sections: [{ heading: "One", content: "Settled.", sourceSessionIds: [source] }],
        reviewToken,
      }),
      "knowledge_page_saved",
    );
  }
  const query = { kind: "knowledge_page", pageSize: 50, ...(sameProject ? { projectId: a.project.id } : {}) };
  const seen = new Set();
  for (let page = 1; ; page += 1) {
    const answer = a.store.getAttention({ ...query, page });
    for (const item of answer.items) seen.add(item.sourceId);
    if (!answer.pageInfo.hasNext) return { shown: wanted.filter((id) => seen.has(id)).length, a, id: wanted[0] };
  }
}
for (const same of [false, true]) {
  const where = same ? "one project" : "two projects";
  accept(1, `${where}, 200 pages in all: the request is listed`, run(199, same).shown, 1);
  symptom(`${where}, 201 pages in all: the request is still listed`, run(200, same).shown, 1);
}
accept(2, "205 requests: each can be reached by paging", run(0, false, 205).shown, 205);
done(654);
