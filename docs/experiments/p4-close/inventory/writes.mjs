/*
 * Every statement of the storage package that writes a table an export carries, read from the source (#735):
 * which long texts it can store, by which store methods it is reached, and what keeps those texts within the limits.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import ts from "typescript";
import { MAX_PROJECT_DATA_VALUE_LENGTH, PROJECT_DATA_EXPORT_COLUMNS } from "../../../../packages/core/dist/index.js";
import * as schemas from "../../../../packages/schema/dist/index.js";
import { WorkIntelligenceStore } from "../../../../packages/storage/dist/index.js";
import { scanCallSites } from "../../../../packages/storage/bench/lib/call-sites.mjs";
import { ROOT, workspace } from "./shared.mjs";
import { declarationIn, readSources } from "./source.mjs";

const TABLES = Object.keys(PROJECT_DATA_EXPORT_COLUMNS);
/** The functions that refuse a row over a limit (stored-value-limits.ts), and the tables each one checks. */
const CHECKS = {
  runSessionWrite: ["sessions"],
  beginFinalizeCheck: ["sessions"],
  grownExcess: TABLES,
  // Its first argument names the table.
  refuseOversizedRow: undefined,
};
/** Keeps a copy of a replaced value within the limit instead of refusing the write. */
const SHORTENS = "keptCopy";
/** The store's classes: their public methods are the entries every caller of the package uses. */
const STORES = ["AgentStore", "WorkIntelligenceStore"];
const isEntry = (node) =>
  ts.isMethodDeclaration(node) &&
  STORES.includes(node.parent.name?.text) &&
  !node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.PrivateKeyword || kind === ts.SyntaxKind.ProtectedKeyword);

/** The columns of each table that can hold a text of any length: no number, id, key, time, hash or value of a fixed set. */
function longColumns() {
  const file = join(workspace(), "columns.sqlite");
  new WorkIntelligenceStore(file).close();
  const db = new DatabaseSync(file, { readOnly: true });
  const found = {};
  for (const table of TABLES) {
    const { sql } = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
    const types = new Map(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map(({ name, type }) => [name, type]),
    );
    const keys = new Set(
      db
        .prepare(`PRAGMA foreign_key_list(${table})`)
        .all()
        .map(({ from }) => from),
    );
    found[table] = PROJECT_DATA_EXPORT_COLUMNS[table].filter(
      (column) =>
        !/INT|REAL/.test(types.get(column)) &&
        !keys.has(column) &&
        !/^id$|_id$|_at$|_until$|_through$|_hash$|fingerprint/.test(column) &&
        !new RegExp(`\\b${column}\\s+(?:IS NULL OR ${column}\\s+)?IN\\s*\\(`, "i").test(sql),
    );
  }
  db.close();
  return found;
}

/** The top-level function, or the method of a class, that `node` is in. */
function ownerOf(node) {
  let owner;
  for (let up = node; up && !ts.isSourceFile(up); up = up.parent) {
    const member = ts.isClassElement(up) || ts.isFunctionDeclaration(up) || ts.isVariableDeclaration(up);
    if (member) owner = up;
    if (ts.isClassElement(up)) break;
  }
  return owner;
}

/** `Class.method` or the function's name. */
function nameOf(owner) {
  const own = ts.isConstructorDeclaration(owner) ? "constructor" : (owner.name?.getText() ?? "(module)");
  return ts.isClassElement(owner) ? `${owner.parent.name?.text}.${own}` : own;
}

/** A store method by its name; the store's constructor hands its methods on, which is what opening the database runs. */
function entryName(owner) {
  if (isEntry(owner)) return owner.name.getText();
  return STORES.some((store) => nameOf(owner) === `${store}.constructor`) ? "開啟資料庫" : nameOf(owner);
}

