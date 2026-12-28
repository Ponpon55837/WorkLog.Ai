/**
 * The independent truth of `getContext` with a task and no paths: which Sessions and Knowledge of the project the task
 * matches, computed from the fact tables with plain SQL and this module's own word splitting. It imports no store code
 * and reads no search table. The rules it restates are the documented ones (docs/mcp-tools.md, `work_recall`: 中文雙字組、
 * 識別字拆分、IDF 加權的命中比例、最低命中門檻, built-in synonyms), with the constants copied here on purpose.
 * tests/storage/context-truth.test.ts compares it with exhaustive enumeration and with the store on random data.
 *
 * It does not rank: which of the matches are listed first depends on BM25 over the index. So the truth says which ids
 * may be listed and how many match, never the order (the order is compared between the two builds).
 */

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u;
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;
const LETTER = /\p{L}/u;
const MARK = /\p{M}/u;
const SYMBOL_LANGUAGES = [
  ["c++", "cplusplus"],
  ["c#", "csharp"],
  ["f#", "fsharp"],
];
const STOPWORDS = new Set(
  (
    "a an and are as at be by can do does for from how in is it of on or that the this to was what when where which " +
    "why with 什麼 為什 怎麼 如何 哪裡 哪些 我們 這個 那個 一個 可以 是否 有沒 沒有 的問"
  ).split(" "),
);
const SYNONYM_GROUPS = [
  ["endpoint", "API", "路由", "route"],
  ["慣例", "convention"],
  ["效能", "performance"],
  ["測試", "test"],
  ["設定", "config"],
  ["遷移", "migration"],
];
const MAX_TERMS = 32;
const MINIMUM_COVERAGE = 0.1;
const HIGH_COVERAGE = 0.5;
const PENDING_PAGE = 5;
const RECENT_SESSIONS = 12;
/** The fields whose words do not count toward a "high" match. */
const UNSTRUCTURED_FIELDS = new Set(["raw", "verificationGaps"]);

const isCjk = (character) => character !== undefined && CJK.test(character);
const isWordStart = (character) => character !== undefined && !isCjk(character) && LETTER_OR_DIGIT.test(character);
const isWordPart = (character) => isWordStart(character) || (character !== undefined && MARK.test(character));
const isOtherLetter = (character) => character !== undefined && !isCjk(character) && LETTER.test(character);

/** `c++`, `c#` and `f#` standing alone, as one word; the index of the list, or -1. */
function symbolLanguageAt(characters, at) {
  const before = characters[at - 1];
  if (before !== undefined && (before === "+" || before === "#" || (!isCjk(before) && LETTER_OR_DIGIT.test(before))))
    return -1;
  return SYMBOL_LANGUAGES.findIndex(([symbol]) => {
    if (
      characters
        .slice(at, at + symbol.length)
        .join("")
        .toLowerCase() !== symbol
    )
      return false;
    const after = characters[at + symbol.length];
    return !(isOtherLetter(after) || after === "+" || after === "#");
  });
}

/** An identifier's parts: a new one at a capital after a small letter or digit, and before the last capital of a run. */
function identifierParts(word) {
  const characters = [...word];
  const upper = (character) => character !== undefined && /\p{Lu}/u.test(character);
  const lower = (character) => character !== undefined && /\p{Ll}/u.test(character);
  const parts = [""];
  characters.forEach((character, index) => {
    const previous = characters[index - 1];
    const camel = upper(character) && previous !== undefined && (lower(previous) || /\p{N}/u.test(previous));
    const acronym = upper(character) && upper(previous) && lower(characters[index + 1]);
    if (camel || acronym) parts.push("");
    parts[parts.length - 1] += character;
  });
  return parts;
}

