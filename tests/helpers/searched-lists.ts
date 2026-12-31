// One store in which every place a word search reads holds its own texts, and every list that searches them (#659). The
// rule has a writing of its own here, sharing nothing with the product: fold one character at a time.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { SESSION_TEXT } from "../../packages/storage/src/projector/session-text.js";
import { closeStore, openStore, settle } from "./session-paths-world.js";

/** The title of whatever is made only to carry a text elsewhere: no text or word of a test holds it. */
const OTHER = "\u3007";
const DAY = "2030-01-10";

const foldedCharacters = (text: string): string =>
  Array.from(text, (character) => ("Σς".includes(character) ? "σ" : character.toLowerCase())).join("");

/** Whether each word stands in the text, whatever the case of either. */
export const holdsEvery = (text: string, words: readonly string[]): boolean =>
  words.every((word) => foldedCharacters(text).includes(foldedCharacters(word)));

type Places = Record<string, readonly string[]>;

/** `texts` stored in every place of a list that `lists` begins, each once, and `find`: the texts of each place a search for `q` finds, in order. */
export function searchedLists(texts: readonly string[], lists = "") {
  const opened = openStore();
  const { store, db, directory } = opened;
  const root = join(directory, "orchard");
  mkdirSync(root, { recursive: true });
  store.updateProject(store.addProject(OTHER, root).id, { status: "tracked" });
  /** The place and the text each record carries, by the id its list answers with. */
  const carried = new Map<string, { place: string; text: string }>();
  let serial = 0;

  const noted = (summary: string) => ({
    type: "note" as const,
    summary,
    occurredAt: `${DAY}T11:00:00.000Z`,
  });
  const finalize = (given: object, sections: object = {}): string => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `key-${(serial += 1)}`,
      title: OTHER,
      summary: "",
      completedAt: `${DAY}T12:00:00.000Z`,
      changedFiles: [],
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [],
        ...sections,
      },
      ...given,
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  };
  const idIn = (table: string, sessionId: string, column: string): string =>
    (db.prepare(`SELECT id FROM ${table} WHERE ${column} = ?`).get(sessionId) as { id: string }).id;
  const knowledge = (given: object): string => {
    const saved = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `key-${(serial += 1)}`,
        kind: "gotcha",
        title: OTHER,
        body: OTHER,
        ...given,
      },
      "agent",
    );
    if (saved.outcome !== "knowledge_recorded") throw new Error(saved.outcome);
    return saved.knowledge.id;
  };
  const thread = (first: object, latest: object): string => {
    const [earlier, later] = [finalize(first), finalize(latest)];
    store.linkSessions({ sessionId: later, relatedSessionId: earlier, relation: "continues", linked: true }, "agent");
    return later;
  };

  const write: Record<string, (text: string) => string> = {
    "work title": (title) => finalize({ title }),
    "work summary": (summary) => finalize({ summary }),
    "work summary line": (line) => finalize({}, { outcomes: [line] }),
    "work changed file": (file) => finalize({ changedFiles: [file] }),
    "work event": (summary) => finalize({ events: [noted(summary)] }),
    "decision text": (line) => idIn("session_decisions", finalize({}, { decisions: [line] }), "session_id"),
    "item text": (line) => idIn("outstanding_items", finalize({}, { nextSteps: [line] }), "source_session_id"),
    "item source title": (title) =>
      idIn("outstanding_items", finalize({ title }, { nextSteps: [OTHER] }), "source_session_id"),
    "knowledge title": (title) => knowledge({ title }),
    "knowledge body": (body) => knowledge({ body }),
    "knowledge tag": (tag) => knowledge({ tags: [OTHER, tag] }),
    "knowledge reference": (reference) => knowledge({ references: [reference] }),
    "knowledge appliesTo": (path) => knowledge({ appliesTo: [path] }),
    "evidence of a title": (title) => finalize({ title, events: [noted(OTHER)] }),
    "evidence of an event": (summary) => finalize({ events: [noted(summary)] }),
    "evidence of a changed file": (file) => finalize({ changedFiles: [file] }),
    "thread first title": (title) => thread({ title }, {}),
    "thread latest title": (title) => thread({}, { title }),
  };
  const places = Object.keys(write).filter((place) => place.startsWith(lists));
  for (const place of places) {
    for (const text of texts) carried.set(write[place]!(text), { place, text });
  }

  /** The texts found of the places that begin with `list`, each place under its name. */
  const placesOf = (list: string, ids: readonly string[]): Places =>
    Object.fromEntries(
      places
        .filter((place) => place.startsWith(list))
        .map((place) => [
          place,
          ids
            .map((id) => carried.get(id))
            .filter((found) => found?.place === place)
            .map((found) => found!.text)
            .sort(),
        ]),
    );
  const all = { page: 1, pageSize: 100 };
  const refused = (outcome: string): never => {
    throw new Error(outcome);
  };
  const idsOf = (items: ReadonlyArray<{ id: string }>): string[] => items.map(({ id }) => id);
  const works = (query: string): Places => {
    const found: string[] = [];
    for (let page = 1; ; page += 1) {
      const answer = store.listSessionsPage({ query, ...all, page });
      if (answer.outcome !== "sessions") return refused(answer.outcome);
      found.push(...idsOf(answer.items));
      if (found.length >= answer.pageInfo.total) return placesOf("work ", found);
    }
  };
  const decisions = (q: string): Places => {
    const answer = store.listSessionDecisions({ q, status: "all", limit: 100 });
    return answer.outcome === "session_decisions"
      ? placesOf("decision ", idsOf(answer.items))
      : refused(answer.outcome);
  };
  const items = (q: string): Places => {
    const answer = store.listOutstandingItems({ q, ...all });
    return answer.outcome === "outstanding_items" ? placesOf("item ", idsOf(answer.items)) : refused(answer.outcome);
  };
  const known = (query: string): Places => {
    const answer = store.searchKnowledge({ query, ...all });
    return answer.outcome === "knowledge" ? placesOf("knowledge ", idsOf(answer.items)) : refused(answer.outcome);
  };
  const threads = (q: string): Places => {
    const answer = store.listThreads({ q, limit: 100 });
    return answer.outcome === "threads_page"
      ? placesOf(
          "thread ",
          answer.items.map(({ latestSessionId }) => latestSessionId),
        )
      : refused(answer.outcome);
  };
  const evidence = (evidenceQuery: string): Places => {
    const answer = store.getReport({
      period: "day",
      date: DAY,
      language: "en-US",
      evidenceQuery,
    });
    return answer.outcome === "report"
      ? placesOf("evidence ", [...new Set(answer.evidence.map(({ sessionId }) => sessionId))])
      : refused(answer.outcome);
  };
  return {
    /** Every list but the works', which answer by their index once `build` has run and by reading the texts before. */
    find: (q: string): Places => ({
      ...works(q),
      ...decisions(q),
      ...items(q),
      ...known(q),
      ...threads(q),
      ...evidence(q),
    }),
    build: () => settle(db, SESSION_TEXT),
    close: () => closeStore(opened),
  };
}
