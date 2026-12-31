/*
 * The reads of a range of days, the timeline and the report: what each counts, from the tables a person's writes fill,
 * and the shapes it is asked in (lib/answer-shapes.mjs). A range is [from, to] in whole UTC days.
 */
import { TRACKED, countOf, hotspotFacts } from "../answer-facts.mjs";

/**
 * @typedef {import("node:sqlite").DatabaseSync} DatabaseSync
 * @typedef {import("../answer-facts.mjs").AnswerFacts} AnswerFacts
 * @typedef {import("../answer-shapes.mjs").Store} Store
 * @typedef {import("../answer-shapes.mjs").AnswerControls} AnswerControls
 * @typedef {import("../answer-shapes.mjs").AnswerRead} AnswerRead
 * @typedef {import("../answer-shapes.mjs").AnswerShape} AnswerShape
 * @typedef {{ from: string, to: string }} DayRange
 * @typedef {DayRange & { projectId?: string, limit?: number }} TimelineQuestion
 * @typedef {{ language: "zh-TW", period: "day" | "week" | "month" | "quarter" | "year", date: string }} ReportQuestion
 * @typedef {{ source: string, project: string, at: string, seq: number, key: string, hidden: number, byPerson: number }} StreamRow a row of one of the four sources; a hidden one is passed over
 */

const DAY_MS = 86_400_000;
/** The rows of a timeline page. */
const TIMELINE_PAGE = 500;
/** The decisions waiting for review a report lists. */
const LISTED_DECISIONS = 20;
/** The newest Sessions a report lists, and the newest notes it names. */
const LISTED_SESSIONS = 200;
const NEWEST_NOTES = 8;
/** A note `e` an Agent wrote: every seeded note the server wrote says so in `origin`. */
const AGENT_NOTE = "e.type IN ('note', 'closing') AND e.origin IS NOT 'server'";

/** A note the server wrote, which is told from an Agent's after its kind. */
const SERVER_NOTE = "e.type IN ('note', 'closing') AND e.origin IS 'server'";

/** The files of most changes a report lists. */
const REPORT_FILES = 5;

/** The four sources of the timeline, in the order equal times are listed in. */
const SOURCES = ["sessions", "replacements", "feedback", "knowledge"];

/**
 * The instants a range of days starts and ends at (the end is not in it).
 * @param {DayRange} range
 * @returns {[start: string, end: string]}
 */
const instantsOf = ({ from, to }) => [`${from}T00:00:00.000Z`, new Date(Date.parse(to) + DAY_MS).toISOString()];

/**
 * Every row the sources of a range hold, newest first, those a page passes over marked.
 * @param {DatabaseSync} db
 * @param {TimelineQuestion} question
 * @returns {StreamRow[]}
 */
function streamRows(db, question) {
  const [start, end] = instantsOf(question);
  const project = question.projectId === undefined ? `IN ${TRACKED}` : "= ?3";
  const inRange = (/** @type {string} */ at) => `${at} >= ?1 AND ${at} < ?2`;
  // A Session is listed on each day it lasted, so one that ended later belongs to the range it began before the end of.
  const rows = /** @type {StreamRow[]} */ (
    /** @type {unknown} */ (
      db
        .prepare(
          `SELECT 'sessions' AS source, s.project_id AS project, s.completed_at AS at, s.walk_seq AS seq, s.id AS key,
                  0 AS hidden, 0 AS byPerson
             FROM sessions s WHERE s.project_id ${project} AND s.voided_at IS NULL
              AND s.completed_at >= ?1 AND MIN(COALESCE(s.started_at, s.completed_at), s.completed_at) < ?2
           UNION ALL
           SELECT 'replacements', k.project_id, k.created_at, k.walk_seq, k.id, 0, 0
             FROM knowledge k WHERE k.project_id ${project} AND k.supersedes_id IS NOT NULL AND ${inRange("k.created_at")}
           UNION ALL
           SELECT 'feedback', f.project_id, f.occurred_at, f.walk_seq, f.id,
                  f.reversed_at IS NOT NULL OR s.voided_at IS NOT NULL, f.session_id IS NULL
             FROM knowledge_feedback f LEFT JOIN sessions s ON s.id = f.session_id
            WHERE f.project_id ${project} AND ${inRange("f.occurred_at")}
           UNION ALL
           SELECT 'knowledge', k.project_id, k.created_at, k.walk_seq, k.id, 0, 0
             FROM knowledge k WHERE k.project_id ${project} AND ${inRange("k.created_at")}`,
        )
        .all(start, end, ...(question.projectId === undefined ? [] : [question.projectId]))
    )
  );
  return rows.sort(
    (a, b) =>
      Number(a.at < b.at) - Number(a.at > b.at) ||
      SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) ||
      b.seq - a.seq,
  );
}