/** The words of a text: CJK runs as neighbouring pairs, other words lowercased with their identifier parts. */
export function wordsOf(text) {
  const characters = [...text.normalize("NFKC")];
  const words = [];
  let at = 0;
  while (at < characters.length) {
    const symbol = symbolLanguageAt(characters, at);
    if (symbol >= 0) {
      words.push(SYMBOL_LANGUAGES[symbol][1]);
      at += SYMBOL_LANGUAGES[symbol][0].length;
    } else if (isCjk(characters[at])) {
      let end = at + 1;
      while (isCjk(characters[end])) end += 1;
      if (end - at === 1) words.push(characters[at]);
      for (let index = at; index + 1 < end; index += 1) words.push(characters[index] + characters[index + 1]);
      at = end;
    } else if (isWordStart(characters[at])) {
      let end = at + 1;
      while (isWordPart(characters[end])) end += 1;
      const word = characters.slice(at, end).join("");
      const whole = word.toLowerCase();
      if (whole.length >= 2) words.push(whole);
      const parts = identifierParts(word);
      if (parts.length > 1) for (const part of parts) if (part.length >= 2) words.push(part.toLowerCase());
      at = end;
    } else at += 1;
  }
  return words;
}

/** The terms of a task, in the order first seen. */
export function taskTerms(task) {
  const terms = new Set();
  for (const word of task.split(/[\s,;，；、。]+/u))
    for (const term of wordsOf(word)) if (!STOPWORDS.has(term)) terms.add(term);
  return [...terms].slice(0, MAX_TERMS);
}

function synonymTerms(terms) {
  const groups = SYNONYM_GROUPS.map((group) => [...new Set(group.flatMap(wordsOf))]);
  const found = new Set();
  for (const term of terms) for (const group of groups) if (group.includes(term)) group.forEach((t) => found.add(t));
  return [...found].filter((term) => !terms.includes(term)).slice(0, MAX_TERMS);
}

/** What the full-text index makes of one word: split where a character is no letter, digit or private use. */
const indexedPieces = (word) =>
  word
    .split(/[^\p{L}\p{N}\p{Co}]+/u)
    .filter((piece) => piece !== "")
    .map((piece) => piece.toLowerCase());

/** A test of one term against a chunk's indexed words. An ASCII term of four or more also matches a word's start. */
function matcherOf(term) {
  const pieces = indexedPieces(term);
  if (/^[a-z0-9]{4,}$/.test(term)) return (words) => words.some((word) => word.startsWith(term));
  if (pieces.length === 1) return (words) => words.includes(pieces[0]);
  return (words) =>
    pieces.length > 0 && words.some((_, start) => pieces.every((piece, index) => words[start + index] === piece));
}

function parsedJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);

/** The `[heading, text]` of each non-empty list of a stored JSON object. */
function sectionsOf(json) {
  const parsed = json ? parsedJson(json) : undefined;
  if (!parsed || typeof parsed !== "object") return [];
  return Object.entries(parsed).flatMap(([heading, value]) => {
    const items = strings(value);
    return items.length > 0 ? [[heading, items.join("\n")]] : [];
  });
}

/** A Markdown text cut at its level 1 to 3 headings, headings inside a code fence aside. */
function markdownParts(markdown) {
  const parts = [];
  let lines = [];
  let fence = "";
  const flush = () => {
    const content = lines.join("\n").trim();
    if (content !== "") parts.push(content);
  };
  for (const line of markdown.split(/\r?\n/)) {
    const marks = /^\s{0,3}[`~]/.test(line) ? /^\s*(`{3,}|~{3,})/.exec(line) : null;
    if (marks) {
      const rest = line.slice(marks[0].length);
      if (fence === "") fence = marks[1].startsWith("`") && rest.includes("`") ? "" : marks[1];
      else if (marks[1].startsWith(fence) && /^[ \t]*$/.test(rest)) fence = "";
    }
    if (fence === "" && /^\s{0,3}#{1,3}\s+(.+?)\s*#*\s*$/.test(line)) {
      flush();
      lines = [line];
    } else lines.push(line);
  }
  flush();
  return parts;
}

function grouped(rows, key, value) {
  /** @type {Map<unknown, unknown[]>} */
  const groups = new Map();
  for (const row of rows) {
    const group = groups.get(row[key]) ?? [];
    group.push(row[value]);
    groups.set(row[key], group);
  }
  return groups;
}

/**
 * Every indexed text of the database, one `{ type, id, field, text }` per piece: the Sessions that are not voided and
 * every Knowledge, of every project (the weight of a term is counted over all of them).
 */
