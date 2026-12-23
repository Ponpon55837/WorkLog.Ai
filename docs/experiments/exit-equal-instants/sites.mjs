// Each comparison of the product that starts from a record, as `answer`: what it must list for a world, over any "after"
// predicate, and `product`: what the built product lists. Both are lists of ids. `either`: ids the contract leaves open.
// `order` picks the start itself where a world has several candidates; a mutant changes only `later`.
import { ProductWorld, expect } from "./product.mjs";
import { ORDERS, after } from "./truth.mjs";

const FILE = "src/fictional.ts";
const LATER = 60;
const start = (entries) => entries.find((entry) => entry.mark);
const ids = (entries) => entries.map((entry) => entry.id);
/** Named by id in the call: on a tie the id order says nothing about the work, so accepting it is allowed too. */
const ties = (entries, a) => ids(entries.filter((s) => s.at === a.at && s.id !== a.id));

function finalizeAll(world, entries, inputOf = () => ({})) {
  world.setClock(LATER);
  return new Map(entries.map((entry) => [entry.id, world.finalize(entry, inputOf(entry))]));
}
const listed = (made, answers) => {
  const byId = new Map([...made].map(([id, result]) => [result.session.id, id]));
  return answers.filter((id) => byId.has(id)).map((id) => byId.get(id));
};

/** Marked Sessions apply the rule, all others change its file. */
function withRule(entries) {
  const world = new ProductWorld();
  const rule = world.knowledge([FILE]);
  const made = finalizeAll(world, entries, (entry) => ({
    changedFiles: [FILE],
    ...(entry.mark ? { appliedKnowledgeIds: [rule] } : {}),
  }));
  return { world, rule, made };
}

/** Marked source, everyone else an actor that names the source's item. */
function withItem(entries) {
  const world = new ProductWorld();
  const source = start(entries);
  const made = finalizeAll(world, entries, (entry) => ({
    nextSteps: entry === source ? ["Fictional next step."] : ["Fictional replacement."],
  }));
  const sourceId = made.get(source.id).session.id;
  const items = expect(world.store.listOutstandingItems({ projectId: world.projectId }), "outstanding_items").items;
  return { world, made, source, item: items.find((item) => item.sourceSessionId === sourceId).id };
}

const resolving = (field, applied) => (entries) => {
  // An item leaves `pending` once, so each actor asks in a world of its own.
  const others = entries.filter((entry) => entry !== start(entries));
  return others.flatMap((actor) => {
    const { world, made, item } = withItem([start(entries), actor]);
    const result = world.store.resolveOutstandingItems({
      sessionId: made.get(actor.id).session.id,
      [field]: [item],
    });
    return expect(result, "outstanding_items_resolved")[applied].includes(item) ? [actor.id] : [];
  });
};
const afterStart = (entries, later) => ids(entries.filter((entry) => later(entry, start(entries))));
const tiedWithStart = (entries) => ties(entries, start(entries));