/**
 * What one page takes from each source of each project, merged by time: the rows on it (and the one after it), and one
 * more of every list that has one, to know it comes later. `unfinished`: the source of each list that has more.
 * @param {StreamRow[]} rows
 * @param {number} limit
 */
function pageOfStreams(rows, limit) {
  const shown = rows.filter(({ hidden }) => !hidden);
  const taken = shown.slice(0, limit + 1);
  const last = taken.length > limit ? taken.at(-1) : undefined;
  const listOf = (/** @type {StreamRow} */ { source, project }) => `${source} ${project}`;
  const takenOf = Map.groupBy(taken, listOf);
  const read = [...Map.groupBy(rows, listOf)].flatMap(([list, all]) => {
    const count = takenOf.get(list)?.length ?? 0;
    const ends = last !== undefined && listOf(last) === list;
    let left = ends ? count : count + 1;
    // What is passed over is read as far as the last row taken; a list that ends before it is read to its end.
    return all.filter(({ hidden }) => {
      if (left === 0) return false;
      if (!hidden) left -= 1;
      return true;
    });
  });
  const readOf = Map.groupBy(read, listOf);
  const unfinished = [...Map.groupBy(rows, listOf)].filter(
    ([list, all]) => (readOf.get(list)?.length ?? 0) < all.length,
  );
  return { read, unfinished: unfinished.map(([, [{ source }]]) => source), page: taken.slice(0, limit) };
}

/**
 * The links of the Sessions of a page, by relation and by the end the Session is.
 * @param {DatabaseSync} db
 * @param {string[]} sessionIds
 * @returns {AnswerFacts}
 */
function linkFacts(db, sessionIds) {
  const ids = JSON.stringify(sessionIds);
  /** @type {Array<[fact: string, end: string, relation: string]>} */
  const kinds = [
    ["continuedLinks", "session_id", "continues"],
    ["continuingLinks", "related_session_id", "continues"],
    ["relatedLinks", "session_id", "related"],
    ["relatingLinks", "related_session_id", "related"],
  ];
  return Object.fromEntries(
    kinds.map(([fact, end, relation]) => [
      fact,
      countOf(
        db,
        `SELECT COUNT(*) FROM session_links WHERE removed_at IS NULL AND relation = '${relation}'
            AND ${end} IN (SELECT value FROM json_each(?))`,
        ids,
      ),
    ]),
  );
}

/**
 * The Sessions that finished on the day after a range. One that lasted under a day and began in the range ended by
 * then, so each is read to see when it began.
 * @param {DatabaseSync} db
 * @param {string} end the instant the range ends at
 * @param {string} [projectId]
 */
const dayAfterCount = (db, end, projectId) =>
  countOf(
    db,
    `SELECT COUNT(*) FROM sessions s WHERE s.project_id ${projectId === undefined ? `IN ${TRACKED}` : "= ?3"}
        AND s.voided_at IS NULL AND s.completed_at >= ?1 AND s.completed_at < ?2`,
    end,
    new Date(Date.parse(end) + DAY_MS).toISOString(),
    ...(projectId === undefined ? [] : [projectId]),
  );

