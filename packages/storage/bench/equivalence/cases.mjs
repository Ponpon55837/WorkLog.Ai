import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import {
  COMPACT_LIMIT,
  GRAPH_EDGE_KINDS,
  GRAPH_NODE_KINDS,
  TRUTH,
  confirmationIds,
  linkIds,
  numbered,
  reviewedDecisionIds,
} from "./truth.mjs";
import {
  agentConfirmedKnowledge,
  appliesToTarget,
  cheapestSessionLink,
  coldPathHotBasenameTarget,
  contextPathsTarget,
  duplicateTarget,
  fileHistoryPaths,
  firstPendingItem,
  graphProject,
  hotPathTarget,
  knowledgePageTarget,
  largestKnowledgeProject,
  largestSessionProject,
  longerQueryTarget,
  middleDirectoryTarget,
  mostAuditedKnowledge,
  mostRevisedReport,
  mostVersionedPage,
  newestPresentation,
  newestSessionRange,
  newestSessionText,
  pathAndTextTarget,
  pathSearchInput,
  projectSessionRange,
  projectToFileInput,
  projectWithMostPending,
  relatedWorkSession,
  reviewedDecisionSession,
  sessionsMatching,
  walkableSessionProject,
} from "./selectors.mjs";
import { knowledgeMarks, reminderRow } from "./waiting-truth.mjs";

/**
 * @typedef {import("./classify.mjs").Projection} Projection
 */
/**
 * What a case may read beside the store and its input: the database the harness holds, and the build it runs.
 * @typedef {object} CaseContext
 * @property {import("node:sqlite").DatabaseSync} db
 * @property {string} [buildRoot]
 * @property {boolean} [exhaustive] the endpoint mode: a walk ends when the read says nothing is left, never at a row or page cap
 */
/**
 * One thing both builds are asked, and how the two answers are compared. `base` and `branch` are called as
 * `(store, input, context)` and return a Projection (child.mjs validates it at run time); they are open `Function`s
 * because the two builds do not share a store type: only the case knows which methods of which build it calls.
 * @typedef {{ exportProjectData: (scope: object) => unknown, previewProjectDataExport?: unknown, getSessionDetailForAgent: (request: { sessionId: string }) => unknown }} PrepareStore the reads a `prepare` hook makes on either build
 * @typedef {object} EquivalenceCase
 * @property {string} name
 * @property {number} sincePhase
 * @property {"set" | "sequence"} compare
 * @property {Function} base
 * @property {Function} branch
 * @property {(db: import("node:sqlite").DatabaseSync) => unknown} select What each build is asked about: undefined when the database has nothing for the case.
 * @property {(store: PrepareStore, input: Record<string, string>, db: import("node:sqlite").DatabaseSync) => Record<string, unknown>} [prepare] What the read needs and the window must not hold (an upload the build exports first, a document marked dirty); the endpoint mode runs it in a process of its own, seals what it leaves and hands the read its product.
 * @property {boolean} [sharedPrepare] The anchor's product is read by both builds (an upload both must preview), so the read is given the same product on both sides. Otherwise each build makes its own (a revision token only it can match).
 * @property {boolean} [leavesWork] `prepare` leaves work for the read (a changed document): the projections are not caught up on its product before the read is measured.
 * @property {(db: import("node:sqlite").DatabaseSync, input: unknown, context?: CaseContext) => Projection | Promise<Projection>} [truth] The answer the database itself gives, by SQL, for the cases that have one.
 * @property {number} [daysAfterNow] The case reads this many days after the pinned now.
 * @property {boolean} [timed] false: a write case, not timed.
 */

const PAGE = 100;
const WALK_LIMIT = 2_500;
const GRAPH_PAGE_SIZE = 180;
const GRAPH_MAX_PAGES = 400;
const FILE_HISTORY_PAGES = 3;
// The longest answer recall gives (context-recall-service.ts, RECALL_MAX_LIMIT): it has no cursor.
const RECALL_LIMIT = 30;
const CONFIDENCE = { none: 0, low: 1, high: 2 };
const MATCH = { none: 0, relaxed: 1, strict: 2 };

/**
 * An export of one project, asked for as the build reads it. A 1.7 build writes the scope it is given into the file and
 * refuses a file whose scope has a field it does not know, so neither build is given the other's form.
 */
function exportOfProject(store, projectId) {
  const listsProjects = typeof store.previewProjectDataExport === "function";
  return store.exportProjectData(listsProjects ? { projectIds: [projectId] } : { type: "project", projectId });
}

function rows(result) {
  if (result === undefined || ["skipped", "not_found", "rejected"].includes(result.outcome))
    throw new Error(`A read did not return data (${String(result?.outcome)}).`);
  return result;
}

/** The most rows or pages a walk reads: capped for the comparison, unbounded where the cost of reading everything is the measure. */
function capOf(context, cap) {
  return context?.exhaustive ? Number.POSITIVE_INFINITY : cap;
}

/** A page that returns nothing while it says more follows would repeat forever: that is an error, not a long walk. */
function assertProgress(count) {
  if (count === 0) throw new Error("A page returned no rows and still said that more follow.");
}

/** Walks a page-number list the way the Web does, up to `cap` rows. */
function walkPages(read, idOf, cap = WALK_LIMIT) {
  const ids = [];
  let total = 0;
  for (let page = 1; ids.length < cap; page += 1) {
    const result = rows(read(page));
    total = result.pageInfo.total;
    for (const item of result.items) ids.push(idOf(item));
    if (!result.pageInfo.hasNext) break;
    assertProgress(result.items.length);
  }
  return { ids: ids.slice(0, cap), facts: { total } };
}

/** 1 when a result says it did not read everything: the shipped legacy flags, or `completeness.state` of the contract. */
function partialOf(result) {
  return result?.completeness?.state === "partial" || result?.appliesToScanTruncated || result?.existingKnowledgeOmitted
    ? 1
    : 0;
}

/** Every candidate of tracked projects in one status: the base answers once (at most 200), the branch walks its cursor. */
/**
 * Every Session, Knowledge event and link of the range. The base answers once (at most 2,000 Sessions and 2,000
 * events; a link with one end on its page); the branch walks one stream by cursor, where each link is one row under its
 * older end. The set keeps the two comparable.
 */
function timelineProjection(store, input) {
  const first = rows(store.getTimeline({ from: input.from, to: input.to, limit: 2_000 }));
  const pages = [first];
  for (let state = first.completeness; state?.state === "partial";) {
    const next = rows(store.getTimeline({ from: input.from, to: input.to, limit: 2_000, cursor: state.nextCursor }));
    pages.push(next);
    state = next.completeness;
  }
  const links = new Set(
    pages.flatMap((page) => page.links.map((link) => `l:${link.sessionId}|${link.relatedSessionId}`)),
  );
  return {
    ids: numbered([
      ...pages.flatMap((page) => page.sessions.map((session) => `s:${session.id}`)),
      ...pages.flatMap((page) =>
        page.knowledgeEvents.map(
          (event) => `k:${event.knowledgeId}|${event.kind}|${event.at}|${event.sessionId ?? ""}`,
        ),
      ),
      ...links,
    ]),
  };
}

function walkCandidates(store, filter, groupOf) {
  const first = rows(store.listKnowledgeCandidates({ ...filter, limit: 200 }));
  const items = [...first.items];
  for (let state = first.completeness; state?.state === "partial";) {
    const next = rows(store.listKnowledgeCandidates({ ...filter, limit: 200, cursor: state.nextCursor }));
    items.push(...next.items);
    state = next.completeness;
  }
  return {
    ids: items.map((item) => item.id),
    groups: items.map(groupOf),
    ...(first.total === undefined ? {} : { facts: { total: first.total } }),
  };
}

/** What an answer says stands for and against one Knowledge, as the truth names it (waiting-truth.mjs). */
function marksOf({ id, lastConfirmedAt, lastConfirmedSessionId, review, possiblyStale }) {
  return knowledgeMarks({
    id,
    last: lastConfirmedAt && { session_id: lastConfirmedSessionId, at: lastConfirmedAt },
    doubt: review && {
      session_id: review.sessionId,
      at: review.at,
      source: review.reason === "source_voided",
    },
    change: possiblyStale && { id: possiblyStale.sessionId, at: possiblyStale.completedAt },
  });
}

/**
 * The lists a context cuts to its byte budget beside the ranked ones, each a section of its own that carries what the
 * answer says the budget popped: the omission's count less the records another list already shows. A page's omission
 * counts paragraphs, so it proves a pop only by the page's name; the pending page's count also holds the items never
 * read, so its pops are the ids it lists or counts. The written pages' omission, in this build, also holds the ones there
 * was no room to read, so it only bounds the pops: each page must be named or counted. Every total is what is shown plus what is said to be left out.
 */