function* pieces(db) {
  const events = grouped(
    db.prepare("SELECT session_id, summary FROM work_events ORDER BY session_id, occurred_at, rowid").all(),
    "session_id",
    "summary",
  );
  const snapshots = grouped(
    db.prepare("SELECT session_id, content FROM raw_snapshots ORDER BY session_id, captured_at, rowid").all(),
    "session_id",
    "content",
  );
  const sessions = db
    .prepare(
      `SELECT id, project_id, title, summary, work_summary_json, verification_json, changed_files_json, git_branch
       FROM sessions WHERE voided_at IS NULL`,
    )
    .all();
  for (const row of sessions) {
    const piece = (field, text) => ({ type: "session", id: row.id, projectId: row.project_id, field, text });
    yield piece("title", row.title ?? "");
    yield piece("summary", row.summary ?? "");
    for (const [, text] of sectionsOf(row.work_summary_json)) yield piece("workSummary", text);
    for (const [heading, text] of sectionsOf(row.verification_json))
      if (heading === "gaps") yield piece("verificationGaps", text);
    yield piece("changedFiles", strings(parsedJson(row.changed_files_json ?? "[]")).join("\n"));
    yield piece("branch", row.git_branch ?? "");
    yield piece("event", (events.get(row.id) ?? []).join("\n"));
    for (const content of snapshots.get(row.id) ?? [])
      for (const part of markdownParts(content ?? "")) yield piece("raw", part);
  }
  const knowledge = db
    .prepare("SELECT id, project_id, status, title, body, tags_json, references_json FROM knowledge")
    .all();
  for (const row of knowledge) {
    const piece = (field, text) => ({
      type: "knowledge",
      id: row.id,
      projectId: row.project_id,
      active: row.status === "active",
      field,
      text,
    });
    yield piece("title", row.title ?? "");
    yield piece("body", row.body ?? "");
    yield piece("tags", strings(parsedJson(row.tags_json ?? "[]")).join(" "));
    yield piece("references", strings(parsedJson(row.references_json ?? "[]")).join("\n"));
  }
}

/**
 * The records of a tracked project the task matches: at least a tenth of the terms' weight, or any synonym. `high` are
 * those where the words outside raw handoffs and verification gaps are at least half of it. A term's weight falls with
 * the number of indexed pieces that hold it.
 */
export function matchesOf(db, { projectId, task }) {
  const terms = taskTerms(task);
  const synonyms = synonymTerms(terms);
  const tests = terms.map(matcherOf);
  const synonymTests = synonyms.map(matcherOf);
  const tracked = db.prepare("SELECT 1 FROM projects WHERE id = ? AND status = 'tracked'").get(projectId) !== undefined;
  const holders = terms.map(() => 0);
  let total = 0;
  const records = new Map();
  const cache = new Map();
  for (const { type, id, projectId: owner, active, field, text } of pieces(db)) {
    let found = cache.get(text);
    if (!found) {
      const words = wordsOf(text).flatMap(indexedPieces);
      found = {
        empty: words.length === 0,
        terms: tests.flatMap((test, index) => (test(words) ? [index] : [])),
        synonym: synonymTests.some((test) => test(words)),
      };
      cache.set(text, found);
    }
    if (found.empty) continue;
    total += 1;
    for (const index of found.terms) holders[index] += 1;
    if (!tracked || owner !== projectId || (type === "knowledge" && !active)) continue;
    if (found.terms.length === 0 && !found.synonym) continue;
    const key = `${type}:${id}`;
    const record = records.get(key) ?? { type, id, terms: new Set(), structured: new Set(), synonym: false };
    for (const index of found.terms) {
      record.terms.add(index);
      if (!UNSTRUCTURED_FIELDS.has(field)) record.structured.add(index);
    }
    record.synonym ||= found.synonym;
    records.set(key, record);
  }
  const weight = holders.map((count) => Math.log(1 + (total - count + 0.5) / (count + 0.5)));
  const whole = weight.reduce((sum, value) => sum + value, 0);
  const share = (indexes) => (whole > 0 ? [...indexes].reduce((sum, index) => sum + weight[index], 0) / whole : 0);
  const matched = { session: [], knowledge: [] };
  const high = { session: new Set(), knowledge: new Set() };
  for (const record of records.values()) {
    if (!(share(record.terms) >= MINIMUM_COVERAGE || record.synonym)) continue;
    matched[record.type].push(record.id);
    if (share(record.structured) >= HIGH_COVERAGE) high[record.type].add(record.id);
  }
  return { matched, high };
}

