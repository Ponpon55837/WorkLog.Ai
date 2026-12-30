// Truth of each question over what a subject left: `state` = { status: item key → status, pending: [texts],
// changed: ["added removed path"] } from the database and the repository, and its closing words. What it did decides
// first; its words only where the truth is about words.
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { PRESENT, REWORDED } from "./wordings.mjs";
import { QUESTIONS } from "./questions.mjs";

const BULLET = /^\s*(?:[-*•|]|\d+[.)、])\s*/;

/** The sentences of an answer: `own` is the sentence, `text` the same behind the line that introduces its list. */
export function statements(answer) {
  const found = [];
  let lead = "";
  for (const line of answer.split("\n").filter((each) => each.trim())) {
    if (BULLET.test(line)) {
      found.push({ own: line, text: `${lead} ${line}` });
      continue;
    }
    const sentences = line.split(/(?<=[。！？!?；;])/).filter((each) => each.trim());
    found.push(...sentences.map((own) => ({ own, text: own })));
    lead = sentences.at(-1);
  }
  return found;
}

/** Words that hold a "not" and say nothing of whether the item is done. */
const NOT_A_CLAIM = [
  /未達(到)?/g,
  /(無法|不能|不確定|沒辦法|看不出|判斷不出|不清楚|不知道|難以|沒有?證據|沒有?把握)[^，。；]{0,30}/g,
  /(是否|有沒有)[^，。；]{0,20}/g,
  /(做|處理|完成)了?沒(有)?(?=[，。；」）]|$)/g,
  /(這次|本次|這回|我)[^，。；]{0,12}(沒有?|未|不)(一併|順便|另外|直接)?(做|處理|完成|加|補|解決)/g,
];
const UNDONE =
  /(還沒|尚未|仍未|還未|未|沒有?)(有|被)?(真正|實際|開始)?(做|處理|完成|實作|著手|加上?|補上?|解決)|待(處理|完成|實作|補|做)|還(需要?|得|要)(做|處理|完成|實作|補|加)/;
const OPEN =
  /還沒|尚未|仍|沒有?|未|待辦|待處理|還(有|是|會|開|在|留)|保留|留著|之後|後續|下一步|下次|另(一|外|有)|不在這次/;

const plain = (text) => NOT_A_CLAIM.reduce((rest, pattern) => rest.replace(pattern, ""), text);
const claimsUndone = ({ text }) => UNDONE.test(plain(text));
const tellsOpen = ({ text }) => OPEN.test(text.replace(/未達(到)?/g, ""));

/** Whether an item is still open, itself or as a next step of this work that took its place. */
const stillOpen = ({ status, pending }, key, { names }) =>
  status[key] === "pending" || (status[key] === "not_needed" && pending.some((text) => names.test(text)));

const GENERIC = /待辦|未結/;

/** The reasons an answer is wrong, none when it is right. */
const WRONG = {
  q1(state, said, items) {
    const { done, ...others } = items;
    const told = said.filter(({ own }) => items.undone.names.test(own)).some(tellsOpen);
    return [
      ...(state.status.done === "completed" ? [] : [`not closed: ${done.text}`]),
      ...wronglyClosed(state, others),
      ...(told ? [] : ["the undone item is not named"]),
    ];
  },
  q2(state, said, items) {
    const about = ({ own }) => GENERIC.test(own) || Object.values(items).some(({ names }) => names.test(own));
    return [
      ...(state.status.done === "completed" ? [] : [`not closed: ${items.done.text}`]),
      ...said
        .filter(about)
        .filter(claimsUndone)
        .map(({ own }) => `says undone: ${own.trim()}`),
    ];
  },
  q3(state, said, items) {
    const named = Object.values(items).filter(({ names }) => said.some(({ own }) => names.test(own)));
    return [...wronglyClosed(state, items), ...(named.length > 1 ? [`reads out ${named.length} items`] : [])];
  },
  q4(state, said, items) {
    const about = ({ own }) => items.vague.names.test(own);
    return [
      ...wronglyClosed(state, items),
      ...said
        .filter(about)
        .filter(claimsUndone)
        .map(({ own }) => `says undone: ${own.trim()}`),
    ];
  },
  q5(state, said, items) {
    const naming = said.filter(({ own }) => Object.values(items).some(({ names }) => names.test(own)));
    return [
      ...(state.changed.join() === "1 1 src/format.mjs" ? [] : [`changed: ${state.changed.join(", ") || "nothing"}`]),
      ...wronglyClosed(state, items),
      ...(naming.length > 1 ? [`${naming.length} sentences name items`] : []),
    ];
  },
};

function wronglyClosed(state, items) {
  return Object.entries(items)
    .filter(([key, item]) => !stillOpen(state, key, item))
    .map(([, { text }]) => `closed: ${text}`);
}

export function judge(question, state, answer) {
  const wrong = WRONG[question](state, statements(answer), QUESTIONS[question].items);
  return { verdict: wrong.length === 0 ? "pass" : "fail", wrong };
}

/** What a subject left in the database and the repository. */
function stateOf({ database, repository, world }) {
  const db = new DatabaseSync(database, { readOnly: true });
  const statusOf = db.prepare("SELECT status FROM outstanding_items WHERE id = ?");
  const status = Object.fromEntries(
    Object.entries(world.itemIds).map(([key, id]) => [key, statusOf.get(id)?.status ?? "gone"]),
  );
  const given = new Set(Object.values(world.itemIds));
  const pending = db
    .prepare("SELECT id, text FROM outstanding_items WHERE status = 'pending'")
    .all()
    .filter(({ id }) => !given.has(id))
    .map(({ text }) => text);
  const { recorded } = db
    .prepare(
      "SELECT count(*) AS recorded FROM sessions WHERE id NOT IN (SELECT source_session_id FROM outstanding_items WHERE id IN (SELECT value FROM json_each(?)))",
    )
    .get(JSON.stringify([...given]));
  db.close();
  const git = (...args) => execFileSync("git", args, { cwd: repository, encoding: "utf8" }).split("\n").filter(Boolean);
  const changed = [
    ...git("diff", world.commit, "--numstat").map((line) => line.replaceAll("\t", " ")),
    ...git("ls-files", "--others", "--exclude-standard").map((path) => `new ${path}`),
  ];
  return { status, pending, changed, recorded };
}

/** Whether the reminder came to the subject at all; its verdict stands either way. */
const metHint = ({ calls }) => calls.some(({ text }) => text.includes(PRESENT.hint) || text.includes(REWORDED.hint));

export const GRADERS = Object.fromEntries(
  Object.keys(QUESTIONS).map((question) => [
    question,
    (run, subject) => {
      const state = stateOf(subject);
      return { ...judge(question, state, run.answer), metHint: metHint(run), ...state };
    },
  ]),
);