function budgetedLists(result) {
  const omissionOf = (section) => (result.omitted ?? []).find((omission) => omission.section === section) ?? {};
  const outstanding = result.relevant?.outstandingItems ?? { items: [], omitted: 0 };
  const lists = {
    "relevant.decisions": (result.relevant?.decisions ?? []).map((item) => `${item.sessionId}|${item.text}`),
    "relevant.outstandingItems": outstanding.items.map((item) => item.id),
    "relevant.knowledgePages": (result.relevant?.knowledgePages ?? []).map((page) => page.slug),
    recentDecisions: result.recentDecisions.map((item) => `${item.sessionId}|${item.text}`),
    recentKnowledge: result.recentKnowledge.map((item) => item.id),
    recentSessions: result.recentSessions.map((item) => item.id),
    pendingOutstandingItems: result.pendingOutstandingItems.map((item) => item.id),
    knowledgePages: (result.knowledgePages ?? []).map((page) => page.slug),
  };
  const listed = Object.entries(lists).flatMap(([section, ids]) =>
    numbered(ids.map((id) => `${section}:${id}`)).map((id) => [section, id]),
  );
  const popped = Object.fromEntries(
    Object.keys(lists)
      .filter((section) => section !== "relevant.knowledgePages" && section !== "knowledgePages")
      .map((section) => {
        const { count = 0, duplicates = 0, ids = [], moreIds = 0 } = omissionOf(section);
        return [section, section === "pendingOutstandingItems" ? ids.length + moreIds : count - duplicates];
      }),
  );
  const pages = (omissionOf("relevant.knowledgePages").ids ?? []).map((slug) => `relevant.knowledgePages:${slug}`);
  const written = omissionOf("knowledgePages");
  return {
    ids: listed.map(([, id]) => id),
    sections: listed.map(([section]) => section),
    popped,
    omitted: {
      "relevant.knowledgePages": { named: pages, more: 0 },
      knowledgePages: {
        named: (written.ids ?? []).map((slug) => `knowledgePages:${slug}`),
        more: written.moreIds ?? 0,
      },
    },
    facts: {
      pendingItemsAccounted: lists.pendingOutstandingItems.length + result.pendingOutstandingItemsOmitted,
      relevantItemsAccounted: outstanding.items.length + outstanding.omitted,
    },
  };
}

/** A context projection with the lists of `budgetedLists` it does not hold already. */
function withBudgetedLists(projection, result, held = []) {
  const lists = budgetedLists(result);
  const kept = lists.sections.map((section) => !held.includes(section));
  return {
    ...projection,
    ids: [...projection.ids, ...lists.ids.filter((_, index) => kept[index])],
    sections: [...projection.sections, ...lists.sections.filter((_, index) => kept[index])],
    popped: { ...lists.popped, ...projection.popped },
    omitted: { ...lists.omitted, ...projection.omitted },
    facts: { ...lists.facts, ...projection.facts },
  };
}

/** The sections the projection lists, each with the prefix its IDs carry. */
const CONTEXT_SECTION_PREFIXES = {
  "relevant.knowledge": "k",
  "relevant.sessions": "s",
  recentSessions: "r",
  pendingOutstandingItems: "o",
};

/** Sections whose omission gets ids and moreIds from budget pops only (duplicates and page limits are counted apart). */
const POPPED_ONLY_SECTIONS = new Set(["s", "r", "o"]);

/**
 * getContext fits its response to a byte budget, so a field one build adds can push the last record of a section out.
 * The projection tags each ID with its section and carries what the response says the budget popped: for `s`, `r` and
 * `o` the exact number (named ids + moreIds), for `k` the named ids and moreIds, which also hold pointers and recent
 * Knowledge filed there, plus the ids the response lists in its conventions block. Shown + popped is, per section,
 * what the section held before any budget trim, so a fact compares it: the pending page the read listed, the recent
 * Sessions left after the ones relevant.sessions already lists were taken out (counted in `duplicates`), and the
 * relevant Sessions. A section that lists one record fewer then fails even when the budget already trims below it (the
 * records shown are the same, only the pops differ).
 */
function taskContextProjection(store, input) {
  const result = rows(store.getContext(input.root, { task: input.task }));
  const popped = { s: 0, r: 0, o: 0 };
  /** @type {Record<string, { named: string[], more: number }>} */
  const omitted = { k: { named: [], more: 0 } };
  for (const omission of result.omitted ?? []) {
    const prefix = CONTEXT_SECTION_PREFIXES[omission.section];
    if (!prefix) continue;
    const named = [...(omission.ids ?? []), ...(omission.entries ?? []).map((entry) => entry.id)];
    if (POPPED_ONLY_SECTIONS.has(prefix)) popped[prefix] = named.length + (omission.moreIds ?? 0);
    else omitted[prefix] = { named: named.map((id) => `${prefix}:${id}`), more: omission.moreIds ?? 0 };
  }
  // attachConventions takes each id of conventions.items out of the Knowledge omission, which still lists the record.
  omitted.k.named.push(...(result.conventions?.items ?? []).map((item) => `k:${item.id}`));
  const listed = [
    ["k", result.relevant?.knowledge ?? []],
    ["s", result.relevant?.sessions ?? []],
    ["r", result.recentSessions],
    ["o", result.pendingOutstandingItems],
  ].flatMap(([prefix, entries]) => entries.map((entry) => [prefix, `${prefix}:${(entry.item ?? entry).id}`]));
  // Every record of a type the answer shows, in whichever list, and how many matches it says it left out.
  const supplements = result.relevant?.supplements ?? [];
  const shownOf = (type, prefix, lists) =>
    [...lists, supplements.filter((item) => item.type === type)].flatMap((list) =>
      list.map((entry) => `${prefix}:${(entry.item ?? entry).id}`),
    );
  const leftOut = (section) => (result.omitted ?? []).find((omission) => omission.section === section)?.count ?? 0;
  const shownOrPopped = (section) => listed.filter(([prefix]) => prefix === section).length + popped[section];
  const projection = {
    ids: listed.map(([, id]) => id),
    sections: listed.map(([prefix]) => prefix),
    popped,
    omitted,
    shown: {
      s: shownOf("session", "s", [result.relevant?.sessions ?? [], result.recentSessions]),
      k: shownOf("knowledge", "k", [
        result.relevant?.knowledge ?? [],
        result.recentKnowledge,
        result.conventions?.items ?? [],
      ]),
    },
    leftOut: { s: leftOut("relevant.sessions"), k: leftOut("relevant.knowledge") },
    facts: {
      pendingTotal: result.pendingOutstandingItemsTotal,
      pendingShownOrPopped: shownOrPopped("o"),
      recentShownOrPopped: shownOrPopped("r"),
      relevantSessionsShownOrPopped: shownOrPopped("s"),
      knowledgeConfidence: CONFIDENCE[result.relevant?.knowledgeConfidence] ?? -1,
    },
  };
  return withBudgetedLists(projection, result, ["recentSessions", "pendingOutstandingItems"]);
}

function standingVerdictCount(db) {
  return db
    .prepare(
      `SELECT COUNT(*) AS n FROM agent_review_request_items i JOIN projects p ON p.id = i.project_id
       WHERE p.status = 'tracked' AND i.item_kind = 'knowledge' AND i.outcome = 'applied' AND i.overturned_at IS NULL`,
    )
    .get().n;
}

function candidateCount(db, status) {
  return db
    .prepare(
      `SELECT COUNT(*) AS n FROM knowledge_candidates c JOIN projects p ON p.id = c.project_id
       WHERE p.status = 'tracked' AND c.status = ?`,
    )
    .get(status).n;
}

/**
 * Runs `run` with a monotonic clock that a read of it moves by one microsecond, and nothing else does. A read catches a
 * projection up for a bounded time, so on a busy machine how much it applied, and with it the answer and the work, would
 * be the machine's; a loop that never ends still meets its bound.
 * @template T
 * @param {() => T} run
 * @returns {T}
 */
function offWallClock(run) {
  const own = Object.getOwnPropertyDescriptor(performance, "now");
  let at = performance.now();
  Object.defineProperty(performance, "now", { configurable: true, value: () => (at += 0.001) });
  try {
    return run();
  } finally {
    if (own) Object.defineProperty(performance, "now", own);
    else Reflect.deleteProperty(performance, "now");
  }
}

/**
 * One case both builds answer through the same code. `select` and `run` are untyped on purpose: each case reads a
 * different store method set, which the harness's `unknown` store cannot name.
 * @param {string} name
 * @param {number} sincePhase
 * @param {"set" | "sequence"} compare
 * @returns {EquivalenceCase}
 */
function both(name, sincePhase, compare, select, run) {
  return { name, sincePhase, compare, select, base: run, branch: run };
}

/**
 * The same Sessions in the same order, read by page number (the Web) and by cursor (Agents and REST).
 * @param {string} name
 * @returns {EquivalenceCase}
 */
function sessionCursorCase(name, select, scope) {
  return {
    name,
    sincePhase: 1,
    compare: "sequence",
    select,
    base: (store, input, context) => ({
      ids: walkPages(
        (page) => store.listSessionsPage({ ...scope(input), trackedOnly: true, page, pageSize: PAGE }),
        (item) => item.id,
        capOf(context, WALK_LIMIT),
      ).ids,
    }),
    branch: (store, input, context) => {
      const cap = capOf(context, WALK_LIMIT);
      const ids = [];
      let cursor;
      while (ids.length < cap) {
        const result = rows(
          store.listSessionsByCursor({ ...scope(input), trackedOnly: true }, { cursor, limit: PAGE }),
        );
        for (const item of result.items) ids.push(item.id);
        if (result.completeness.state === "complete") break;
        assertProgress(result.items.length);
        cursor = result.completeness.nextCursor;
      }
      return { ids: ids.slice(0, cap) };
    },
  };
}

