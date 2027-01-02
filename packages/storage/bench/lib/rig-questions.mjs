import { TARGET_PATH, TARGETS } from "./scale-targets.mjs";

/** The questions by their id, in the order they are asked. */
export const RIG_QUESTIONS = [
  "rare-list",
  "rare-recall",
  "gaps-list",
  "gaps-recall",
  "fixed-list",
  "fixed-file",
  "growing-list",
  "none-word",
  "none-short",
  "none-path",
  "none-file",
  "walk",
];
const PAGE = 20;
const WALKED_PAGES = 40;
const ABSENT_WORD = "zyxwolframite";
// Shorter than the trigrams of the index, which looks such a word up in another way (session-text-search.ts).
const SHORT_ABSENT_WORD = "qz";
const GROWING_WORD = "billing";

/**
 * What the rig asks of a file, each with the hits it has to find, counted here from the plain rows and not by the
 * store's own search. `grows`: whether the hits follow the size of the file; the others find the same rows at any size.
 * @param {{ store: import("../../src/index.js").WorkIntelligenceStore, project: { id: string, root: string } }} options
 * @returns {{ id: string, name: string, grows: boolean, expected: number, ask: () => number }[]}
 */
export function rigQuestions({ store, project }) {
  const database = store.databaseHandle;
  const visible = "project_id = ? AND voided_at IS NULL";
  const rows = (where, ...values) =>
    Number(
      database.prepare(`SELECT count(*) AS n FROM sessions WHERE ${visible} ${where}`).get(project.id, ...values)?.n,
    );
  const list = (query) => () => {
    const answer = store.listSessionsPage({ projectId: project.id, query, page: 1, pageSize: PAGE });
    return answer.pageInfo.total;
  };
  const recall = (input) => () => {
    const answer = store.recall({ projectRoot: project.root, limit: PAGE, types: ["session"], ...input });
    if (answer.outcome !== "recall") throw new Error(`recall: ${answer.outcome}`);
    return answer.hits.length;
  };
  const history = (path) => () => {
    const answer = store.getFileHistory({ projectRoot: project.root, paths: [path] });
    if (answer.outcome !== "file_history") throw new Error(`file history: ${answer.outcome}`);
    return answer.files[0]?.totals.sessions ?? 0;
  };
  const walk = () => {
    let found = 0;
    let cursor;
    for (let page = 0; page < WALKED_PAGES; page += 1) {
      const answer = store.listSessionsByCursor({ projectId: project.id }, { limit: PAGE, ...(cursor && { cursor }) });
      if (answer.outcome !== "sessions") throw new Error(`page ${page + 1}: ${answer.outcome}`);
      found += answer.items.length;
      cursor = answer.completeness.nextCursor;
      if (!cursor) break;
    }
    return found;
  };
  const { rareWord, gapsWord, fixedWord } = TARGETS;
  const fixed = (id, name, expected, ask) => ({ id, name, grows: false, expected, ask });
  return [
    fixed("rare-list", "rare word, list", rareWord.sessions, list(rareWord.word)),
    fixed("rare-recall", "rare word, recall", rareWord.sessions, recall({ q: rareWord.word })),
    // The list searches what it shows (packages/storage/src/session-text-predicate.ts), which the gaps are not part of.
    fixed("gaps-list", "word only in verification gaps, list", 0, list(gapsWord.word)),
    fixed("gaps-recall", "word only in verification gaps, recall", gapsWord.sessions, recall({ q: gapsWord.word })),
    fixed("fixed-list", "fixed hits, list", fixedWord.sessions, list(fixedWord.word)),
    fixed("fixed-file", "fixed hits, file history", fixedWord.sessions, history(TARGET_PATH)),
    {
      id: "growing-list",
      name: "growing hits, list",
      grows: true,
      expected: rows("AND title LIKE ?", `%${GROWING_WORD}%`),
      ask: list(GROWING_WORD),
    },
    fixed("none-word", "no hit, word", 0, list(ABSENT_WORD)),
    fixed("none-short", "no hit, two characters", 0, list(SHORT_ABSENT_WORD)),
    fixed("none-path", "no hit, path, recall", 0, recall({ paths: ["src/absent/none.ts"] })),
    fixed("none-file", "no hit, path, file history", 0, history("src/absent/none.ts")),
    {
      id: "walk",
      name: `pages 1 to ${WALKED_PAGES}, in total`,
      grows: rows("") < WALKED_PAGES * PAGE,
      expected: Math.min(WALKED_PAGES * PAGE, rows("")),
      ask: walk,
    },
  ];
}