/** Who names whom inside the storage package, and which functions check which tables. */
function readGraph(checker, sources) {
  const usedBy = new Map();
  const checked = new Map();
  const shortens = new Set();
  for (const source of sources) {
    const visit = (node) => {
      if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node)) {
        const user = ownerOf(node);
        const declaration = declarationIn(checker, node);
        const used = declaration && ownerOf(declaration);
        if (user && used && used !== user && ownerOf(declaration) === declaration)
          usedBy.set(used, (usedBy.get(used) ?? new Set()).add(user));
      }
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
        const name = node.expression.text;
        const owner = ownerOf(node);
        if (name === SHORTENS && owner) shortens.add(owner);
        if (Object.hasOwn(CHECKS, name) && owner) {
          const first = node.arguments[0];
          const tables = CHECKS[name] ?? (first && ts.isStringLiteral(first) ? [first.text] : []);
          checked.set(owner, new Set([...(checked.get(owner) ?? []), ...tables]));
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return { usedBy, checked, shortens };
}

/** A function that checks and writes nothing itself (`refuseOversizedVersion`) checks for the functions that call it. */
function passChecksOn({ usedBy, checked }, writers) {
  for (const [helper, tables] of [...checked]) {
    if (writers.has(helper)) continue;
    for (const user of usedBy.get(helper) ?? []) checked.set(user, new Set([...(checked.get(user) ?? []), ...tables]));
  }
}

/** The ways out to the package's callers from `owner`; a way ends at the first function that checks `tables`, or any table. */
function entriesOf({ usedBy, checked }, owner, tables) {
  const entries = { checked: new Set(), open: new Set() };
  const seen = new Set();
  const walk = (at) => {
    if (seen.has(at)) return;
    seen.add(at);
    const holds = checked.get(at);
    if (holds && (tables ? tables.every((table) => holds.has(table)) : holds.size > 1)) {
      entries.checked.add(nameOf(at));
      return;
    }
    const users = [...(usedBy.get(at) ?? [])];
    if (users.length === 0 || isEntry(at)) entries.open.add(entryName(at));
    else users.forEach(walk);
  };
  walk(owner);
  return entries;
}

const WRITES = /\b(insert(?: or \w+)? into|replace into|(?<!do )update(?: or \w+)?) (\S+)/g;

/** The columns one statement sets to a value that is not written in the statement itself. */
function setColumns(shape, table) {
  if (table.startsWith("$")) return undefined;
  const sets = [...shape.matchAll(/\bset (.*?)(?= where | returning | from |$)/g)].map(([, text]) => text);
  const names = new Set();
  for (const text of sets) {
    if (/(?:^|, )\$(?!\{receiptRevisionAssignment\})/.test(text)) return undefined;
    for (const [, column, value] of text.matchAll(/(?:^|, )(\w+) = (.*?)(?=, \w+ = |$)/g))
      if (!/^(?:null|'[^']*'|\d+)$/.test(value.trim())) names.add(column);
  }
  const listed = shape.match(/\binto \S+ \( ([^()]*) \)/)?.[1];
  if (/\binto /.test(shape)) {
    if (!listed || listed.includes("$")) return undefined;
    listed.split(/ ?, ?/).forEach((column) => names.add(column.trim()));
  }
  return names;
}

/** The files whose writes no request of an Agent or a person makes, and why nothing there is past the limits. */
const OTHER_WAYS = [
  [
    /(?:schema-migrations|request-status-migration|database-initialization|missing-parents|stored-times|stored-time-hashes)\.ts$/,
    "upgrade",
  ],
  [/(?:project-data-[\w-]+|deletion-record|request-merge)\.ts$|server-facts\.ts#insertServerFacts$/, "import"],
  [/\/(?:projector|query)\/|sqlite-fts\.ts$/, "derived"],
];
const wayOf = (site) =>
  OTHER_WAYS.find(([where]) => where.test(site.split(":")[0].replace(/#(?!insertServerFacts).*/, "")))?.[1];

/**
 * The texts the server puts together, so that the size of one request does not bound them. Each is read in the source
 * once; a column no request has a field for and that is not here stops the program.
 */
const COMPOSED = {
  "agent_review_requests.completion_pages_json": "最多 12 頁（MAX_COMPLETION_PAGES）的標題",
  "agent_review_requests.failure_reason": "固定句子",
  "agent_review_submissions.results_json": "請求中每個判定一筆短結果",
  "session_decisions.review_reason": "一個判定的理由",
  "knowledge_candidates.review_reason": "一個判定的理由",
  "knowledge_candidates.overlaps_json": "編號與分數，筆數由 storedKnowledgeCandidateOverlapsSchema 限制",
  "knowledge_candidate_requests.source_session_ids_json": "最多 10 個編號（MAX_SOURCE_SESSIONS）",
  "knowledge_feedback.seen_json":
    "沒有上限：使用者確認時，存下所有反駁這條 Knowledge 的 Session 編號；約 51,282 筆才會超過 2,000,000 字元，之後整個專案匯不出去。不擋 1.8.0，另有一張卡改成固定大小的存法",
  "knowledge_page_update_requests.answered_by": "一個編號",
  "knowledge_pages.sections_json": "保留的段落加上這次送來的段落，一起由 pageLimitExceeded 檢查：12 段、8,000 字元",
  "knowledge_page_versions.sections_json": "頁面段落的副本，同一個上限",
  "knowledge.convention_withdrawal_json": "一個時間、一個操作者、一個理由",
  "knowledge_audit.before_json": "放不下的副本由 keptCopy 縮短",
  "knowledge_audit.after_json": "放不下的副本由 keptCopy 縮短",
  "knowledge_audit.changed_fields_json": "欄位名稱",
  "metadata_backfill_requests.source_session_ids_json": "最多 500 個編號（一次預覽）",
  "metadata_backfill_requests.failure_reason": "固定句子",
  "outstanding_items.text": "請求的工作摘要中的一項",
  "outstanding_cleanup_request_items.text": "一個待處理事項的副本",
  "raw_snapshots.source_path": "一個路徑",
  "raw_snapshots.kind": "固定字詞",
  "report_presentations.state_json": "一次請求的狀態，遮蔽後存",
  "report_presentations.actor": "固定字詞",
  "report_synthesis_requests.failure_reason": "固定句子",
  "report_summary_replacements.range_from": "一個日期",
  "report_summary_replacements.range_to": "一個日期",
  "report_summary_replacements.calendar_key": "一個鍵",
  "session_decisions.text": "請求的工作摘要中的一項決定",
  "sessions.void_reason": "一次請求的理由；已超過上限的 Session 仍可作廢再刪除",
  "session_diagrams.void_reason": "一次請求的理由",
  "evidence.void_reason": "一次請求的理由",
  "session_diagrams.source": "請求中的一張圖",
  "session_verification_updates.previous_json": "Session 自己欄位的副本，同一次寫入已檢查該欄位",
  "session_verification_updates.resulting_json": "Session 自己欄位的副本，同一次寫入已檢查該欄位",
  "session_summary_updates.previous_summary": "Session 自己欄位的副本，同一次寫入已檢查該欄位",
  "session_summary_updates.resulting_summary": "Session 自己欄位的副本，同一次寫入已檢查該欄位",
  "session_work_summary_updates.previous_work_summary_json": "Session 自己欄位的副本，同一次寫入已檢查該欄位",
  "session_work_summary_updates.resulting_work_summary_json": "Session 自己欄位的副本，同一次寫入已檢查該欄位",
};

/** The most a request can hold, as the server and the MCP process say it; both must be under the limit of a value. */
function requestLimit() {
  const limits = ["apps/server/src/http.ts", "apps/mcp/src/input.ts"].map((file) => {
    const said = readFileSync(join(ROOT, file), "utf8").match(/MAX_INPUT_PAYLOAD_BYTES = ([\d_]+)/)?.[1];
    if (!said) throw new Error(`${file} no longer says MAX_INPUT_PAYLOAD_BYTES`);
    return Number(said.replaceAll("_", ""));
  });
  const most = Math.max(...limits);
  if (most >= MAX_PROJECT_DATA_VALUE_LENGTH) throw new Error("One request can hold more than one stored value may");
  return most;
}

/** Every name a field of a request schema has, at any depth, in the spelling of the columns. */
function requestFields() {
  const names = new Set();
  const collect = (schema) => {
    if (Array.isArray(schema)) return schema.forEach(collect);
    if (typeof schema !== "object" || schema === null) return;
    for (const name of Object.keys(schema.properties ?? {}))
      names.add(name.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`));
    Object.values(schema).forEach(collect);
  };
  for (const [name, schema] of Object.entries(schemas))
    if (schema?._zod && /Input(?:Object)?Schema(?:Base)?$|^update\w+Schema$/.test(name) && !/import|export/i.test(name))
      collect(schema.toJSONSchema({ unrepresentable: "any" }));
  return names;
}

/** One row per statement and table: where it is, the long texts it can store and what the source says about their size. */
export function writeInventory() {
  const long = longColumns();
  const { checker, sources } = readSources();
  const graph = readGraph(checker, [...sources.values()]);
  const { sites } = scanCallSites([...sources.keys()]);
  const found = sites.flatMap(({ key, file, line, column, shape }) => {
    const source = sources.get(join(ROOT, file));
    const at = source.getPositionOfLineAndCharacter(line - 1, column - 1);
    const owner = ownerOf(ts.getTokenAtPosition(source, at));
    return [...shape.matchAll(WRITES)]
      .filter(([, , target]) => target.startsWith("$") || Object.hasOwn(long, target))
      .map(([, verb, target]) => ({
        key,
        shape,
        owner,
        target,
        verb: verb.startsWith("update") ? "update" : "insert",
      }));
  });
  passChecksOn(graph, new Set(found.map(({ owner }) => owner)));
  const fields = requestFields();
  const unused = new Set(Object.keys(COMPOSED));
  const rows = found.map(({ key, shape, owner, target, verb }) => {
    const row = { statement: key.replace("packages/storage/src/", ""), verb, table: target };
    const way = wayOf(key);
    if (way === "derived") return { ...row, table: "(derived tables)", texts: [], conclusion: "derived" };
    const dynamic = target.startsWith("$");
    const set = dynamic ? undefined : setColumns(shape, target);
    const texts = dynamic ? ["(any)"] : long[target].filter((name) => !set || set.has(name));
    if (texts.length === 0) return { ...row, texts, conclusion: "short" };
    if (way) return { ...row, texts, conclusion: way };
    const { checked, open } = entriesOf(graph, owner, dynamic ? undefined : [target]);
    const reached = { ...row, texts, checkedIn: [...checked].sort(), entries: [...open].sort() };
    if (open.size === 0) return { ...reached, conclusion: "checked" };
    const said = SAID[row.statement.split(":")[0]];
    if (dynamic || said) return { ...reached, conclusion: "fixed", why: said ?? fail(key, "any column") };
    const why = {};
    for (const text of texts) {
      const name = `${target}.${text}`;
      unused.delete(name);
      if (COMPOSED[name]) why[text] = COMPOSED[name];
      else if (!fields.has(text) && !fields.has(text.replace(/_json$/, ""))) fail(key, name);
    }
    const conclusion = Object.values(why).some((text) => text.startsWith("沒有上限")) ? "unbounded" : "one request";
    return { ...reached, conclusion, ...(Object.keys(why).length ? { why } : {}) };
  });
  if (unused.size) throw new Error(`Said of columns no such statement writes: ${[...unused].join(", ")}`);
  return { requestLimit: requestLimit(), valueLimit: MAX_PROJECT_DATA_VALUE_LENGTH, rows };
}

/** Statements judged by themselves: the table is a parameter, or the stored text only gets shorter. */
const SAID = {
  "knowledge-feedback.ts#forgetSeenSession": "只拿掉一個編號，不會變長",
  "stalled-requests.ts#failStalledRequests": "failure_reason 的固定句子",
  "stalled-requests.ts#markActive": "一個時間",
};

function fail(key, name) {
  throw new Error(`${key} stores ${name}: no request has such a field; say in COMPOSED what bounds it`);
}