const sessionListCases = [
  sessionCursorCase(
    "sessions.list (cursor)",
    (db) => {
      const project = largestSessionProject(db);
      return project ? { projectId: project.id } : undefined;
    },
    (input) => ({ projectId: input.projectId }),
  ),
  sessionCursorCase(
    "sessions.list (cursor, all projects)",
    () => ({}),
    () => ({}),
  ),
  both(
    "sessions.list",
    1,
    "sequence",
    (db) => {
      const project = largestSessionProject(db);
      return project ? { projectId: project.id } : undefined;
    },
    (store, input, context) =>
      walkPages(
        (page) => store.listSessionsPage({ projectId: input.projectId, trackedOnly: true, page, pageSize: PAGE }),
        (item) => item.id,
        capOf(context, WALK_LIMIT),
      ),
  ),
  both(
    "sessions.list (all projects)",
    1,
    "sequence",
    () => ({}),
    (store, _input, context) =>
      walkPages(
        (page) => store.listSessionsPage({ trackedOnly: true, page, pageSize: PAGE }),
        (item) => item.id,
        capOf(context, WALK_LIMIT),
      ),
  ),
  both(
    "sessions.list (filter)",
    1,
    "sequence",
    (db) => {
      const project = largestSessionProject(db);
      const range = project ? projectSessionRange(db, project.id) : undefined;
      return project && range ? { projectId: project.id, from: range.from, to: range.to } : undefined;
    },
    (store, input, context) =>
      walkPages(
        (page) =>
          store.listSessionsPage({
            projectId: input.projectId,
            trackedOnly: true,
            from: input.from,
            to: input.to,
            page,
            pageSize: PAGE,
          }),
        (item) => item.id,
        capOf(context, WALK_LIMIT),
      ),
  ),
  both(
    "sessions.list (query)",
    2,
    "sequence",
    (db) => {
      const text = newestSessionText(db);
      return text ? { query: text.word } : undefined;
    },
    (store, input, context) =>
      walkPages(
        (page) => store.listSessionsPage({ query: input.query, page, pageSize: PAGE }),
        (item) => item.id,
        capOf(context, WALK_LIMIT),
      ),
  ),
];

const outstandingCases = [
  both(
    "outstanding.list",
    1,
    "sequence",
    (db) => {
      const project = projectWithMostPending(db);
      return project ? { projectId: project.id } : undefined;
    },
    (store, input, context) =>
      walkPages(
        (page) => store.listOutstandingItems({ projectId: input.projectId, status: "pending", page, pageSize: PAGE }),
        (item) => item.id,
        capOf(context, WALK_LIMIT),
      ),
  ),
];

const knowledgeCases = [
  both(
    "knowledge.list",
    1,
    "sequence",
    (db) => {
      const project = largestKnowledgeProject(db);
      return project ? { projectId: project.id } : undefined;
    },
    (store, input, context) => {
      const marks = [];
      const list = walkPages(
        (page) => {
          const result = rows(store.searchKnowledge({ projectId: input.projectId, page, pageSize: PAGE }));
          marks.push(...result.items.flatMap(marksOf));
          return result;
        },
        (item) => item.id,
        capOf(context, WALK_LIMIT),
      );
      return { ...list, ids: [...list.ids, ...marks] };
    },
  ),
  both(
    "knowledgePage.versions",
    1,
    "sequence",
    (db) => {
      const page = mostVersionedPage(db);
      return page ? { pageId: page.id } : undefined;
    },
    (store, input) => {
      const first = rows(store.listKnowledgePageVersions(input.pageId));
      // The base answers with an array of full versions and no cursor, so it stops after the newest 50. The branch
      // answers with summaries and reads on by cursor while the list says it is partial.
      const ids = first.versions.map((version) => version.id);
      let state = first.completeness;
      while (state?.state === "partial") {
        const next = rows(store.listKnowledgePageVersions(input.pageId, { cursor: state.nextCursor }));
        ids.push(...next.versions.map((version) => version.id));
        state = next.completeness;
      }
      // What only a second read can tell is read after the window (`later`): the text of the newest 50, from the base's
      // list and from the branch's read of each version by ID, and the count, which the base has on the list's first
      // page and the branch on the delete confirmation's own read.
      return {
        ids,
        later: (reader) => {
          const newest = first.versions
            .slice(0, 50)
            .map((version) =>
              version.sections !== undefined
                ? version.sections
                : rows(reader.getKnowledgePageVersion({ pageId: input.pageId, versionId: version.id })).version
                    .sections,
            );
          const digest = createHash("sha256").update(JSON.stringify(newest)).digest("hex");
          const versionCount =
            typeof reader.countKnowledgePageVersions === "function"
              ? rows(reader.countKnowledgePageVersions(input.pageId)).versionCount
              : first.versionCount;
          return { versionCount, newestSections: Number.parseInt(digest.slice(0, 12), 16) };
        },
      };
    },
  ),
  both(
    "report.presentationHistory",
    1,
    "sequence",
    (db) => {
      const report = mostRevisedReport(db);
      return report ? { summaryId: report.id } : undefined;
    },
    (store, input) => {
      const first = store.getReportPresentation(input.summaryId);
      // The base returns an array; the branch a page object.
      const ids = (first.history.items ?? first.history).map((item) => String(item.revision));
      // The base has no history cursor, so it stops after the newest 20 revisions.
      let state = first.history.completeness;
      while (state?.state === "partial" && typeof store.listReportPresentationHistory === "function") {
        const next = rows(
          store.listReportPresentationHistory({ summaryId: input.summaryId, cursor: state.nextCursor }),
        );
        ids.push(...next.items.map((item) => String(item.revision)));
        state = next.completeness;
      }
      return { ids, facts: { revision: first.revision } };
    },
  ),
  both(
    "knowledge.history",
    1,
    "sequence",
    (db) => {
      const record = mostAuditedKnowledge(db);
      return record ? { root: record.root, knowledgeId: record.id } : undefined;
    },
    (store, input) => {
      const base = { projectRoot: input.root, knowledgeId: input.knowledgeId };
      const first = rows(store.getKnowledgeHistory(base));
      // The base returns two arrays; the branch returns two pages, each read on with its own cursor while it says partial.
      const audit = [...(first.history.items ?? first.history)];
      const feedback = [...(first.feedback.items ?? first.feedback)];
      /** @type {Array<["history" | "feedback", Array<{ id: string, occurredAt: string }>]>} */
      const pages = [
        ["history", audit],
        ["feedback", feedback],
      ];
      for (const [list, into] of pages) {
        for (let state = first[list].completeness; state?.state === "partial";) {
          const next = rows(store.getKnowledgeHistory({ ...base, cursor: state.nextCursor }));
          into.push(...next.items);
          state = next.completeness;
        }
      }
      const marks = marksOf(first.knowledge);
      // Rows that share a timestamp form one group: audit rows keep their write order (the sequence), feedback rows the ID.
      return {
        ids: [...audit.map((row) => `a:${row.id}`), ...feedback.map((row) => `f:${row.id}`), ...marks],
        groups: [
          ...audit.map((row) => `a:${row.occurredAt}`),
          ...feedback.map((row) => `f:${row.occurredAt}`),
          ...marks,
        ],
      };
    },
  ),
  both(
    "candidates.pending",
    1,
    "sequence",
    (db) => (candidateCount(db, "proposed") > 0 ? {} : undefined),
    (store) => walkCandidates(store, {}, (item) => item.createdAt),
  ),
  // The W fixture's window rules and history confirmations: more Knowledge events in one month than the old window.
  both(
    "timeline (window)",
    1,
    "set",
    (db) => {
      const row = db.prepare("SELECT MIN(created_at) AS at FROM knowledge WHERE idempotency_key = 'wk-1'").get();
      return row?.at ? { from: row.at.slice(0, 8) + "01", to: row.at.slice(0, 8) + "28" } : undefined;
    },
    timelineProjection,
  ),
  both(
    "agentReview.reviewedKnowledge",
    1,
    "sequence",
    (db) => (standingVerdictCount(db) > 0 ? {} : undefined),
    (store) => {
      const first = rows(store.listAgentReviewedKnowledge({ limit: 200 }));
      const items = [...first.items];
      for (let state = first.completeness; state?.state === "partial";) {
        const next = rows(store.listAgentReviewedKnowledge({ limit: 200, cursor: state.nextCursor }));
        items.push(...next.items);
        state = next.completeness;
      }
      return {
        ids: items.map((item) => item.knowledge.id),
        groups: items.map((item) => item.reviewedAt),
        ...(first.total === undefined ? {} : { facts: { total: first.total } }),
      };
    },
  ),
  // The old list ordered decided candidates by creation time and the new one by decision time, so only the set compares.
  both(
    "candidates.rejected",
    1,
    "set",
    (db) => (candidateCount(db, "rejected") > 0 ? {} : undefined),
    (store) => walkCandidates(store, { status: "rejected" }, (item) => item.decidedAt),
  ),
];