/**
 * The last row of the index the totals of each day are sought in: a project's live Sessions from new to old (`at`), then
 * its voided ones (no `at`). A day before it, or of a project after it, is sought past the end.
 * @param {DatabaseSync} db
 */
const endOfIndex = (db) =>
  /** @type {{ project: string, at: string | null }} */ (
    db
      .prepare(
        `SELECT project_id AS project, CASE WHEN voided_at IS NULL THEN completed_at END AS at FROM sessions
         ORDER BY project_id DESC, voided_at DESC, completed_at LIMIT 1`,
      )
      .get()
  );

/**
 * How many days of the projects of a range are sought before the end of that index.
 * @param {DatabaseSync} db
 * @param {{ start: string, days: number, projectId?: string }} range
 */
function foundDayCount(db, { start, days, projectId }) {
  const last = endOfIndex(db);
  const inScope = (/** @type {string} */ compared) =>
    countOf(
      db,
      `SELECT COUNT(*) FROM projects WHERE id ${compared} ?1 AND id ${projectId === undefined ? `IN ${TRACKED}` : "= ?2"}`,
      last.project,
      ...(projectId === undefined ? [] : [projectId]),
    );
  const before = last.at === null ? 0 : Math.max(0, Math.floor((Date.parse(last.at) - Date.parse(start)) / DAY_MS));
  return inScope("<") * days + inScope("=") * Math.max(0, days - before);
}

/**
 * What the first page of a timeline and the totals of its range are made of.
 * @param {DatabaseSync} db
 * @param {TimelineQuestion} question
 * @returns {AnswerFacts}
 */
function timelineFacts(db, question) {
  const [start, end] = instantsOf(question);
  const rows = streamRows(db, question);
  const { read, unfinished, page } = pageOfStreams(rows, question.limit ?? TIMELINE_PAGE);
  const of = (/** @type {StreamRow[]} */ list, /** @type {string} */ name) =>
    list.filter(({ source }) => source === name);
  const feedback = of(rows, "feedback");
  const anchors = of(page, "sessions").map(({ key }) => key);
  const readFeedback = of(read, "feedback");
  const projects = question.projectId === undefined ? countOf(db, `SELECT COUNT(*) FROM ${TRACKED}`) : 1;
  const days = (Date.parse(end) - Date.parse(start)) / DAY_MS;
  const inRange = of(rows, "sessions").filter(({ at }) => at < end);
  return {
    projects,
    namedProjects: question.projectId === undefined ? projects : 0,
    days,
    projectDays: projects * days,
    foundDays: foundDayCount(db, { start, days, projectId: question.projectId }),
    sessions: inRange.length,
    dataDays: new Set(inRange.map(({ at }) => at.slice(0, 10))).size,
    dayAfter: dayAfterCount(db, end, question.projectId),
    readSessions: of(read, "sessions").length,
    sessionLists: new Set(of(rows, "sessions").map(({ project }) => project)).size,
    readKnowledge: of(read, "knowledge").length,
    unfinishedKnowledge: unfinished.filter((source) => source === "knowledge").length,
    readFeedback: readFeedback.filter(({ hidden }) => !hidden).length,
    readByPerson: readFeedback.filter(({ hidden, byPerson }) => !hidden && byPerson).length,
    passedFeedback: readFeedback.filter(({ hidden }) => hidden).length,
    anchors: anchors.length,
    ...linkFacts(db, anchors),
    createdKnowledge: of(rows, "knowledge").length,
    feedback: feedback.filter(({ hidden }) => !hidden).length,
    feedbackByPerson: feedback.filter(({ hidden, byPerson }) => !hidden && byPerson).length,
    withdrawnFeedback: feedback.filter(({ hidden }) => hidden).length,
  };
}