export const SITES = {
  "attention fingerprint (attention-service.ts:296)": {
    // Its start is the page's stored position, which is (completed_at, id).
    orders: { id: ORDERS.id },
    lost: "a hidden page item stays hidden when a Session it counts is rewritten",
    answer: afterStart,
    either: tiedWithStart,
    product(entries) {
      const world = new ProductWorld();
      const { store } = world;
      const project = { projectRoot: world.root, slug: "architecture" };
      const seed = world.finalize({ at: -90, id: 90 });
      expect(store.requestKnowledgePageUpdate(project), "knowledge_page_update_requested");
      world.setClock(-59);
      const { reviewToken } = expect(store.getKnowledgePageContext(project), "knowledge_page_context");
      const sections = [{ heading: "Fictional", content: "Fictional text.", sourceSessionIds: [seed.session.id] }];
      const save = { ...project, idempotencyKey: world.key(), sections, reviewToken };
      expect(store.saveKnowledgePage(save), "knowledge_page_saved");
      const made = finalizeAll(world, entries);
      // Three later Sessions keep the page on the list whatever the start is.
      for (const id of [91, 92, 93]) world.finalize({ at: 30, id });
      const throughSessionId = made.get(start(entries).id).session.id;
      const shown = expect(store.getKnowledgePageContext(project), "knowledge_page_context");
      const mark = { ...project, throughSessionId, reviewToken: shown.reviewToken };
      expect(store.markKnowledgePageChecked(mark), "knowledge_page_checked");

      const query = { projectId: world.projectId, kind: "knowledge_page" };
      const item = (view) => expect(store.getAttention({ ...query, ...(view ? { view } : {}) }), "attention").items[0];
      return entries.flatMap((entry, index) => {
        const shown = item() ?? item("suppressed");
        const change = { projectId: world.projectId, kind: "knowledge_page", sourceId: shown.sourceId };
        const { sourceRevision, preference } = shown;
        store.updateAttentionPreference({
          ...change,
          sourceRevision,
          expectedRevision: preference.revision,
          action: "hide",
        });
        if (item()) throw new Error("The item was not hidden.");
        world.setClock(LATER + 1 + index);
        const sessionId = made.get(entry.id).session.id;
        store.updateSessionSummary({ sessionId, idempotencyKey: world.key(), summary: `Rewritten ${index}.` });
        return item() ? [entry.id] : [];
      });
    },
  },

  "staleness (later-change-index.ts:196, knowledge-service.ts:832 and 1228)": {
    lost: "a rule is not marked possibly stale although later work changed its file",
    // As the product states it: how many, and when the first of them was finished.
    answer(entries, later, order) {
      const confirmed = entries.filter((entry) => entry.mark).reduce((a, b) => (order(b, a) ? b : a));
      const instants = entries.filter((entry) => later(entry, confirmed)).map((entry) => entry.at);
      return instants.length === 0 ? [] : [`${instants.length} from ${Math.min(...instants)}`];
    },
    product(entries) {
      const { world, rule } = withRule(entries);
      const { items } = world.store.searchKnowledge({ projectId: world.projectId });
      const found = items.find((item) => item.id === rule).possiblyStale;
      return found ? [`${found.sessionCount} from ${world.minutes(found.completedAt)}`] : [];
    },
  },

  "review hint on save (knowledge-review-hint.ts:85, 153, 176, 214)": {
    lost: "the save that first puts a rule in doubt does not say so",
    // The rule is newly in doubt at a save after its last confirmation, when no Session already stored was.
    answer(entries, later, order) {
      let confirmed = { at: -Infinity, id: -1 };
      const stored = [];
      const hinted = [];
      for (const entry of entries) {
        if (entry.mark) confirmed = order(entry, confirmed) ? entry : confirmed;
        else if (later(entry, confirmed) && !stored.some((other) => later(other, confirmed))) hinted.push(entry.id);
        stored.push(entry);
      }
      return hinted;
    },
    product(entries) {
      const { made } = withRule(entries);
      return [...made].filter(([, result]) => result.knowledgeToReview?.length > 0).map(([id]) => id);
    },
  },

  "contradiction (knowledge-service.ts:832-837)": {
    lost: "a contradiction reported at the instant of a confirmation does not mark the rule for review",
    // Marked Sessions confirm, all others contradict: the last report stands.
    answer(entries, later) {
      const end = entries.reduce((a, b) => (later(b, a) ? b : a));
      return end.mark ? [] : ["review"];
    },
    // Letting a contradiction win every tie loses nothing either.
    either(entries) {
      const latest = Math.max(...entries.map((entry) => entry.at));
      return entries.some((entry) => entry.at === latest && !entry.mark) ? ["review"] : [];
    },
    product(entries) {
      const world = new ProductWorld();
      const rule = world.knowledge();
      finalizeAll(world, entries, (entry) => ({
        [entry.mark ? "appliedKnowledgeIds" : "contradictedKnowledgeIds"]: [rule],
      }));
      const { items } = world.store.searchKnowledge({ projectId: world.projectId });
      return items.find((item) => item.id === rule).review ? ["review"] : [];
    },
  },

  "closing an item (outstanding-item-service.ts:1167)": {
    lost: "the item the Agent reports as done stays pending, with the warning not_earlier",
    answer: afterStart,
    either: tiedWithStart,
    product: resolving("resolvedOutstandingItemIds", "resolvedOutstandingItemIds"),
  },

  "replacing an item (outstanding-item-service.ts:1168)": {
    lost: "the item the Agent replaced stays pending beside its replacement, with the warning not_earlier",
    answer: afterStart,
    either: tiedWithStart,
    product: resolving("supersededOutstandingItemIds", "supersededOutstandingItemIds"),
  },

  "cleanup evidence (outstanding-cleanup-service.ts:349)": {
    lost: "evidence is refused as not_later_than_source, and the whole submission with it",
    answer: afterStart,
    either: tiedWithStart,
    product(entries) {
      const { world, made, item, source } = withItem(entries);
      const { store, projectId } = world;
      const { request } = store.createOutstandingCleanupRequest({ projectId, idempotencyKey: world.key() });
      const others = entries.filter((entry) => entry !== source);
      if (others.length === 0) return [];
      const evidenceSessionIds = others.map((entry) => made.get(entry.id).session.id);
      const result = store.submitOutstandingCleanupProposals({
        requestId: request.id,
        idempotencyKey: world.key(),
        examinedItemIds: [item],
        proposals: [{ itemId: item, status: "completed", reason: "Fictional reason.", evidenceSessionIds }],
      });
      if (result.outcome === "rejected" && result.reason !== "invalid_evidence") throw new Error(result.reason);
      const refused = listed(
        made,
        (result.evidenceIssues ?? []).map((issue) => issue.sessionId),
      );
      return ids(others).filter((id) => !refused.includes(id));
    },
  },

  "cleanup reading list (outstanding-cleanup-service.ts:565-575)": {
    lost: "a Session that can prove the item is done is on neither list the Agent reads",
    answer: afterStart,
    either: tiedWithStart,
    product(entries) {
      // Only the source has an item, so it is the earliest of the snapshot.
      const world = new ProductWorld();
      const made = finalizeAll(world, entries, (entry) =>
        entry === start(entries) ? { nextSteps: ["Fictional next step."] } : {},
      );
      const { store, projectId } = world;
      const { request } = store.createOutstandingCleanupRequest({ projectId, idempotencyKey: world.key() });
      const context = store.getOutstandingCleanupContext({ requestId: request.id });
      const { sessions } = expect(context, "outstanding_cleanup_context");
      return listed(
        made,
        sessions.map((session) => session.id),
      );
    },
  },
};
for (const [name, site] of Object.entries(SITES)) site.name = name;

/** What `answer` gets wrong for a world, or undefined. */
export function judge(site, entries, answer, order = after) {
  const truth = site.answer(entries, order, order);
  const open = site.either?.(entries) ?? [];
  const missing = truth.filter((id) => !answer.includes(id));
  const extra = answer.filter((id) => !truth.includes(id) && !open.includes(id));
  if (missing.length + extra.length === 0) return undefined;
  return { ...(missing.length ? { missing } : {}), ...(extra.length ? { extra } : {}) };
}