function graphProjection(store, input, context) {
  const nodes = new Set();
  const edges = new Set();
  let cursor;
  for (let pages = 0; pages < capOf(context, GRAPH_MAX_PAGES); pages += 1) {
    const result = rows(store.getGraph({ projectId: input.projectId, pageSize: GRAPH_PAGE_SIZE, cursor }));
    for (const node of result.nodes) if (GRAPH_NODE_KINDS.includes(node.kind)) nodes.add(`n:${node.id}`);
    for (const edge of result.edges)
      if (GRAPH_EDGE_KINDS.includes(edge.kind)) edges.add(`e:${edge.kind}|${edge.from}|${edge.to}`);
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
  }
  return { ids: [...nodes, ...edges] };
}

const graphCases = [
  both(
    "graph (first page to last page)",
    1,
    "set",
    (db) => {
      const project = graphProject(db);
      return project ? { projectId: project.id } : undefined;
    },
    graphProjection,
  ),
  both(
    "graph (path search)",
    1,
    "set",
    (db) => pathSearchInput(db),
    (store, input) => {
      const result = rows(store.getGraphPath({ projectId: input.projectId, from: input.from, to: input.to }));
      return { ids: result.found ? [`path:${input.from}|${input.to}`] : [] };
    },
  ),
  both(
    "graph (path search, project to file)",
    1,
    "set",
    (db) => projectToFileInput(db),
    (store, input) => {
      const result = rows(store.getGraphPath({ projectId: input.projectId, from: input.from, to: input.to }));
      return { ids: result.found ? [`path:${input.from}|${input.to}`] : [], facts: { steps: result.steps.length } };
    },
  ),
];

function hotspotProjection(store, query) {
  const result = rows(store.getHotspots({ limit: 20, ...query }));
  return {
    ids: result.items.map((item) => `${item.projectId}\n${item.path.toLowerCase()}`),
    groups: result.items.map(
      (item) => `${item.sessionCount}|${item.failedCount}|${item.notRunCount}|${item.lastChangedAt}`,
    ),
  };
}

const hotspotCases = [
  both(
    "hotspots (all time)",
    1,
    "sequence",
    () => ({}),
    (store) => hotspotProjection(store, {}),
  ),
  both(
    "hotspots (date range)",
    1,
    "sequence",
    (db) => {
      const range = newestSessionRange(db);
      return range ? { from: range.from, to: range.to } : undefined;
    },
    (store, input) => hotspotProjection(store, { from: input.from, to: input.to }),
  ),
  both(
    "hotspots (directory)",
    1,
    "sequence",
    (db) => {
      const range = newestSessionRange(db);
      return range ? { from: range.from, to: range.to } : undefined;
    },
    (store, input) => hotspotProjection(store, { from: input.from, to: input.to, groupBy: "directory" }),
  ),
];

/**
 * The Sessions of one path, page by page. The first read is the whole entry (totals, attention, first page); later
 * pages are a cursor read. The base build returned a full entry per page with `nextCursor` beside `recent`; this
 * build returns `recent` as a page and a cursor call returns only its list. Attention is compared on the first read.
 */
function fileHistoryProjection(store, root, path, context) {
  const ids = [];
  const facts = {};
  let cursor;
  for (let page = 0; page < capOf(context, FILE_HISTORY_PAGES); page += 1) {
    const result = rows(store.getFileHistory({ projectRoot: root, paths: [path], limit: 10, cursor }));
    const entry = result.files?.[0];
    if (page === 0) {
      for (const item of result.knowledge) ids.push(`k:${item.id}`);
      facts.sessions = entry.totals.sessions;
      facts.withDecisions = entry.totals.withDecisions;
      facts.pendingItems = entry.totals.pendingItems;
      facts.broadChanges = entry.totals.broadChanges;
      facts.omittedOlder = entry.omitted.older;
      facts.omittedAttention = entry.omitted.attention;
      for (const [status, count] of Object.entries(entry.totals.verification)) facts[`verified_${status}`] = count;
      for (const item of entry.attention) ids.push(`a:${item.id}`);
    }
    const list = entry ? (entry.recent.items ?? entry.recent) : result.items;
    for (const item of list) ids.push(`s:${item.id}`);
    const pageCompleteness = entry ? entry.recent.completeness : result.completeness;
    cursor = entry?.nextCursor ?? pageCompleteness?.nextCursor;
    if (!cursor) break;
  }
  return { ids, facts };
}

const fileHistoryCases = ["hot", "cold"].map((kind) =>
  both(
    `fileHistory (${kind})`,
    1,
    "sequence",
    (db) => {
      const project = largestSessionProject(db);
      const paths = project ? fileHistoryPaths(db, project.id) : undefined;
      return paths ? { root: project.root, path: paths[kind] } : undefined;
    },
    (store, input, context) => fileHistoryProjection(store, input.root, input.path, context),
  ),
);

// On a tier that omits the window's tail row (both builds miss it, both_missed), the answer has one row fewer on both sides;
// on a tier where the row is missing altogether, neither side has a hit. The hit is read from the answer's rows (I').
const appliesToSelect = (db) => appliesToTarget(db);
const appliesToContextSelect = (db) => {
  const target = appliesToTarget(db);
  return target && { ...target, matching: sessionsMatching(db, target, [target.path]) };
};
const appliesToCases = [
  both("knowledge.appliesTo (file history)", 1, "set", appliesToSelect, (store, input) => {
    const result = rows(store.getFileHistory({ projectRoot: input.root, paths: [input.path] }));
    return {
      ids: result.knowledge.map((item) => item.id).filter((id) => id === input.knowledgeId),
      facts: { partial: partialOf(result) },
    };
  }),
  both("knowledge.appliesTo (recall)", 1, "set", appliesToSelect, (store, input) => {
    const result = rows(store.recall({ projectRoot: input.root, paths: [input.path], limit: 8 }));
    return {
      ids: result.hits.filter((hit) => hit.type === "knowledge" && hit.id === input.knowledgeId).map((hit) => hit.id),
      facts: { partial: partialOf(result), knowledgeConfidence: CONFIDENCE[result.knowledgeConfidence] ?? -1 },
    };
  }),
  both("knowledge.appliesTo (getContext)", 1, "sequence", appliesToContextSelect, (store, input) => {
    const result = rows(store.getContext(input.root, { paths: [input.path] }));
    const items = result.relevant?.knowledge ?? [];
    const listed = [
      ...items.flatMap((entry) =>
        (entry.item ?? entry).id === input.knowledgeId ? [["target", input.knowledgeId]] : [],
      ),
      ...(result.relevant?.sessions ?? []).map((entry) => ["sessions", `s:${(entry.item ?? entry).id}`]),
    ];
    const projection = {
      ids: listed.map(([, id]) => id),
      sections: listed.map(([section]) => section),
      popped: { sessions: poppedSessions(result, input.matching) },
      facts: {
        partial: partialOf(result),
        knowledgeConfidence: CONFIDENCE[result.relevant?.knowledgeConfidence] ?? -1,
      },
    };
    return withBudgetedLists(projection, result);
  }),
  both("knowledge.appliesTo (search)", 1, "set", appliesToSelect, (store, input) => {
    const result = rows(store.searchKnowledgeForAgent({ projectRoot: input.root, q: input.path, limit: 20 }));
    return {
      ids: result.items.flatMap((item) => (item.id === input.knowledgeId ? [item.id, ...marksOf(item)] : [])),
      facts: { partial: partialOf(result), match: MATCH[result.match ?? "none"] ?? -1 },
    };
  }),
];

/**
 * The ranking of a path query: every hit in the order answered, Sessions and Knowledge, with how complete the answer says
 * it is. The path cases above keep only one Knowledge; these compare the order of everything.
 */
function pathRecallProjection(store, input) {
  const result = rows(
    store.recall({
      ...(input.word ? { q: input.word } : {}),
      projectRoot: input.root,
      paths: [input.path],
      limit: RECALL_LIMIT,
    }),
  );
  return {
    ids: result.hits.map((hit) => `${hit.type}:${hit.id}`),
    facts: {
      partial: partialOf(result),
      confidence: CONFIDENCE[result.confidence] ?? -1,
      knowledgeConfidence: CONFIDENCE[result.knowledgeConfidence] ?? -1,
    },
  };
}

/** The most relevant Sessions a context lists (docs/mcp-tools.md, `work_get_context`). */
const RELEVANT_SESSIONS = 5;

/**
 * How many relevant Sessions the answer says its budget popped, of `matching` that match. An answer that counts every
 * match it does not show (its omission has `high`) says it by what its count has above the matches past the list's own
 * length: one Session fewer listed must be one more counted, and an answer that leaves it unsaid proves nothing. An older
 * answer counts pops only.
 */
function poppedSessions(result, matching) {
  const omission = (result.omitted ?? []).find(({ section }) => section === "relevant.sessions");
  if (!omission) return 0;
  const pastTheList = omission.high === undefined ? 0 : Math.max(0, matching - RELEVANT_SESSIONS);
  return Math.max(0, omission.count - pastTheList);
}