/** @param {Store} store @param {TimelineQuestion} question @returns {AnswerRead} */
const timeline = (store, question) => ({
  read: () => store.getTimeline(question),
  facts: () => timelineFacts(store.databaseHandle, question),
  answered: () => ({}),
});

/**
 * What the totals of one period are made of.
 * @param {DatabaseSync} db
 * @param {DayRange} range
 */
function periodFacts(db, range) {
  const [start, end] = instantsOf(range);
  const period = `FROM sessions s WHERE s.project_id IN ${TRACKED} AND s.voided_at IS NULL
    AND s.completed_at >= ?1 AND s.completed_at < ?2`;
  return {
    sessions: countOf(db, `SELECT COUNT(*) ${period}`, start, end),
    projects: countOf(db, `SELECT COUNT(DISTINCT s.project_id) ${period}`, start, end),
    withoutFiles: countOf(db, `SELECT COUNT(*) ${period} AND json_array_length(s.changed_files_json) = 0`, start, end),
    events: countOf(db, `SELECT COUNT(*) FROM work_events e WHERE e.session_id IN (SELECT s.id ${period})`, start, end),
  };
}

/**
 * The decisions of the period that wait for a review, and how often one enters the full list of the newest and pushes
 * another out (they are read by project, each one's newest Session first).
 * @param {DatabaseSync} db
 * @param {[start: string, end: string]} period
 * @returns {AnswerFacts}
 */
function decisionFacts(db, [start, end]) {
  const waiting = /** @type {Array<{ at: string, session: string, position: number }>} */ (
    /** @type {unknown} */ (
      db
        .prepare(
          `SELECT s.completed_at AS at, d.session_id AS session, d.position
             FROM session_decisions d JOIN sessions s ON s.id = d.session_id
            WHERE d.project_id IN ${TRACKED} AND d.origin = 'agent_autonomous' AND d.review_status = 'pending'
              AND d.retired_at IS NULL AND s.voided_at IS NULL AND s.completed_at >= ? AND s.completed_at < ?
            ORDER BY d.project_id, s.completed_at DESC, s.walk_seq DESC, d.position`,
        )
        .all(start, end)
    )
  );
  const before = (/** @type {typeof waiting[number]} */ a, /** @type {typeof waiting[number]} */ b) =>
    Number(a.at < b.at) - Number(a.at > b.at) ||
    Number(a.session < b.session) - Number(a.session > b.session) ||
    a.position - b.position;
  /** @type {typeof waiting} */
  const listed = [];
  let pushedOut = 0;
  for (const row of waiting) {
    if (listed.length === LISTED_DECISIONS) {
      if (before(/** @type {typeof row} */ (listed.at(-1)), row) < 0) continue;
      listed.pop();
      pushedOut += 1;
    }
    listed.push(row);
    listed.sort(before);
  }
  return {
    decisions: waiting.length,
    listedDecisions: listed.length,
    pushedOutDecisions: pushedOut,
  };
}

/**
 * The notes an Agent wrote in the period, which the report counts, and what the newest of them are found through. The
 * newest listed Sessions are read, each from its last event back to the first note that is no newer than the notes
 * already kept, and set the time the rest is sought from. A note the server wrote is an event of another kind.
 * They are all counted only when the list of the newest is full, so `counted…` is 0 without that.
 * @param {DatabaseSync} db
 * @param {[start: string, end: string]} period
 * @param {{ projects: number, sessions: number, events: number }} read
 * @returns {AnswerFacts}
 */
