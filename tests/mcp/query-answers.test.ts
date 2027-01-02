import { expect, it } from "vitest";
import {
  knowledgeAnswer,
  recallAnswer,
  searchAnswer,
  sessionsAnswer,
  UNSAID,
} from "../../apps/mcp/src/query-answers.js";
import type {
  AgentKnowledgeQueryResult,
  ProjectRecord,
  RecallResult,
  SearchQueryResult,
  SessionCursorListResult,
} from "../../packages/core/src/index.js";

const zone = { timeZone: "Asia/Taipei" };
const completeness = { state: "complete" } as const;
const scored = {
  termHits: [{ term: "zebra", hits: 1 }],
  termHitsTruncated: true,
  omitted: [{ section: "sessions", count: 1 }],
} as unknown as Pick<Required<RecallResult>, "termHits" | "termHitsTruncated" | "omitted">;
const project = { id: "p", name: "Synthetic Orchard", rootPath: "/synthetic" } as ProjectRecord;

// Each result with every field it may have: the types hold these to the results, so a new field is filled here too.
const sessions: Required<SessionCursorListResult> = {
  outcome: "sessions",
  project,
  items: [],
  createdKnowledge: { s: 1 },
  completeness,
  total: 1,
  ...zone,
  warnings: ["Synthetic."],
  searchSkippedRecords: 1,
  unreadableSessions: { searchedText: 1 },
};
const knowledge: Required<AgentKnowledgeQueryResult> = {
  outcome: "knowledge",
  project,
  projects: [project],
  items: [],
  completeness,
  total: 1,
  warnings: ["Synthetic."],
  searchSkippedRecords: 1,
  match: "strict",
  relaxedMatches: [],
  otherStatusMatches: { archived: 1 },
  otherStatusFullMatches: { archived: 1 },
  effectiveQuery: "zebra",
  queryTruncated: true,
  termHits: scored.termHits,
  termHitsTruncated: true,
  hint: "Synthetic.",
};
const recall: Required<RecallResult> = {
  outcome: "recall",
  project,
  ...zone,
  hits: [],
  confidence: "high",
  knowledgeConfidence: "high",
  ...scored,
  completeness,
};
const search: Required<SearchQueryResult> = {
  outcome: "search",
  ...zone,
  hits: [],
  confidence: "high",
  ...scored,
  completeness,
};

it.each<[name: keyof typeof UNSAID, result: object, answer: object]>([
  ["work_list_sessions", sessions, sessionsAnswer(sessions)],
  ["work_search_knowledge", knowledge, knowledgeAnswer(knowledge, false)],
  ["work_recall", recall, recallAnswer(recall, new Map(), true)],
  ["work_recall", recall, recallAnswer(recall, new Map(), false)],
  ["work_search", search, searchAnswer(search, "zebra", true)],
])("%s says every field its result has, or names it as left out", (name, result, answer) => {
  const unsaid: readonly string[] = UNSAID[name];
  expect(Object.keys(result).filter((field) => !(field in answer) && !unsaid.includes(field))).toEqual([]);
  expect(unsaid.filter((field) => field in answer)).toEqual([]);
});

it("names the zone of a search's dates only when it had dates", () => {
  const { timeZone: _recall, ...undated } = recall;
  const { timeZone: _search, ...undatedSearch } = search;
  const answers = (from: RecallResult, found: SearchQueryResult) => [
    recallAnswer(from, new Map(), true),
    recallAnswer(from, new Map(), false),
    searchAnswer(found, "zebra", true),
    searchAnswer(found, "zebra", false),
  ];
  for (const answer of answers(recall, search)) expect(answer).toMatchObject(zone);
  for (const answer of answers(undated, undatedSearch)) expect(answer).not.toHaveProperty("timeZone");
});