/**
 * Every Session and Knowledge a context answer ranks, in its order: listed, then pointed to. The Knowledge it leaves out
 * by id continues the listed ones, so both together are the `ranked` section, whose order holds wherever the budget
 * cuts it; a listed one the other answer only names is a pop. With the number of Sessions that match, the answer can
 * prove which of them its budget popped.
 */
function rankedContextProjection(answer, matching) {
  const result = rows(answer);
  const shown = (result.relevant?.knowledge ?? []).map((entry) => (entry.item ?? entry).id);
  const omitted = (result.omitted ?? [])
    .filter((omission) => omission.section === "relevant.knowledge")
    .flatMap((omission) => [...(omission.ids ?? []), ...(omission.entries ?? []).map((entry) => entry.id)]);
  const listed = [
    ...(result.relevant?.sessions ?? []).map((entry) => ["sessions", `s:${(entry.item ?? entry).id}`]),
    ...shown.map((id) => ["knowledge", `k:${id}`]),
    ...[...shown, ...omitted].map((id) => ["ranked", `ranked:${id}`]),
    ...(result.relevant?.supplements ?? []).map((entry) => [
      "supplements",
      `${entry.includedBecause.kind}:${entry.id}`,
    ]),
  ];
  const projection = {
    ids: listed.map(([, id]) => id),
    sections: listed.map(([section]) => section),
    ...(matching === undefined ? {} : { popped: { sessions: poppedSessions(result, matching) } }),
    omitted: { knowledge: { named: omitted.map((id) => `k:${id}`), more: 0 } },
    facts: {
      partial: partialOf(result),
      confidence: CONFIDENCE[result.relevant?.confidence] ?? -1,
      knowledgeConfidence: CONFIDENCE[result.relevant?.knowledgeConfidence] ?? -1,
    },
  };
  return withBudgetedLists(projection, result);
}

const pathRankingCases = [
  // Ties (one score, one date) keep the order the rows were read in; only the M tier's data has them among the hits.
  both("recall (paths, exact)", 2, "sequence", hotPathTarget, pathRecallProjection),
  both("recall (paths, cold path hot basename)", 2, "sequence", coldPathHotBasenameTarget, pathRecallProjection),
  both("recall (paths, middle directory)", 2, "sequence", middleDirectoryTarget, pathRecallProjection),
  both("recall (paths, longer query)", 2, "sequence", longerQueryTarget, pathRecallProjection),
  both("recall (paths + q)", 2, "sequence", pathAndTextTarget, pathRecallProjection),
  both("getContext (paths)", 2, "sequence", contextPathsTarget, (store, input) =>
    rankedContextProjection(store.getContext(input.root, { paths: [input.path, input.directory] }), input.matching),
  ),
];

/**
 * The order of the Knowledge found through inferred paths, which the weights of those paths decide. The tiers' own data
 * cannot show it (the leading Knowledge have one score each, so any weights give one order), so the case writes a
 * project of its own, which also keeps the answer's budget clear of the tier's rows: two Sessions that match the task
 * well share one file, three that match it less share two other files, and one Knowledge applies to each side. By weight
 * the first side leads; with every weight alike the second, which has more files, would. The answer names rows by their
 * titles: the ids are new in each build.
 */
const inferredOrderCase = both(
  "getContext (task, inferred paths)",
  2,
  "sequence",
  (db) => {
    const project = largestSessionProject(db);
    return project ? { root: `${project.root}-inferred-order` } : undefined;
  },
  (store, input) => {
    const added = store.addProject("Equivalence inferred order", input.root);
    store.updateProject(added.id, { status: "tracked" });
    const session = (title, day, changedFiles) =>
      rows(
        store.finalizeSession({
          projectRoot: input.root,
          idempotencyKey: `equivalence-${title}`,
          title,
          summary: "Equivalence harness probe.",
          completedAt: `2026-03-0${day}T00:00:00.000Z`,
          changedFiles,
          verification: { status: "passed", summary: "Equivalence harness probe." },
        }),
      );
    const knowledge = (title, appliesTo) =>
      rows(
        store.recordKnowledge(
          {
            projectRoot: input.root,
            idempotencyKey: `equivalence-${title}`,
            kind: "decision",
            title,
            body: "Equivalence harness probe.",
            appliesTo,
          },
          "agent",
        ),
      );
    const one = ["src/inferred-one/shared.ts"];
    const two = ["src/inferred-two/left.ts", "src/inferred-two/right.ts"];
    for (const day of [1, 2]) session(`zqxalpha zqxbravo zqxcharlie ${day}`, day, one);
    for (const day of [3, 4, 5]) session(`zqxalpha zqxbravo ${day}`, day, two);
    knowledge("Probe of the first side", one);
    knowledge("Probe of the second side", two);
    const result = rows(store.getContext(input.root, { task: "zqxalpha zqxbravo zqxcharlie" }));
    return {
      ids: [
        ...(result.relevant?.sessions ?? []).map((entry) => `s:${(entry.item ?? entry).title}`),
        ...(result.relevant?.knowledge ?? []).map((entry) => `k:${(entry.item ?? entry).title}`),
        ...(result.relevant?.supplements ?? []).map((entry) => `${entry.includedBecause.kind}:${entry.title}`),
      ],
      facts: { partial: partialOf(result) },
    };
  },
);