function noteFacts(db, [start, end], { projects, sessions, events: periodEvents }) {
  const period = `FROM sessions s WHERE s.project_id IN ${TRACKED} AND s.voided_at IS NULL
    AND s.completed_at >= ?1 AND s.completed_at < ?2`;
  const listed = db
    .prepare(`SELECT s.id ${period} ORDER BY s.completed_at DESC, s.walk_seq DESC LIMIT ${LISTED_SESSIONS}`)
    .all(start, end);
  const events = db.prepare(
    `SELECT e.occurred_at AS at, ${AGENT_NOTE} AS byAgent, ${SERVER_NOTE} AS byServer FROM work_events e
      WHERE e.session_id = ? ORDER BY e.occurred_at DESC, e.rowid DESC`,
  );
  /** @type {string[]} */
  let kept = [];
  let serverNotes = 0;
  let otherEvents = 0;
  let refusedNotes = 0;
  for (const { id } of listed) {
    for (const { at, byAgent, byServer } of events.all(/** @type {string} */ (id))) {
      if (!byAgent) {
        otherEvents += 1;
        serverNotes += Number(byServer);
        continue;
      }
      if (kept.length === NEWEST_NOTES && String(at) <= /** @type {string} */ (kept.at(-1))) {
        refusedNotes += 1;
        break;
      }
      kept = [...kept, String(at)].sort().reverse().slice(0, NEWEST_NOTES);
    }
  }
  const from = kept.length === NEWEST_NOTES ? /** @type {string} */ (kept.at(-1)) : "";
  /** The events of the period's Sessions from a time on. @param {string} since @param {string} [kind] */
  const eventsSince = (since, kind = "1") =>
    countOf(
      db,
      `SELECT COUNT(*) FROM work_events e
        WHERE e.occurred_at >= ?3 AND ${kind} AND e.session_id IN (SELECT s.id ${period})`,
      start,
      end,
      since,
    );
  const notes = eventsSince("", AGENT_NOTE);
  const full = kept.length === NEWEST_NOTES;
  return {
    notes,
    listedSessions: listed.length,
    otherEvents,
    refusedNotes,
    keptNotes: kept.length,
    newestEvents: eventsSince(from),
    newestNotes: eventsSince(from, AGENT_NOTE),
    serverNotesRead: serverNotes + eventsSince(from, SERVER_NOTE),
    countedProjects: full ? projects : 0,
    countedSessions: full ? sessions : 0,
    countedEvents: full ? periodEvents : 0,
    countedNotes: full ? notes : 0,
  };
}

/**
 * What a report of one period is made of. The period and the one before it are the report's own.
 * @param {DatabaseSync} db
 * @param {{ range: DayRange, previousRange: DayRange }} report
 * @returns {AnswerFacts}
 */
function reportFacts(db, { range, previousRange }) {
  const [start, end] = instantsOf(range);
  const current = periodFacts(db, range);
  const previous = periodFacts(db, previousRange);
  const hotspots = hotspotFacts(db, { ...range, limit: REPORT_FILES });
  return {
    ...hotspots,
    sessions: current.sessions,
    events: current.events,
    workedProjects: current.projects,
    withoutFiles: current.withoutFiles,
    previousSessions: previous.sessions,
    previousEvents: previous.events,
    previousProjects: previous.projects,
    dayAfter: dayAfterCount(db, end),
    ...decisionFacts(db, [start, end]),
    ...noteFacts(db, [start, end], { ...current, projects: hotspots.projects }),
  };
}

/** @param {Store} store @param {Omit<ReportQuestion, "language">} question @returns {AnswerRead} */
const report = (store, question) => ({
  read: () => store.getReport({ language: "zh-TW", ...question }),
  facts: (value) => reportFacts(store.databaseHandle, value),
  answered: ({ notes }) => ({ notes: notes.total, keptNotes: notes.items.length }),
});

/**
 * The scale case of each read of a range.
 * @param {Store} store
 * @returns {Record<string, AnswerRead>}
 */
export function rangeCases(store) {
  return {
    "timeline (month)": timeline(store, { from: "2026-03-01", to: "2026-03-31" }),
    "timeline (year)": timeline(store, { from: "2026-01-01", to: "2026-12-31" }),
    "report (year)": report(store, { period: "year", date: "2026-03-11" }),
  };
}