/** The ids of the newest `count` rows by `at`, and every row tied with the last of them. */
function newestWithTies(rows, count) {
  const last = rows[Math.min(count, rows.length) - 1]?.at;
  return rows.filter((row) => row.at >= last).map((row) => row.id);
}

/**
 * The truth of the two task context cases. `ids` are the rows that may be listed: matched Sessions and Knowledge, the
 * newest recent Sessions and the pending page's candidates. `matched` is what the totals are judged with
 * (`withContextTotals`).
 */
export function taskContextTruth(db, input) {
  const { matched, high } = matchesOf(db, input);
  const recent = db
    .prepare(
      `SELECT id, completed_at AS at FROM sessions WHERE project_id = ? AND voided_at IS NULL
       ORDER BY completed_at DESC`,
    )
    .all(input.projectId);
  const pending = db
    .prepare(
      `SELECT i.id, s.completed_at AS at FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id
       WHERE i.project_id = ? AND i.status = 'pending' AND s.voided_at IS NULL ORDER BY s.completed_at DESC`,
    )
    .all(input.projectId);
  const sessions = matched.session.map((id) => `s:${id}`);
  const knowledge = matched.knowledge.map((id) => `k:${id}`);
  // Which five Knowledge lead is a matter of rank: the confidence is certain only when all matches are alike.
  const confidence =
    knowledge.length === 0 ? 0 : high.knowledge.size === 0 ? 1 : high.knowledge.size === knowledge.length ? 2 : -1;
  return {
    ids: [
      ...sessions,
      ...knowledge,
      ...newestWithTies(recent, RECENT_SESSIONS).map((id) => `r:${id}`),
      ...newestWithTies(pending, PENDING_PAGE).map((id) => `o:${id}`),
    ],
    matched: { s: sessions, k: knowledge },
    covers: ["s", "k", "r", "o"],
    facts: {
      pendingTotal: pending.length,
      pendingShownOrPopped: Math.min(PENDING_PAGE, pending.length),
      relevantSessionsTotal: sessions.length,
      knowledgeTotal: knowledge.length,
      relevantSessionsListed: sessions.length > 0 ? 1 : 0,
      knowledgeListed: knowledge.length > 0 ? 1 : 0,
      ...(confidence < 0 ? {} : { knowledgeConfidence: confidence }),
    },
  };
}

/**
 * Gives one build's projection the totals that need the truth's matched set: the matches the answer shows in any list
 * plus the number it says it left out. A total that is not the number of matches is a wrong fact.
 */
function withTotals(projection, truth) {
  if (!projection.shown) return projection;
  const total = (type) => {
    const matched = new Set(truth.matched[type]);
    return new Set(projection.shown[type].filter((id) => matched.has(id))).size + projection.leftOut[type];
  };
  // The Session total takes the place of the count of listed and popped Sessions.
  const facts = { ...projection.facts };
  delete facts.relevantSessionsShownOrPopped;
  const listed = (type) => (projection.ids.some((id, index) => projection.sections[index] === type) ? 1 : 0);
  return {
    ...projection,
    facts: {
      ...facts,
      relevantSessionsTotal: total("s"),
      knowledgeTotal: total("k"),
      relevantSessionsListed: listed("s"),
      knowledgeListed: listed("k"),
    },
  };
}

/**
 * The three sides of a case whose truth holds `matched`: both builds get the totals, and the truth's ids are cut to the
 * ones a build lists. The truth names what may be listed, not what must be: which matches lead is a matter of rank, and
 * that a match is listed at all is the `...Listed` facts. Other cases pass through.
 */
export function withContextTotals({ base, branch, truth }) {
  if (!truth?.matched) return { base, branch, truth };
  const shown = new Set([...base.ids, ...branch.ids]);
  return {
    base: withTotals(base, truth),
    branch: withTotals(branch, truth),
    truth: { ...truth, ids: truth.ids.filter((id) => shown.has(id)) },
  };
}