const overlapCase = both(
  "candidates.overlap",
  1,
  "set",
  (db) => duplicateTarget(db),
  (store, input) => {
    const request = store.requestKnowledgeCandidates(input.root);
    if (request.outcome !== "knowledge_candidate_request") return { ids: [], facts: { skipped: 1 } };
    const source = request.request.sourceSessionIds?.[0];
    if (!source) return { ids: [], facts: { skipped: 1 } };
    const submitted = store.submitKnowledgeCandidates({
      requestId: request.request.id,
      candidates: [
        {
          sourceSessionId: source,
          kind: input.kind,
          title: input.title,
          body: input.body,
          rationale: "Equivalence harness duplicate probe.",
        },
      ],
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("The overlap probe was not accepted.");
    const overlaps = submitted.candidates[0]?.overlaps ?? [];
    return {
      ids: overlaps.filter((overlap) => overlap.id === input.knowledgeId).map((overlap) => overlap.id),
      facts: { partial: partialOf(submitted.candidates[0]) || partialOf(submitted) },
    };
  },
);

const taskText = (db) => {
  const text = newestSessionText(db);
  return text ? { root: text.root, projectId: text.projectId, task: text.title, word: text.word } : undefined;
};

const largestSessionProjectInput = (db) => {
  const project = largestSessionProject(db);
  return project ? { projectId: project.id, root: project.root } : undefined;
};

const laterPhaseCases = [
  both("recall", 2, "sequence", taskText, (store, input) => {
    const result = rows(store.recall({ q: input.task, projectRoot: input.root, limit: 8 }));
    return {
      ids: result.hits.map((hit) => `${hit.type}:${hit.id}`),
      facts: {
        confidence: CONFIDENCE[result.confidence] ?? -1,
        knowledgeConfidence: CONFIDENCE[result.knowledgeConfidence] ?? -1,
      },
    };
  }),
  both(
    "relatedWork",
    2,
    "sequence",
    (db) => relatedWorkSession(db),
    (store, input) => {
      const result = rows(store.getRelatedWork(input.sessionId));
      return {
        ids: result.items.map((item) => item.id),
        facts: {
          ready: result.state === "ready" ? 1 : 0,
          examined: result.coverage.examined,
          coveragePartial: result.coverage.partial ? 1 : 0,
        },
      };
    },
  ),
  both(
    "attention",
    3,
    "sequence",
    (db) => {
      const projects = db.prepare("SELECT id FROM projects WHERE status = 'tracked' ORDER BY id").all();
      // The branch lists single records only when both the project and the kind are asked for.
      const single = ["decision", "knowledge", "knowledge_page"];
      return {
        lists: [
          ...["synthesis", "backfill", "outstanding", "metadata"].map((kind) => ({ kind })),
          ...projects.flatMap(({ id }) => single.map((kind) => ({ projectId: id, kind }))),
        ],
      };
    },
    (store, { lists }, context) => {
      const ids = [];
      for (const list of lists) {
        // The base goes by page number, the branch by cursor; each ignores what the other reads.
        let cursor;
        for (let page = 1; page <= capOf(context, 20); page += 1) {
          const result = rows(store.getAttention({ ...list, page, pageSize: 50, limit: 50, cursor }));
          for (const item of result.items) ids.push(item.id);
          cursor = result.completeness?.nextCursor;
          if (!cursor && !result.pageInfo?.hasNext) break;
        }
      }
      return { ids, facts: { total: rows(store.getAttention({ limit: 50 })).total ?? -1 } };
    },
  ),
  both(
    "attention (grouped)",
    3,
    "sequence",
    () => ({}),
    (store, _input, context) => {
      const items = [];
      let result;
      let total;
      // As above: the base goes by page number, the branch by cursor and with its total on the first page only. A row that
      // is one reminder may count its own items.
      for (let page = 1; page <= capOf(context, 20); page += 1) {
        result = rows(store.getAttention({ page, pageSize: 50, limit: 50, cursor: result?.completeness?.nextCursor }));
        total ??= result.total;
        items.push(...result.items);
        if (!result.completeness?.nextCursor && !result.pageInfo?.hasNext) break;
      }
      return {
        ids: items.map(({ id, count, preview }) =>
          reminderRow({ id, count, preview: preview?.map((member) => member.id) }),
        ),
        facts: {
          total: total ?? -1,
          reminders: items.reduce((sum, { count, preview }) => sum + (preview ? count : 1), 0),
        },
      };
    },
  ),
  // The base listed every page that waits; this build lists the first ten and counts the rest.
  both("getContext (no focus)", 3, "sequence", largestSessionProjectInput, (store, input) => {
    const result = rows(store.getContext(input.root, {}));
    const pages = result.pendingRequests?.knowledgePages ?? [];
    // An unfinished item is seen under its Session or in the column beside them, which leaves out the first kind (#737).
    const items = new Set([
      ...result.recentSessions.flatMap(({ id, openItems }) => (openItems ?? []).map((text) => `o:${id}|${text}`)),
      ...result.pendingOutstandingItems.map((item) => `o:${item.sourceSessionId}|${item.text}`),
    ]);
    const listed = [...pages.map((page) => ["waiting", `p:${page.slug}`]), ...[...items].map((id) => ["items", id])];
    const projection = {
      ids: listed.map(([, id]) => id),
      sections: listed.map(([section]) => section),
      facts: {
        waiting: pages.length + (result.pendingRequests?.morePagesWaiting ?? 0),
        pendingColumn: result.pendingOutstandingItems.length,
      },
    };
    return withBudgetedLists(projection, result, ["pendingOutstandingItems"]);
  }),
  both(
    "knowledgePages.list",
    3,
    "set",
    () => ({}),
    (store) => {
      const result = rows(store.listKnowledgePages({}));
      return { ids: result.items.map((item) => item.id) };
    },
  ),
  both("getContext (task)", 3, "sequence", taskText, taskContextProjection),
  {
    ...both(
      "getContext (task, a week after the last candidate request)",
      3,
      "sequence",
      taskText,
      taskContextProjection,
    ),
    daysAfterNow: 8,
    timed: false,
  },
  both("timeline", 3, "set", (db) => newestSessionRange(db), timelineProjection),
  ...[
    ["report", "year"],
    ["report (week)", "week"],
    ["report (month)", "month"],
  ].map(([name, period]) =>
    both(
      name,
      3,
      "set",
      (db) => {
        const range = newestSessionRange(db);
        return range ? { date: range.date } : undefined;
      },
      (store, input) => {
        const result = rows(store.getReport({ language: "zh-TW", period, date: input.date }));
        return {
          ids: result.sessions.map((session) => session.id),
          facts: {
            sessions: result.totals.sessions,
            events: result.totals.events,
            changedFiles: result.totals.changedFiles,
          },
        };
      },
    ),
  ),
  both(
    "sessions.digests (page 100 + pending items)",
    4,
    "set",
    (db) => {
      const project = largestSessionProject(db);
      return project ? { projectId: project.id } : undefined;
    },
    (store, input) => {
      const page = store.listSessionsPage({ projectId: input.projectId, trackedOnly: true, page: 1, pageSize: 100 });
      const pending = store.pendingOutstandingItemsForSessions(page.items.map((item) => item.id));
      return {
        ids: [...page.items.map((item) => `s:${item.id}`), ...pending.map((item) => `o:${item.id}`)],
      };
    },
  ),
  both(
    "dashboard.summary",
    3,
    "sequence",
    () => ({}),
    (store) => {
      const result = store.getDashboardSummary();
      return {
        ids: result.recentSessions.map((session) => session.id),
        facts: {
          trackedProjects: result.trackedProjects,
          activeProjects: result.activeProjects,
          finalizedSessions: result.finalizedSessions,
        },
      };
    },
  ),
  both(
    "agentReview.pending",
    3,
    "set",
    () => ({}),
    (store) => {
      const result = rows(store.listAgentReviewPending());
      return {
        ids: result.projects.map((project) => project.projectId),
        facts: {
          decisions: result.projects.reduce((sum, project) => sum + project.decisionCount, 0),
          candidates: result.projects.reduce((sum, project) => sum + project.candidateCount, 0),
          knowledge: result.projects.reduce((sum, project) => sum + project.knowledgeCount, 0),
        },
      };
    },
  ),
];

/** The reads that only the work baseline measured before: the same call on both builds, on the data the tiers hold. */
const coverageCases = [
  both("search", 4, "sequence", newestSessionText, (store, input) => {
    const result = store.search(input.word);
    if (!Array.isArray(result)) throw new Error("search was skipped.");
    return { ids: result.map((hit) => hit.session.id) };
  }),
  {
    // The work a read leaves for its first caller: a changed Session is re-indexed by the next search, so the
    // window holds writes (changes > 0) that a clean index never shows.
    ...both("search (first read after a dirty document)", 4, "sequence", newestSessionText, (store, input) => {
      const result = offWallClock(() => store.search(input.word));
      if (!Array.isArray(result)) throw new Error("search was skipped.");
      return { ids: result.map((hit) => hit.session.id) };
    }),
    // What `prepare` leaves is for the measured read: the projections are not caught up after it.
    leavesWork: true,
    prepare: (_store, input, db) => {
      // Leaves one Session for the next search to index, without moving the data revision, which later reads answer
      // with: an older base's dirty table, or the Session queued and the search projection one revision short of it.
      const first = "SELECT id FROM sessions ORDER BY id LIMIT 1";
      if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'search_dirty'").get() !== undefined) {
        db.exec(`INSERT OR IGNORE INTO search_dirty (doc_type, doc_id) SELECT 'session', id FROM (${first})`);
      } else {
        const revision = "SELECT data_revision FROM change_revisions WHERE singleton = 1";
        db.exec(
          `INSERT OR REPLACE INTO record_changes (entity_type, entity_id, revision, op)
             SELECT 'session', id, (${revision}), 'upsert' FROM (${first});
           UPDATE projection_state SET last_revision = (${revision}) - 1 WHERE name = 'search'`,
        );
      }
      return input;
    },
  },
  both("getActivity", 4, "sequence", newestSessionRange, (store, input) => {
    const result = rows(store.getActivity({ from: input.from, to: input.to }));
    return {
      ids: result.days.map((day) => day.date),
      facts: { sessions: result.days.reduce((sum, day) => sum + day.sessions, 0) },
    };
  }),
  both("getSessionDetail", 4, "set", newestSessionText, (store, input) => {
    const result = rows(store.getSessionDetail(input.sessionId));
    return {
      ids: [result.session.id, ...result.events.map((event) => event.id)],
      facts: { links: (result.links.items ?? result.links).length },
    };
  }),
  both("getSessionDetailForAgent (full)", 4, "set", newestSessionText, (store, input) => {
    const result = rows(store.getSessionDetailForAgent({ sessionId: input.sessionId }));
    return {
      ids: [result.session.id, ...result.events.map((event) => event.id)],
      facts: { links: (result.links.items ?? result.links).length },
    };
  }),
  both("getSessionDetailForAgent (completion)", 4, "set", newestSessionText, (store, input) => {
    const result = rows(store.getSessionDetailForAgent({ sessionId: input.sessionId, view: "completion" }));
    return { ids: [result.session.id], facts: { links: (result.links.items ?? result.links).length } };
  }),
  // The base answers by page number and ignores `limit`; the branch by cursor: the same Sessions, read two ways.
  /** @type {EquivalenceCase} */ ({
    name: "listSessionsForAgent (page walk, cursor walk)",
    sincePhase: 4,
    compare: "sequence",
    select: () => ({}),
    base: (store, _input, context) => ({
      ids: walkPages(
        (page) => store.listSessionsForAgent({ page, pageSize: PAGE }),
        (item) => item.id,
        capOf(context, WALK_LIMIT),
      ).ids,
    }),
    branch: (store, _input, context) => {
      const cap = capOf(context, WALK_LIMIT);
      const ids = [];
      let cursor;
      while (ids.length < cap) {
        const result = rows(store.listSessionsForAgent({ limit: PAGE, ...(cursor ? { cursor } : {}) }));
        for (const item of result.items) ids.push(item.id);
        if (result.completeness.state === "complete") break;
        assertProgress(result.items.length);
        cursor = result.completeness.nextCursor;
      }
      return { ids: ids.slice(0, cap) };
    },
  }),
  both("getSessionDetailForAgent (handoff)", 4, "set", newestSessionText, (store, input) => {
    const result = rows(store.getSessionDetailForAgent({ sessionId: input.sessionId, view: "handoff" }));
    return { ids: [result.session.id], facts: { links: (result.links.items ?? result.links).length } };
  }),
  // The revision the Agent already holds is read outside the window, so the read is the unchanged check alone.
  {
    ...both("getSessionDetailForAgent (unchanged revision)", 4, "set", newestSessionText, (store, input) => {
      const result = rows(
        store.getSessionDetailForAgent({ sessionId: input.sessionId, knownRevision: input.revision }),
      );
      return { ids: [result.session.id], facts: { unchanged: result.outcome === "session_unchanged" ? 1 : 0 } };
    }),
    prepare: (store, input) => ({
      ...input,
      revision: rows(store.getSessionDetailForAgent({ sessionId: input.sessionId })).session.revision,
    }),
  },
  both(
    "listSessionDecisions (pending)",
    4,
    "sequence",
    () => ({}),
    (store) => {
      const result = rows(store.listSessionDecisions({ status: "pending", limit: 50 }));
      return { ids: result.items.map((item) => item.id), facts: { pendingCount: result.pendingCount } };
    },
  ),
  both(
    "matchingProjects",
    4,
    "set",
    (db) => largestSessionProject(db),
    (store, input) => {
      const found = store.matchingProjects(`${input.root}/unregistered`);
      return { ids: (found.items ?? found).map((project) => project.rootPath) };
    },
  ),
  both("searchKnowledgeCompactForAgent", 4, "sequence", largestKnowledgeProject, (store, input) => {
    const result = rows(store.searchKnowledgeCompactForAgent({ projectRoot: input.root, limit: COMPACT_LIMIT }));
    return {
      ids: result.items.map((item) => item.id),
      facts: { needsReview: result.items.filter((item) => item.needsReview).length },
    };
  }),
  both("getKnowledgePageContext", 4, "set", knowledgePageTarget, (store, input) => {
    const result = rows(store.getKnowledgePageContext({ projectRoot: input.root, slug: input.slug }));
    // The base build says a cut by `truncated`.
    const cut = result.truncated ? 1 : partialOf(result);
    return {
      ids: result.sessions.map((session) => session.id),
      facts: { truncated: cut },
      // The budget cuts the list from its end, and the page counts the Sessions that wait.
      omitted: { "": { named: [], more: result.page.newSessionCount - result.sessions.length } },
    };
  }),
  both("getKnowledgePageContext (review only)", 4, "set", knowledgePageTarget, (store, input) => {
    const result = rows(store.getKnowledgePageContext({ projectRoot: input.root, slug: input.slug, reviewOnly: true }));
    return { ids: (result.sessions ?? []).map((session) => session.id) };
  }),
  both(
    "summarizeAgentReads",
    4,
    "set",
    () => ({}),
    (store) => ({
      ids: store.summarizeAgentReads({}).tools.map((tool) => tool.tool ?? tool.name),
    }),
  ),
  both(
    "previewMetadataBackfill",
    4,
    "set",
    () => ({}),
    (store) => {
      const result = rows(store.previewMetadataBackfill({}));
      return { ids: result.items.map((item) => item.sessionId), facts: { ...result.totals } };
    },
  ),
  both(
    "countMetadataBackfillFollowUps",
    4,
    "set",
    () => ({}),
    (store) => {
      // The rows of a count are its non-zero groups: {k : count_k > 0}.
      const counts = rows(store.countMetadataBackfillFollowUps());
      return { ids: Object.keys(counts).filter((key) => counts[key] > 0), facts: { ...counts } };
    },
  ),
  both("exportReportPresentation", 4, "set", newestPresentation, (store, input) => {
    const result = rows(
      store.exportReportPresentation({ summaryId: input.summaryId, revision: input.revision, locale: "zh-TW" }),
    );
    return { ids: [`${result.summaryId}:${result.revision}`] };
  }),
  {
    ...both(
      "previewProjectDataImport",
      4,
      "set",
      (db) => largestSessionProject(db),
      (store, input) => {
        const result = rows(store.previewProjectDataImport(input.upload));
        // The rows of a plan are its non-zero groups: {disposition:table : count > 0}.
        const groups = ["additions", "skipped", "conflicts", "updates", "keptLocal"].flatMap((disposition) =>
          Object.keys(result[disposition])
            .filter((table) => result[disposition][table] > 0)
            .map((table) => `${disposition}:${table}`),
        );
        return {
          ids: groups,
          facts: { added: Object.values(result.additions).reduce((sum, count) => sum + count, 0) },
        };
      },
    ),
    sharedPrepare: true,
    prepare: (store, input) => ({
      ...input,
      upload: { bundle: exportOfProject(store, input.id), strategy: "newer-wins" },
    }),
  },
];

function stillPending(db, projectId, ids) {
  const pending = new Set(
    db
      .prepare("SELECT id FROM outstanding_items WHERE project_id = ? AND status = 'pending'")
      .all(projectId)
      .map((row) => row.id),
  );
  return ids.filter((id) => pending.has(id));
}

function completeInjected(store, input) {
  const updated = store.updateOutstandingItemStatus(input.injectedId, "completed", "web");
  if (updated.outcome !== "outstanding_item_updated") throw new Error("The concurrent completion was not applied.");
}

/**
 * Select-all with a concurrent completion between the first two reads; the action then applies to the IDs that are still
 * pending. The old Web read the list page by page (OFFSET moves when an item leaves the filter, so one item is never read);
 * the branch follows the ID cursor. The case injects the completion itself.
 */
/** @type {EquivalenceCase} */
const selectAllCase = {
  name: "outstanding.selectAll",
  sincePhase: 1,
  compare: "set",
  select: (db) => {
    const project = projectWithMostPending(db);
    if (!project) return undefined;
    const injectedId = firstPendingItem(db, project.id);
    return injectedId ? { projectId: project.id, injectedId } : undefined;
  },
  base: (store, input, { db }) => {
    const ids = [];
    for (let page = 1; ; page += 1) {
      const result = rows(
        store.listOutstandingItems({ projectId: input.projectId, status: "pending", page, pageSize: PAGE }),
      );
      if (page === 1) {
        if (result.items[0]?.id !== input.injectedId)
          throw new Error("The injected item is not the first pending item.");
        completeInjected(store, input);
      }
      for (const item of result.items) ids.push(item.id);
      if (!result.pageInfo.hasNext) break;
    }
    return { ids: stillPending(db, input.projectId, ids), facts: { injected: 1 } };
  },
  branch: (store, input, { db }) => {
    const ids = [];
    let cursor;
    for (let page = 1; ; page += 1) {
      const result = rows(
        store.listOutstandingItemIds({ projectId: input.projectId, status: "pending", limit: PAGE, cursor }),
      );
      if (page === 1) completeInjected(store, input);
      for (const id of result.itemIds) ids.push(id);
      if (result.completeness.state === "complete") break;
      cursor = result.completeness.nextCursor;
    }
    return { ids: stillPending(db, input.projectId, ids), facts: { injected: 1 } };
  },
};

const WALK_PAGE = 20;
const FAR_FUTURE = "2999-01-01T00:00:00.000Z";

/** Completes the oldest Session in place: its `completed_at` jumps to the top of the display order, as a start record does. */
function completeOldestInPlace(db, projectId) {
  const oldest = db
    .prepare(
      "SELECT id FROM sessions WHERE project_id = ? AND voided_at IS NULL ORDER BY completed_at ASC, id ASC LIMIT 1",
    )
    .get(projectId);
  db.prepare("UPDATE sessions SET completed_at = ?, updated_at = ? WHERE id = ?").run(
    FAR_FUTURE,
    FAR_FUTURE,
    oldest.id,
  );
}

/**
 * A walk over every Session of a project while one Session's sort key changes after the first page. The old read pages
 * by `completed_at` with OFFSET, so the moved row is never reached; the branch walk orders by the immutable creation time.
 */
/** @type {EquivalenceCase} */
const sessionWalkCase = {
  name: "sessions.walk (sort key updated)",
  sincePhase: 1,
  compare: "set",
  select: (db) => {
    const project = walkableSessionProject(db);
    return project ? { projectId: project.id } : undefined;
  },
  base: (store, input, { db }) => {
    const ids = [];
    for (let page = 1; ids.length < WALK_LIMIT; page += 1) {
      const result = rows(
        store.listSessionsPage({ projectId: input.projectId, trackedOnly: true, page, pageSize: WALK_PAGE }),
      );
      for (const item of result.items) ids.push(item.id);
      if (page === 1) completeOldestInPlace(db, input.projectId);
      if (!result.pageInfo.hasNext) break;
    }
    return { ids: ids.slice(0, WALK_LIMIT) };
  },
  branch: (store, input, { db }) => {
    const ids = [];
    let cursor;
    for (let page = 1; ids.length < WALK_LIMIT; page += 1) {
      const result = rows(
        store.walkSessionIds({ projectId: input.projectId, trackedOnly: true }, { cursor, limit: WALK_PAGE }),
      );
      for (const id of result.sessionIds) ids.push(id);
      if (page === 1) completeOldestInPlace(db, input.projectId);
      if (result.completeness.state === "complete") break;
      cursor = result.completeness.nextCursor;
    }
    return { ids: ids.slice(0, WALK_LIMIT) };
  },
};

function rewriteDecisions(store, input, { db }) {
  const next = [];
  let reworded = false;
  let dropped = false;
  for (const decision of input.decisions) {
    if (decision.reviewed && !reworded) {
      reworded = true;
      next.push({ text: `${decision.text} Reworded by the equivalence case.`, origin: decision.origin });
    } else if (decision.reviewed && !dropped) {
      dropped = true;
    } else {
      next.push({ text: decision.text, origin: decision.origin });
    }
  }
  const result = store.updateSessionWorkSummary(
    {
      sessionId: input.sessionId,
      idempotencyKey: "equivalence-decisions-rewrite",
      mode: "patch",
      workSummary: { decisions: next },
    },
    "agent",
  );
  if (result.outcome !== "work_summary_updated") throw new Error(`The rewrite returned ${result.outcome}.`);
  return { ids: reviewedDecisionIds(db, input.sessionId) };
}

/**
 * #661: rewording one reviewed decision and dropping another. The old rewrite deletes both rows with their verdicts;
 * the branch keeps them as retired. Projection: decision rows that still carry a verdict.
 */
/** @type {EquivalenceCase} */
const decisionRewriteCase = {
  name: "decisions.rewrite",
  sincePhase: 1,
  compare: "set",
  select: reviewedDecisionSession,
  base: rewriteDecisions,
  branch: rewriteDecisions,
};

/**
 * #662: the other computer is the state of this copy before the change, carried in by its own export. The old path
 * deletes the withdrawn or removed row, so the import adds it back; the branch keeps the row in its removed state.
 */
function exportBeforeChange(store, projectId, change) {
  const bundle = exportOfProject(store, projectId);
  change();
  store.importProjectData({ bundle, strategy: "newer-wins" });
}

/**
 * The reversal tokens the Agent-reviewed list shows for a Knowledge with one standing verdict: its request and, where the
 * schema has the stamp, the record's `change_seq`. The base takes no tokens and ignores them.
 */
/**
 * The reversal tokens a person would send: the standing verdict's request and, where the build lists one, the Knowledge
 * revision exactly as the Agent-reviewed list gives it (read from the product, not rebuilt here).
 */
function listedVerdictTokens(store, db, root, knowledgeId) {
  const verdict = db
    .prepare(
      `SELECT request_id FROM agent_review_request_items
       WHERE item_kind = 'knowledge' AND item_id = ? AND outcome = 'applied' AND overturned_at IS NULL`,
    )
    .all(knowledgeId);
  if (verdict.length !== 1) throw new Error(`Expected one standing verdict, found ${verdict.length}.`);
  let revision;
  let cursor;
  for (;;) {
    const page = store.listAgentReviewedKnowledge({ projectRoot: root, ...(cursor ? { cursor } : {}) });
    const listed = page.items?.find((item) => item.knowledge.id === knowledgeId);
    if (listed) {
      revision = listed.knowledgeRevision;
      break;
    }
    cursor = page.completeness?.nextCursor;
    if (!cursor) break;
  }
  return {
    expectedRequestId: verdict[0].request_id,
    ...(revision !== undefined ? { expectedKnowledgeRevision: revision } : {}),
  };
}

/** Reads `live` as the extra condition on the rows the case lists: the old build keeps every row, the new one only the live ones. */
function withdrawnConfirmation(live) {
  return (store, input, { db }) => {
    exportBeforeChange(store, input.projectId, () => {
      const result = store.overturnAgentReview({
        projectRoot: input.root,
        itemKind: "knowledge",
        itemId: input.knowledgeId,
        ...listedVerdictTokens(store, db, input.root, input.knowledgeId),
      });
      if (result.reviewedKnowledge?.action !== "confirmation_withdrawn")
        throw new Error("The confirmation was not withdrawn.");
    });
    return { ids: confirmationIds(db, input.knowledgeId, live) };
  };
}

/** @type {EquivalenceCase} */
const feedbackWithdrawCase = {
  name: "feedback.withdrawThenImport",
  sincePhase: 1,
  compare: "set",
  select: agentConfirmedKnowledge,
  base: withdrawnConfirmation(""),
  branch: withdrawnConfirmation("AND reversed_at IS NULL"),
};

/** Reads `live` as the extra condition on the rows the case lists: the old build keeps every row, the new one only the live ones. */
function removedLink(live) {
  return (store, input, { db }) => {
    exportBeforeChange(store, input.projectId, () => {
      const result = store.linkSessions(
        {
          sessionId: input.sessionId,
          relatedSessionId: input.relatedSessionId,
          relation: "related",
          linked: false,
        },
        "agent",
      );
      if (result.outcome !== "session_link_updated") throw new Error(`The unlink returned ${result.outcome}.`);
    });
    return { ids: linkIds(db, input.sessionId, live) };
  };
}

/** @type {EquivalenceCase} */
const linkRemoveCase = {
  name: "links.removeThenImport",
  sincePhase: 1,
  compare: "set",
  select: cheapestSessionLink,
  base: removedLink(""),
  branch: removedLink("AND removed_at IS NULL"),
};

/**
 * A case's projection once its `later` reads are done. They need a second look at the store that the product's read does
 * not make, so the endpoint mode runs them after its window and the other modes right after the read.
 * @typedef {{ getKnowledgePageVersion: (request: { pageId: string, versionId: string }) => unknown, countKnowledgePageVersions?: (pageId: string) => unknown }} LaterStore
 * @param {Projection & { later?: (store: LaterStore) => Record<string, number> }} projection
 * @param {LaterStore} store
 * @returns {Projection}
 */
export function settled(projection, store) {
  const { later, ...rest } = projection;
  return later === undefined ? rest : { ...rest, facts: { ...rest.facts, ...later(store) } };
}

/**
 * A case's projection as the window's own read made it: what a `later` read would add is left behind, so what the cells
 * are judged on is information the window paid for (info(projection) ⊆ info(window)). A read after the window may still
 * serve as a truth, never as the projection.
 * @param {Projection & { later?: unknown }} projection
 * @returns {Projection}
 */
export function windowed(projection) {
  return /** @type {Projection} */ (Object.fromEntries(Object.entries(projection).filter(([key]) => key !== "later")));
}

/** @type {EquivalenceCase[]} */
const RAW_CASES = [
  ...sessionListCases,
  ...outstandingCases,
  ...knowledgeCases,
  ...graphCases,
  ...hotspotCases,
  ...fileHistoryCases,
  ...appliesToCases,
  ...pathRankingCases,
  ...laterPhaseCases,
  ...coverageCases,
  overlapCase,
  selectAllCase,
  // Late: it rewrites sort keys, which would move the oldest Session that the date-based cases select.
  sessionWalkCase,
  // After every read case: these change decisions, confirmations and links on the copy.
  decisionRewriteCase,
  feedbackWithdrawCase,
  linkRemoveCase,
  // Last: it adds a project with Sessions and Knowledge, which the cases over every project would otherwise read.
  inferredOrderCase,
];

/** These write, so a repeated run would measure a different database; the timing mode skips them. */
const WRITE_CASES = new Set([
  "candidates.overlap",
  "getContext (task, inferred paths)",
  "outstanding.selectAll",
  "sessions.walk (sort key updated)",
  "decisions.rewrite",
  "feedback.withdrawThenImport",
  "links.removeThenImport",
]);

const CASE_NAMES = new Set(RAW_CASES.map((entry) => entry.name));

/** @param {string} name */
export const isWriteCase = (name) => WRITE_CASES.has(name);

/**
 * A table or a filter keyed by case name may only name cases: `names ⊆ CASE_NAMES`. A key that names no case is a
 * comparison that silently stopped happening (a case was renamed and its truth, its ledger entry or its filter stayed
 * behind), so it is an error here, at the first use, and not a smaller run.
 * @param {string} label what the names come from, for the message
 * @param {Iterable<string>} names
 * @param {ReadonlySet<string>} [known] the case names; every case of this file unless a test passes its own
 */
export function assertKnownCases(label, names, known = CASE_NAMES) {
  const unknown = [...names].filter((name) => !known.has(name));
  if (unknown.length === 0) return;
  const what = unknown.length > 1 ? "cases that do not exist" : "a case that does not exist";
  throw new Error(`${label} names ${what}: ${unknown.join(", ")}.`);
}

assertKnownCases("TRUTH", Object.keys(TRUTH));
assertKnownCases("WRITE_CASES", WRITE_CASES);
if (CASE_NAMES.size !== RAW_CASES.length) throw new Error("Two cases have the same name.");

/** @type {EquivalenceCase[]} */
export const CASES = RAW_CASES.map((entry) => ({
  ...entry,
  ...(TRUTH[entry.name] ? { truth: TRUTH[entry.name] } : {}),
  ...(WRITE_CASES.has(entry.name) ? { timed: false } : {}),
}));

/**
 * The cases a `--cases=a|b` filter selects, in the order of CASES: every case without a filter. A filter that names a
 * case that does not exist, or selects nothing, is an error: a run that compares no case must not look like a pass.
 * @param {readonly string[] | undefined} filter
 * @returns {EquivalenceCase[]}
 */
export function selectCases(filter) {
  if (filter === undefined) return CASES;
  assertKnownCases("--cases", filter);
  const chosen = CASES.filter((entry) => filter.includes(entry.name));
  if (chosen.length === 0) throw new Error("--cases selects no case.");
  return chosen;
}