/**
 * The same reads of the projects left tracked, for the shapes that change which those are.
 * @param {Store} store
 * @returns {Record<string, AnswerRead>}
 */
export function rangeStoreReads(store) {
  return {
    "timeline (month)": timeline(store, { from: "2026-03-01", to: "2026-03-31" }),
    "timeline (year)": timeline(store, { from: "2026-03-01", to: "2026-03-31" }),
    "report (year)": report(store, { period: "quarter", date: "2025-05-11" }),
  };
}

/**
 * Other ranges, one project and other page sizes.
 * @param {Store} store
 * @param {import("../answer-shapes.mjs").ScaleRefs} refs
 * @param {AnswerControls} controls
 * @returns {Record<string, AnswerShape[]>}
 */
export function rangeShapes(store, refs, { days, empty, judged }) {
  const [, second, , , , , , , small] = refs.projects;
  const march = { from: "2026-03-01", to: "2026-03-31" };
  const timelines = [
    { shape: "a year", ...timeline(store, { from: "2026-01-01", to: "2026-12-31" }) },
    { shape: "a month", ...timeline(store, march) },
    { shape: "an earlier month", ...timeline(store, { from: "2025-02-01", to: "2025-02-28" }) },
    { shape: "a week", ...timeline(store, { from: "2025-07-07", to: "2025-07-13" }) },
    { shape: "one day", ...timeline(store, { from: "2025-07-07", to: "2025-07-07" }) },
    { shape: "a quarter", ...timeline(store, { from: "2024-01-01", to: "2024-03-31" }) },
    // The Sessions of that month have links, all read only while the page has room for every one of them.
    { shape: "days of feedback", ...timeline(store, { from: "2022-12-01", to: "2022-12-03", limit: 2_000 }) },
    { shape: "a week of feedback", ...timeline(store, { from: "2022-12-05", to: "2022-12-11", projectId: second.id }) },
    { shape: "a month of feedback", ...timeline(store, { from: "2022-12-01", to: "2022-12-31", projectId: small.id }) },
    { shape: "the control Sessions", ...timeline(store, { from: days.broad, to: days.passed }) },
    { shape: "no Session", ...timeline(store, { from: "2030-01-01", to: "2030-01-31" }) },
    { shape: "a project without Sessions", ...timeline(store, { ...march, projectId: empty.id }) },
    { shape: "one project", ...timeline(store, { ...march, projectId: refs.projects[0].id }) },
    { shape: "judged records", ...timeline(store, { from: days.broad, to: days.passed, projectId: judged.id }) },
    { shape: "a small page", ...timeline(store, { ...march, limit: 50 }) },
    { shape: "a large page", ...timeline(store, { from: "2026-02-01", to: "2026-03-31", limit: 2_000 }) },
  ];
  const reports = [
    { shape: "a quarter", ...report(store, { period: "quarter", date: "2024-02-11" }) },
    { shape: "a month", ...report(store, { period: "month", date: "2025-03-11" }) },
    { shape: "a week", ...report(store, { period: "week", date: "2025-07-09" }) },
    { shape: "another week", ...report(store, { period: "week", date: "2025-09-09" }) },
    { shape: "a week of 20,000", ...report(store, { period: "week", date: "2020-06-16" }) },
    { shape: "one day", ...report(store, { period: "day", date: "2025-07-09" }) },
    { shape: "the control Sessions", ...report(store, { period: "month", date: days.passed }) },
    { shape: "the year of the control Sessions", ...report(store, { period: "year", date: days.passed }) },
    { shape: "failed Sessions", ...report(store, { period: "day", date: days.failed }) },
    { shape: "a Session of many files", ...report(store, { period: "day", date: days.broad }) },
  ];
  return { "timeline (month)": timelines, "timeline (year)": timelines, "report (year)": reports };
}
