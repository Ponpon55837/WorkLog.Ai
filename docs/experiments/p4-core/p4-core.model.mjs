// 第四階段主幹的合起來的模型：旗標、版本向量、「看過」的憑證、關聯、刪除與放回同時存在。
// node docs/experiments/p4-core/p4-core.model.mjs          全部（四個工作執行緒，約十二分鐘）
// node docs/experiments/p4-core/p4-core.model.mjs --quick   只跑直接情境與較短的歷史
// 選項 --histories=N：隨機歷史的段數，搭配 --only=right。
//
// 不讀產品、不讀時鐘；同樣的程式與種子每次印出同樣的結果。
// 真值是每一列的編輯歷史 h（做過的修改的集合，一次修改一個位元）。規則看不到 h，檢查看不到 vv、作者、旗標。
import { isMainModule } from "../../../scripts/main-module.mjs";
import { fileURLToPath } from "node:url";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

// ---------------------------------------------------------------- 規則的開關：每個名稱都是一個錯版
let wrongNow = new Set();
const wrong = (name) => wrongNow.has(name);

// ---------------------------------------------------------------- 版本向量
export const covers = (x, y) => Object.keys(y).every((author) => (x[author] ?? 0) >= y[author]);
export const joined = (x, y) =>
  Object.fromEntries(
    [...new Set([...Object.keys(x), ...Object.keys(y)])].sort().map((a) => [a, Math.max(x[a] ?? 0, y[a] ?? 0)]),
  );
const plusOne = (vv, author) => joined(vv, { [author]: (vv[author] ?? 0) + 1 });
const shares = (x, y) => Object.keys(y).some((author) => author in x);
const isFirstCode = (code) => code.startsWith("#");
const without = (vv, drops) => Object.fromEntries(Object.entries(vv).filter(([code]) => !drops(code)));

/**
 * 沒有計過次的列（升級前的、舊檔的）的第一個版本碼：由列的 ID、內容和版本時間算出，次數 1。同一份在哪台算都一樣。
 * 每一種列都含時間，工作也是（`updated_at`：加關聯、加證據也會動，代價是多問）。改了又改回原樣的那一份時間不同，碼就不同。
 */
function firstVersion(m, row, rows) {
  if (wrong("an upgrade counts under this computer")) return { [m.author]: 1 };
  const untimed = wrong("the first code leaves out the time") || (row.t === "session" && wrong("the first code of a Session leaves out the time"));
  const at = untimed ? "" : row.at;
  const set = row.t === "session" ? beside(rows, wrong("the first code leaves out the drawings"), wrong("the first code leaves out who decided")) : [];
  const said = row.t === "link" ? [row.c, row.src] : row.c;
  return { [`#${row.id} ${JSON.stringify([said, ...set])} ${at}`]: 1 };
}

const hasOwnFirst = (vv, other) => Object.keys(vv).some((code) => isFirstCode(code) && !(code in other));
/**
 * 兩邊有同一個第一碼，而且不是兩邊各有一個對方沒有的：其餘的第一碼不比。只有一邊多出來時，那一碼站在和共同碼相同的內容上，
 * 或之後計過一次，那一次會比出來。兩邊各多一個，就是兩份各自改過的內容，全部都比。
 */
function compared(vv, other) {
  if (wrong("every first code is compared")) return vv;
  const shared = Object.keys(vv).filter((code) => code in other);
  const apart = hasOwnFirst(vv, other) && hasOwnFirst(other, vv);
  const settled =
    (shared.some(isFirstCode) && (!apart || wrong("a first code in common settles all the others"))) ||
    (shared.length > 0 && wrong("an author in common settles the first codes"));
  return settled ? without(vv, isFirstCode) : vv;
}

/** 兩個版本的先後："unknown"（沒有共同的作者：計次以來沒有交換過）、"equal"、"file"、"local"、"diverged"。 */
function orderOf(file, local) {
  const [up, down] = [covers(file, compared(local, file)), covers(local, compared(file, local))];
  if (up && down) return "equal";
  if (up) return "file";
  if (down || (wrong("an unproved copy is older") && !shares(file, local))) return "local";
  return shares(file, local) || wrong("no common author says both changed") ? "diverged" : "unknown";
}

// ---------------------------------------------------------------- 內容
const MASKED = "x"; // 遮蔽後的圖都變成同一張
const LIMIT = 2; // 憑證最多列幾個 Session；更多就不發
const SESSION_CHILDREN = new Set(["evidence", "link", "item", "decision", "diagram"]);

/** 顯示的狀態：自己封存的，或被啟用中的後代取代的。 */
const shown = (row) => (row.held ? "archived" : row.c.own);
const statusCompared = (row) => (wrong("the shown status is the content") ? shown(row) : row.c.own);

/**
 * 決策指到哪一筆知識是人選的，算內容。目標永久刪除只清空、不計次，所以一邊空的時候：次數證明得了先後就照次數，否則不算不同。
 */
function samePick(x, y) {
  if (x.c.k === y.c.k || wrong("what a decision points to is no content")) return true;
  return (x.c.k === null || y.c.k === null) && !["file", "local"].includes(orderOf(x.vv, y.vv));
}

function sameContent(x, y) {
  if (x.t === "decision") return x.c.status === y.c.status && x.c.origin === y.c.origin && samePick(x, y);
  // 人決定的和自動建立的，字一樣也不是同一份：之後對著自動的那份改，不能蓋掉人的決定。
  if (x.t === "link" && (x.src === "set") !== (y.src === "set") && !wrong("a person's link is alike to an automatic one")) return false;
  if (x.t !== "knowledge") return JSON.stringify(x.c) === JSON.stringify(y.c);
  return x.c.title === y.c.title && x.c.sup === y.c.sup && statusCompared(x) === statusCompared(y);
}

// ---------------------------------------------------------------- 收尾圖表組
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y);
const setOf = (rows) => [...rows.values()].filter((row) => row.t === "diagram").sort((x, y) => x.place - y.place);
/**
 * G(s)：每個位置畫的是什麼、有沒有作廢和原因。圖沒有自己的先後：動它的每一次都算工作的一次改動，工作贏了就整組換。
 */
const drawn = (rows) => setOf(rows).map((row) => [row.place, row.c.drawn, ...(wrong("a void is no part of the drawings") ? [] : [row.c.voided])]);
/** 列著的決策是誰決定的，也是工作的內容：每次改它都算工作的一次改動。 */
const decided = (rows) => (rows.get("S")?.c.lists && rows.has("J") ? [rows.get("J").c.origin] : []);
/** 工作的內容裡，不在它自己那一列上的：圖表組、列著的決策的出處。 */
const beside = (rows, noDrawings = false, noOrigin = false) => [...(noDrawings ? [] : drawn(rows)), ...(noOrigin ? [] : decided(rows))];
const sameSet = (x, y) => same(drawn(x), drawn(y));
const sameBeside = (x, y) => same(beside(x, false, wrong("who decided is no content of the Session")), beside(y, false, wrong("who decided is no content of the Session")));

/** 本機規則寫進去之前會改掉的字（遮蔽）。 */
const rewritten = (m, c) => (m.redacts && c.title?.startsWith("s") ? { ...c, title: `x${c.title.slice(1)}` } : c);

// ---------------------------------------------------------------- 取代鏈
const knowledgeOf = (rows) => [...rows.values()].filter((row) => row.t === "knowledge");

/** below(u)：沿 supersedes 回到 u 的每一列，不含 u。 */
function below(rows, u) {
  const out = [];
  for (let level = [u]; level.length > 0;) {
    level = knowledgeOf(rows).flatMap((row) => (level.includes(row.c.sup) && !out.includes(row.id) ? [row.id] : []));
    out.push(...level);
  }
  return out.filter((id) => id !== u);
}
const aliveBelow = (rows, u) => below(rows, u).some((id) => rows.get(id).c.own === "active");

/** 匯入尾端與每次寫入之後：只寫顯示的格。 */
function settleHeld(m) {
  for (const row of knowledgeOf(m.rows)) {
    const held = row.c.own === "active" && aliveBelow(m.rows, row.id);
    if (held === row.held) continue;
    const vv = wrong("the derived archive is a version") ? plusOne(row.vv, m.author) : row.vv;
    m.rows.set(row.id, { ...row, held, vv });
  }
}

// ---------------------------------------------------------------- 寫入：版本只在這裡配發
const newest = (now, ...rows) => Math.max(now, ...rows.map((row) => row.at + 1));

/** 指向改了：清空不算（永久刪除）；人撤回時狀態也會變。 */
const pickOnly = (row, c) => row.t === "decision" && row.c.status === c.status;

function writeLocal(w, m, row, change, extra = {}) {
  const c = rewritten(m, { ...row.c, ...change });
  if (JSON.stringify(c) === JSON.stringify(row.c) && extra.src === undefined) return;
  const counted = !(wrong("what a decision points to is no content") && pickOnly(row, c));
  const vv = counted ? plusOne(row.vv, m.author) : row.vv;
  const next = { ...row, at: newest(w.now(m), row), ...extra, c, vv, h: row.h | w.event() };
  m.rows.set(row.id, next);
}
function create(w, m, t, id, c, extra = {}) {
  const held = t === "knowledge" ? { held: false } : {};
  const row = { t, id, c: rewritten(m, c), at: w.now(m), vv: { [m.author]: 1 }, h: w.event(), ...held, ...extra };
  m.rows.set(id, row);
}
/** 人的取代：它後面還啟用的都真的封存，並配發。 */
function archiveBehind(w, m, id) {
  if (m.rows.get(id).c.own !== "active") return;
  for (const row of knowledgeOf(m.rows))
    if (row.c.own === "active" && below(m.rows, row.id).includes(id)) writeLocal(w, m, row, { own: "archived" });
}

// ---------------------------------------------------------------- 回報與憑證
const valid = (m, report) => report.rev === null && !m.gone.has(report.s);
const contradictions = (m, k) =>
  [...m.reports.values()].filter((r) => r.k === k && r.kind === "contradicted" && valid(m, r));
const idsIn = (reports) => reports.map(({ s }) => s).sort();

/** 現在這條知識的憑證；N(k) 被截掉時沒有。 */
function credentialOf(k, reports) {
  const ids = idsIn(reports);
  if (ids.length > LIMIT && !wrong("a cut list still gives a credential")) return undefined;
  if (wrong("the credential omits the Sessions of N(k)")) return `${k}:${ids.length}`;
  return `${k}:${ids.slice(0, LIMIT).join(",")}`;
}
function seenBy(m, k, credential) {
  const now = contradictions(m, k);
  const matches = credential !== undefined && credential === credentialOf(k, now);
  return matches || wrong("a use without a credential has seen all") ? idsIn(now) : [];
}
const joinSeen = (x, y) => (x === null ? y : y === null ? x : [...new Set([...x, ...y])].sort());
const joinReport = (x, y) => ({
  ...x,
  at: Math.min(x.at, y.at),
  rev: x.rev === null ? y.rev : y.rev === null ? x.rev : Math.min(x.rev, y.rev),
  seen: joinSeen(x.seen, y.seen),
  got: joinSeen(x.got, y.got),
});
function putReport(m, report) {
  const stored = m.reports.get(report.id);
  m.reports.set(report.id, stored ? joinReport(stored, report) : report);
}

/** 有效的確認；同一個 Session 兩樣都說的不算。 */
function confirmations(m, k) {
  const against = new Set(idsIn(contradictions(m, k)));
  return [...m.reports.values()].filter(
    (r) => r.k === k && r.kind !== "contradicted" && valid(m, r) && !against.has(r.s),
  );
}
function settles(confirmation, d) {
  if (confirmation.seen === null) return confirmation.at >= d.at;
  if (wrong("a later use settles unseen (rule as written)") && confirmation.at > d.at) return true;
  return confirmation.seen.includes(d.s);
}
/** 待複查 ⟺ 有一個有效反駁沒被任何有效確認看過。 */
const inDoubt = (m, k) => contradictions(m, k).some((d) => !confirmations(m, k).some((e) => settles(e, d)));

// ---------------------------------------------------------------- 關聯
/** 明確 > 自動；明確取最晚；自動先比具體程度（接續 > 相關）再取最早；同時間移除贏；其餘用固定的字序。`rule` 是錯版的名字。 */
function compareLinks(x, y, rule) {
  const set = (row) => Number(row.src === "set");
  const says = Number(x.c.rel === "continues") - Number(y.c.rel === "continues");
  const auto = x.src !== "set";
  const inTime = auto && rule !== "the latest automatic link wins" ? y.at - x.at : x.at - y.at;
  const text = (row) => `${row.c.rel} ${row.rid}`;
  return (
    (rule === "what a link says comes before who said it" ? says : 0) ||
    set(x) - set(y) ||
    (auto && rule !== "automatic links compare times only" ? says : 0) ||
    inTime ||
    Number(x.c.removed) - Number(y.c.removed) ||
    (text(x) < text(y) ? -1 : Number(text(x) > text(y)))
  );
}
const LINK_RULES = [
  "what a link says comes before who said it",
  "the latest automatic link wins",
  "automatic links compare times only",
];
const maxLink = (x, y) => (compareLinks(x, y, LINK_RULES.find(wrong)) >= 0 ? x : y);
/** 檢查用的正確答案，不受錯版影響。 */
const rightLink = (x, y) => (compareLinks(x, y) >= 0 ? x : y);

// ---------------------------------------------------------------- 匯入：每一列的判定
/** 人藏過字的列：由原文算出的第一碼不留，合併時也不帶回來。 */
const unhidden = (row, vv) => (row.hidden && !wrong("an answer brings the code of hidden words back") ? without(vv, isFirstCode) : vv);

/** @returns {{ kind: "same"|"keep"|"apply"|"list"|"max", row?: object, reason?: string }} */
function verdict(w, m, file, local) {
  const order = orderOf(file.vv, local.vv);
  if (sameContent(file, local)) return { kind: "same", row: mergedSame(w, m, file, local) };
  if (file.t === "link") return linkVerdict(w, m, file, local, order);
  if (order === "file") return { kind: "apply", row: file };
  if (order === "local") return { kind: "keep" };
  if (order === "diverged" && wrong("the side that says again what both knew gives way")) {
    if (saidBefore(w, m, file, local)) return { kind: "keep" };
    if (saidBefore(w, m, local, file)) return { kind: "apply", row: file };
  }
  if (order === "diverged" && wrong("divergence takes the later"))
    return file.at > local.at ? { kind: "apply", row: file } : { kind: "keep" };
  return { kind: "list", reason: order };
}
/** 讀進來時被本機規則改過字的列。 */
const maskedHere = new WeakSet();
function mergedSame(w, m, file, local) {
  // 遮蔽後才相同的，次數不聯集：這台沒有原文，聯集了原來那台就會一直被問。
  const only = maskedHere.has(file) && !wrong("alike only after masking takes the counts");
  if (only) return { ...local, at: Math.max(local.at, file.at), h: local.h };
  const vv = wrong("the same content keeps its own vector") ? local.vv : unhidden(local, joined(file.vv, local.vv));
  const kept = file.t === "link" ? maxLink(local, file) : local;
  const c = file.t === "decision" ? { ...kept.c, k: kept.c.k ?? file.c.k } : kept.c;
  // 時間取較晚的，和產品的 `joinedAlike` 一樣；兩台最後是同一列。
  // 工作的時間每台自己動，不合併。
  const at = ["link", "session"].includes(file.t) ? kept.at : Math.max(local.at, file.at);
  const h = local.h | file.h;
  return { ...kept, c, vv, at, h, ...([local, file].some(isGuessed) ? { guessed: true } : {}) };
}
function linkVerdict(w, m, file, local, order) {
  const later = maxLink(local, file);
  if (wrong("links compare times before vectors")) return later === file ? { kind: "apply", row: file } : { kind: "keep" };
  if (order === "file") return { kind: "apply", row: file };
  if (order === "local") return { kind: "keep" };
  const decided = file.src === "set" && local.src === "set";
  if (order === "equal" || (decided && !(order === "unknown" && wrong("links of an old file compare times")))) return { kind: "list", reason: order };
  // 照規則留一份，不管留哪一份，都和另一邊的內容不同：兩邊的碼都有了，再加一次。
  const vv = joined(file.vv, local.vv);
  const counted = !wrong(later === local ? "a link kept by its rule counts nothing" : "a link taken by its rule counts nothing");
  return { kind: "max", row: { ...later, vv: counted ? plusOne(vv, m.author) : vv, h: file.h | local.h | w.event() } };
}

/** 本機沒有的列：照檔案的次數。被本機規則改過的也不加：遮蔽不是誰改了內容，原來那台不能因此換成遮蔽版。 */
function added(m, file) {
  if (!maskedHere.has(file)) return file;
  const vv = wrong("a new masked row counts a change here") ? plusOne(file.vv, m.author) : file.vv;
  return { ...file, vv, guessed: true };
}

const blocked = (m, row) => m.gone.has("P") || (SESSION_CHILDREN.has(row.t) && m.gone.has("S")) || m.gone.has(row.id);

/** 誰決定的還在等人回答：兩台各改各的，或升級前就不同。只有審核或指向不同的、沒列著的，工作的內容沒有不同。 */
function decisionAsked(m, fileRows) {
  const [file, local] = [fileRows.get("J"), m.rows.get("J")];
  const listed = [fileRows, m.rows].every((rows) => rows.get("S")?.c.lists);
  return listed && Boolean(file && local) && file.c.origin !== local.c.origin && !["file", "local"].includes(orderOf(file.vv, local.vv));
}

/**
 * 決策照自己的次數先判：工作拿合併後會有的出處去比，不然這次列出來、同一檔再匯卻變成相同。等人回答的那條不比：
 * 題目在決策上，工作只比其他的。
 */
function withDecision(m, fileRows, onlyNew) {
  const [file, local] = [fileRows.get("J"), m.rows.get("J")];
  if (!file || !local || sameContent(file, local)) return m.rows;
  const order = orderOf(file.vv, local.vv);
  const open = decisionAsked(m, fileRows);
  // 只加新的：較新的決策這次不取用，工作也就還沒看過，次數不能先合併。
  if (order === "file" && onlyNew && !wrong("a Session counts who decided as seen while the decision stays out")) return m.rows;
  if (order === "local" || (order === "file" && wrong("a Session is compared before its decisions"))) return m.rows;
  if (open && (wrong("a decision asked about is compared with its Session") || (order === "unknown" && wrong("a difference from before the upgrade is asked about twice")))) return m.rows;
  return new Map(m.rows).set("J", file);
}

/** 工作列的判定：文字相同而且圖表組相同才是同一份內容。 */
function sessionVerdict(w, m, file, local, fileRows, onlyNew) {
  const alike = sameContent(file, local);
  const setAlike = sameBeside(fileRows, withDecision(m, fileRows, onlyNew)) || wrong("Sessions alike in text are alike");
  // 次數聯集就是說看過了；還有一條決策等人回答，就還沒有。
  if (alike && setAlike && decisionAsked(m, fileRows) && !wrong("a Session of which a decision is asked about joins the counts")) return { kind: "same", row: local };
  if (!alike || setAlike) return verdict(w, m, file, local);
  const said = verdict(w, m, { ...file, c: { ...file.c, set: beside(fileRows) } }, local);
  return said.kind === "apply" ? { ...said, row: file } : said;
}

/** 圖跟著工作整組走：檔案的工作寫進來就整組換；在問、留本機的都不動；兩邊相同時各留各的列，同一列合併次數。 */
function planSet(w, m, fileRows, out, outcome) {
  const [files, locals] = [setOf(fileRows), setOf(m.rows)];
  const comes = outcome === "add" || outcome === "apply";
  if (comes && !wrong("the drawings here stay beside the file's"))
    for (const { id } of locals) if (!fileRows.has(id)) out.removed.add(id);
  for (const file of files) {
    const local = m.rows.get(file.id);
    if (comes) out.writes.set(file.id, local ? { ...file, vv: joined(file.vv, local.vv) } : added(m, file));
    else if (outcome === "same" && local) out.writes.set(file.id, mergedSame(w, m, file, local));
  }
}

function planRow(w, m, file, local, said, out) {
  const changes = said.kind === "apply" || said.kind === "max";
  if (file.id === "S") out.sessionTaken = said.kind === "apply" && !out.onlyNew;
  if (said.kind === "same") out.writes.set(file.id, said.row);
  else if (said.kind === "list") out.questions.push({ reason: said.reason, ids: [file.id] });
  else if (changes && out.onlyNew) out.newer.push(file.id);
  else if (changes && said.row === file && maskedHere.has(file) && !wrong("a rewritten row is applied"))
    out.questions.push({ reason: "rewritten", ids: [file.id] });
  // 取檔案的也合併：這裡的碼留著，只有那一份的電腦之後才不會被問。歷史也一起：取之前 `checkRow` 已經判過這裡的有沒有被看過。
  else if (changes) out.writes.set(file.id, said.kind === "apply" ? { ...said.row, vv: joined(said.row.vv, local.vv), h: said.row.h | local.h } : said.row);
}

/** 工作列的結果，給圖表組用。 */
function outcomeOf(said, out) {
  if (!said) return "add";
  if (out.questions.some(({ ids }) => ids[0] === "S")) return "list";
  return out.newer.includes("S") ? "newer" : said.kind;
}

function plan(w, m, fileRows, { onlyNew = false }) {
  const out = { writes: new Map(), removed: new Set(), questions: [], newer: [], onlyNew };
  for (const file of fileRows.values()) {
    if (blocked(m, file) || file.t === "diagram") continue;
    const local = m.rows.get(file.id);
    // 工作留本機的，沒列著、也沒人看過的決策不從檔案帶進來。
    if (file.id === "J" && !local && !(out.writes.get("S") ?? m.rows.get("S")).c.lists && file.c.status === "open") continue;
    const session = file.t === "session";
    const said = local && (session ? sessionVerdict(w, m, file, local, fileRows, onlyNew) : verdict(w, m, file, local));
    if (local) planRow(w, m, file, local, said, out);
    else out.writes.set(file.id, added(m, file));
    if (session) planSet(w, m, fileRows, out, outcomeOf(said, out));
  }
  if (!wrong("opposite verdicts are not looked for")) holdOpposed(m, fileRows, out);
  settleDecision(w, m, fileRows, out);
  return out;
}

/** 決策照自己的次數合併。工作取了檔案的、留下的出處卻不是檔案的，或工作沒取、出處卻換了：工作再加一次。 */
function settleDecision(w, m, fileRows, out) {
  if (!m.rows.has("S") || !fileRows.has("S") || blocked(m, fileRows.get("S"))) return;
  const after = new Map([...m.rows, ...out.writes]);
  const session = after.get("S");
  const j = after.get("J");
  // 任一邊有人看過的都留著，不列出來而已。
  if (j && !session.c.lists && [j, m.rows.get("J"), fileRows.get("J")].every((row) => (row?.c.status ?? "open") === "open")) {
    out.writes.delete("J");
    out.removed.add("J");
    after.delete("J");
  }
  // 還沒回答，內容沒有選定：回答的時候才算一次。
  if (decisionAsked(m, fileRows) && !wrong("a decision asked about counts on its Session")) return;
  const expected = decided(out.sessionTaken ? fileRows : m.rows);
  if (same(decided(after), expected) || wrong("a decision taken in counts nothing on its Session")) return;
  out.writes.set("S", { ...session, vv: plusOne(session.vv, m.author), h: session.h | (j?.oh ?? 0n) | w.event() });
}

/** 兩台裁決相反：被取代者之下，本機啟用、檔案啟用、合併後都不啟用。整組不動。 */
function holdOpposed(m, fileRows, out) {
  const inFile = new Map([...fileRows].filter(([, row]) => !blocked(m, row)));
  const every = new Map([...inFile, ...m.rows]);
  const asked = new Set();
  for (let again = true; again;) {
    again = false;
    const after = new Map([...m.rows, ...out.writes]);
    for (const { id: u } of knowledgeOf(every)) {
      if (asked.has(u) || !aliveBelow(m.rows, u) || !aliveBelow(inFile, u) || aliveBelow(after, u)) continue;
      asked.add(u);
      again = true;
      const ids = [u, ...below(every, u)].filter((id) => m.rows.has(id));
      const held = wrong("only one row of the group is held") ? ids.slice(-1) : ids;
      for (const id of held) out.writes.delete(id);
      out.questions.push({ reason: "opposed", ids: ids.filter((id) => inFile.has(id)) });
      break;
    }
  }
}

/** 選檔案就是把檔案的字要回來，它的碼跟著來。 */
const answered = (local, vv, choice) => (choice === "file" ? vv : unhidden(local, vv));

/** 圖表組的回答：選檔案就整組換成檔案的，選本機就不動；工作都再加一次，因為現在的組合是這裡決定的。 */
function answerSet(w, m, fileRows, choice, now) {
  const were = new Map(m.rows);
  const [file, local] = [fileRows.get("S"), m.rows.get("S")];
  const said = w.event();
  const h = [...setOf(fileRows), ...setOf(m.rows)].reduce((all, row) => all | row.h, file.h | local.h) | said;
  if (choice === "file") {
    const listed = file.c.lists && !m.rows.has("J") && fileRows.get("J");
    if (listed) m.rows.set("J", listed);
    if (!file.c.lists && [m.rows, fileRows].every((rows) => (rows.get("J")?.c.status ?? "open") === "open")) m.rows.delete("J");
    for (const row of setOf(m.rows)) if (!fileRows.has(row.id)) m.rows.delete(row.id);
    for (const row of setOf(fileRows)) m.rows.set(row.id, row);
  }
  for (const row of setOf(m.rows)) {
    const both = [fileRows, were].flatMap((rows) => rows.get(row.id) ?? []);
    m.rows.set(row.id, { ...row, vv: both.map(({ vv }) => vv).reduce(joined), h: both.reduce((all, one) => all | one.h, said) });
  }
  m.rows.set("S", { ...m.rows.get("S"), at: newest(now, file, local), vv: plusOne(answered(local, joined(file.vv, local.vv), choice), m.author), h, ...(choice === "file" ? { hidden: undefined } : {}) });
}

/** 回答寫題目的每一列：vv = 兩邊聯集再加本機一次。 */
function answer(w, m, fileRows, question, choice, now) {
  if (question.ids[0] === "S") answerSet(w, m, fileRows, choice, now);
  for (const id of question.ids) {
    const [file, local] = [fileRows.get(id), m.rows.get(id)];
    if (!local) continue;
    const listed = decided(m.rows);
    const chosen = choice === "file" ? file : local;
    if (wrong("an answer skips the rows that are alike") && question.ids.length > 1 && sameContent(file, local)) continue;
    const base = wrong("an answer takes one side's vector") ? chosen.vv : joined(file.vv, local.vv);
    const at = wrong("an answered link keeps its time") ? chosen.at : newest(now, file, local);
    const h = file.h | local.h | w.event();
    const kept = file.t === "session" ? m.rows.get(id) : undefined;
    const vv = kept?.vv ?? plusOne(answered(local, base, choice), m.author);
    m.rows.set(id, { ...chosen, c: withoutGone(m, rewritten(m, chosen.c)), at, vv, h: h | (kept?.h ?? 0n) });
    // 出處是工作的內容：在兩個出處之間選了一個，不管選哪個，工作也照回答合併再加一次。工作自己還在問就只加。
    const chose = id === "J" && listed.length > 0 && file.c.origin !== local.c.origin && !wrong("an answer that keeps who decided counts nothing on its Session");
    if ((same(decided(m.rows), listed) && !chose) || wrong("an answered decision counts nothing on its Session")) continue;
    const [session, theirs] = [m.rows.get("S"), fileRows.get("S")];
    const settled = theirs && (orderOf(theirs.vv, session.vv) === "local" || (sameContent(theirs, session) && sameSet(fileRows, m.rows)));
    const seen = settled ? unhidden(session, joined(theirs.vv, session.vv)) : session.vv;
    m.rows.set("S", { ...session, vv: plusOne(seen, m.author), h: session.h | (settled ? theirs.h : 0n) | m.rows.get("J").oh | w.event() });
  }
}

/** 這台已經永久刪除的目標不再指過去。比較用檔案原來的值：清空了再比，會把「各自指到不同的」看成沒有不同。 */
const withoutGone = (m, c) => (c.k && m.gone.has(c.k) ? { ...c, k: null } : c);

/** 兩條匯入路：整包在記憶體；或先讀精簡列、寫入時再讀整列。只有讀法不同，判定是同一個。 */
function readRows(w, m, file, path) {
  const read = (row) => {
    const c = wrong("a pick deleted here is compared as empty") ? withoutGone(m, row.c) : row.c;
    const uncounted = row.vv === undefined || (path === "file" && wrong("the streamed rows drop the vector"));
    const stored = { ...row, c: rewritten(m, c), hidden: undefined };
    const masked = stored.c !== c;
    const kept = masked ? without(row.vv ?? {}, isFirstCode) : row.vv;
    const counts = uncounted || Object.keys(kept).length === 0 ? firstVersion(m, stored, file.rows) : kept;
    const taken = { ...stored, vv: masked && wrong("a masked row keeps the file's first code") ? (row.vv ?? firstVersion(m, row, file.rows)) : counts };
    if (masked) maskedHere.add(taken);
    return [row.id, taken];
  };
  const rows = [...file.rows.values()];
  // 工作先於它的圖表判定（`TABLE_ORDER`）。
  const order = path === "bundle" ? rows : rows.reverse();
  return new Map([...order.filter(({ t }) => t === "session"), ...order.filter(({ t }) => t !== "session")].map(read));
}
const readEvents = (file, path) =>
  [...file.events.values()].map((event) =>
    path === "file" && wrong("the streamed rows drop an event's source") ? { ...event, source: undefined } : event,
  );

/** 放回刪掉的專案：這台從這裡起是另一個作者。 */
function takeBack(w, m) {
  if (!m.gone.delete("P")) return;
  if (!wrong("taking back keeps the author")) m.author = w.author();
}

/** @param {{ onlyNew?: boolean, answers?: "local"|"file"|undefined, takeBack?: boolean, path?: "bundle"|"file" }} how */
function importFile(w, m, file, how = {}) {
  if (how.takeBack) takeBack(w, m);
  const now = w.now(m);
  const rows = readRows(w, m, file, how.path ?? "bundle");
  const made = plan(w, m, rows, how);
  for (const id of made.removed) m.rows.delete(id);
  for (const [id, row] of made.writes) m.rows.set(id, { ...row, c: withoutGone(m, row.c) });
  if (how.answers) 
    for (const question of made.questions)
      answer(w, m, rows, question, how.answers, now);
  for (const report of file.reports.values())
    if (!m.gone.has("P") && !m.gone.has(report.s) && m.rows.has(report.k)) putReport(m, report);
  for (const event of readEvents(file, how.path))
    if (m.rows.has(event.owner) && ["web", "agent"].includes(event.source)) m.events.set(event.id, event);
  settleHeld(m);
  return made;
}

// ---------------------------------------------------------------- 電腦與檔案
const snapshot = ({ old, rows, reports, events, gone }) => ({
  old,
  rows: new Map(rows),
  reports: new Map(reports),
  events: new Map(events),
  gone: new Set(gone),
});
const exported = (m) => {
  if (m.gone.has("P")) return undefined;
  return m.old ? oldFormat(snapshot(m)) : snapshot(m);
};
/** 1.7 匯出的檔案：沒有向量、沒有旗標（只有顯示的狀態）、沒有看過的反駁。 */
function oldFormat(file) {
  const rows = [...file.rows].map(([id, row]) => {
    const c = row.t === "knowledge" ? { ...row.c, own: shown(row) } : row.c;
    return [id, { ...row, c, vv: undefined, ...(row.t === "knowledge" ? { held: false } : {}) }];
  });
  const reports = [...file.reports].map(([id, r]) => [id, { ...r, seen: null, got: null }]);
  return { ...file, rows: new Map(rows), reports: new Map(reports) };
}
/** 1.7 的電腦更新：每一列配第一個碼。 */
function upgrade(_w, m) {
  if (!m.old) return;
  m.old = false;
  const { rows } = oldFormat(snapshot(m));
  for (const row of rows.values()) m.rows.set(row.id, { ...row, vv: firstVersion(m, row, rows) });
}
/** 1.7 匯入 1.7 的檔案：較晚的那份整列蓋過去，圖跟著工作；1.8 的檔案不收。那裡丟掉什麼不歸這裡管。 */
function importInOld(m, file) {
  if (!file.old) return;
  const [theirs, ours] = [file.rows.get("S"), m.rows.get("S")];
  const session = theirs && !m.gone.has("S") && (!ours || theirs.at > ours.at);
  if (session) for (const row of setOf(m.rows)) m.rows.delete(row.id);
  for (const row of file.rows.values()) {
    if (blocked(m, row)) continue;
    const local = m.rows.get(row.id);
    const comes = row.t === "diagram" ? session : row.id === "J" && !local ? session : !local || row.at > local.at;
    if (comes) m.rows.set(row.id, { ...row, vv: {}, c: rewritten(m, row.c) });
  }
  if (session && !theirs.c.lists && m.rows.get("J")?.c.status === "open") m.rows.delete("J");
  for (const report of file.reports.values()) if (!m.gone.has(report.s) && m.rows.has(report.k)) putReport(m, report);
  for (const event of file.events.values()) if (m.rows.has(event.owner)) m.events.set(event.id, event);
  settleHeld(m);
}
/** 現行正文＝最新的歷史版本；歷史版號＝依時間、ID 的名次。兩者都不存、不搬。 */
const versionsOf = (m, page) =>
  [...m.events.values()]
    .filter(({ owner, body }) => owner === page && body !== undefined)
    .sort((x, y) => x.at - y.at || (x.id < y.id ? -1 : 1));

export class World {
  constructor(machines) {
    this.seq = 0;
    this.machines = machines;
    this.saved = [];
    // 檢查才看的：1.8 計過次的修改、改了誰決定的那些修改、每次修改寫了什麼（`note`）。
    this.counted = 0n;
    this.origins = 0n;
    this.made = new Map();
  }
  static start(count, { old = "", upgraded = false, apart = false, redrawn = false, forked = false, redacts = false, skew = [] } = {}) {
    const w = new World([]);
    w.machines = Array.from({ length: count }, (_, i) => ({
      name: "ABC"[i],
      author: `u${i}`,
      old: upgraded || apart || redrawn || old !== "",
      skew: skew[i] ?? 0,
      redacts: redacts && i === count - 1,
      rows: new Map(),
      reports: new Map(),
      events: new Map(),
      gone: new Set(),
      reads: new Map(),
      before: undefined,
    }));
    const [first, ...others] = w.machines;
    create(w, first, "session", "S", { title: "t", lists: true });
    create(w, first, "knowledge", "K1", { title: "t", own: "active", sup: null });
    create(w, first, "evidence", "E", { text: "t", voided: false });
    create(w, first, "item", "I", { status: "open" });
    create(w, first, "page", "G", { title: "t" });
    create(w, first, "decision", "J", { status: "open", k: null, origin: "agent" }, { oh: 0n });
    putDrawing(w, first, "D", 0, "t");
    if (forked) {
      for (const id of ["K2", "K3"]) create(w, first, "knowledge", id, { title: id, own: "active", sup: "K1" });
      writeLocal(w, first, first.rows.get("K1"), { own: "archived" });
    }
    for (const m of others) for (const [id, row] of first.rows) m.rows.set(id, row);
    if (apart)
      for (const [id, change] of [["K1", { title: "old" }], ["E", { voided: true }], ["J", { status: "promoted", k: "N2", origin: "person" }]]) {
        const row = w.machines[1].rows.get(id);
        w.machines[1].rows.set(id, { ...row, c: { ...row.c, ...change }, at: w.seq, h: row.h | w.event(), ...(id === "J" ? { oh: 1n << BigInt(w.seq - 1) } : {}) });
      }
    // 升級前各自改過：工作的時間跟著動。
    if (redrawn) {
      const { rows } = w.machines[1];
      rows.set("D", { ...rows.get("D"), c: { drawn: "old", voided: false }, at: w.seq, h: rows.get("D").h | w.event() });
    }
    if (apart || redrawn) {
      const { rows } = w.machines[1];
      const parts = ["D", "J"].reduce((h, id) => h | (id === "D" ? rows.get(id).h : rows.get(id).oh), 0n);
      rows.set("S", { ...rows.get("S"), at: w.seq, h: rows.get("S").h | parts | w.event() });
    }
    w.note(0);
    for (const m of w.machines) if (!old.includes(m.name)) upgrade(w, m);
    return w;
  }
  clone() {
    const w = new World(
      this.machines.map((m) => ({ ...m, ...snapshot(m), reads: new Map(m.reads) })),
    );
    w.seq = this.seq;
    w.saved = [...this.saved];
    w.counted = this.counted;
    w.origins = this.origins;
    w.made = new Map(this.made);
    return w;
  }
  /** 從 `first` 起的每一次修改：之後那一列說什麼（工作的還有整組圖），和它的依據，也就是那一列之前的歷史。 */
  note(first) {
    const before = (1n << BigInt(first)) - 1n;
    for (const { rows } of this.machines)
      for (const row of rows.values()) {
        this.origins |= row.oh ?? 0n;
        for (const bit of bitsOf(row.h & ~before)) {
          const key = `${row.id} ${bit}`;
          if (!this.made.has(key)) this.made.set(key, { row, set: row.t === "session" ? drawn(rows) : [], base: row.h & before });
        }
      }
  }
  event() {
    return 1n << BigInt(this.seq++);
  }
  now(m) {
    return this.seq + m.skew;
  }
  author() {
    return `r${this.seq++}`;
  }
}

// ---------------------------------------------------------------- 人與 Agent 的動作
const knows = (m, id) => m.rows.get(id);
const live = (m, id) => m.rows.get(id)?.c.own === "active" && !m.rows.get(id).held;
const editKnowledge = (id, change) => (w, m) => {
  const row = knows(m, id);
  if (!row) return;
  writeLocal(w, m, row, change(w));
};
function setStatus(id, own) {
  return (w, m) => {
    const row = knows(m, id);
    // 表單只送改過的欄：顯示已經是這個狀態就沒有要寫的；有啟用中的後代時不准啟用。
    if (!row || shown(row) === own || (own === "active" && aliveBelow(m.rows, id))) return;
    writeLocal(w, m, row, { own });
    archiveBehind(w, m, id);
  };
}
function supersede(id) {
  return (w, m) => {
    if (!live(m, id)) return;
    const next = `K${w.seq}`;
    create(w, m, "knowledge", next, { title: `t${w.seq}`, own: "active", sup: id });
    archiveBehind(w, m, next);
  };
}
const contradict = (s) => (w, m) => {
  if (!knows(m, "K1") || m.gone.has(s)) return;
  putReport(m, { id: `${s} no`, k: "K1", s, kind: "contradicted", at: w.now(m), rev: null, seen: null, got: null });
  w.seq++;
};
const retract = (s) => (w, m) => {
  const report = m.reports.get(`${s} no`);
  if (report && report.rev === null) m.reports.set(report.id, { ...report, rev: w.now(m) });
  w.seq++;
};
/** 讀到知識：送達的反駁（真值）和一起給的憑證。 */
const read = (reader) => (w, m) => {
  if (!knows(m, "K1")) return;
  const now = contradictions(m, "K1");
  m.reads.set(reader, { credential: credentialOf("K1", now), got: idsIn(now).slice(0, LIMIT) });
};
const confirm = (reader, { bare = false } = {}) => (w, m) => {
  if (!knows(m, "K1") || m.gone.has(reader)) return;
  const { credential, got } = m.reads.get(reader) ?? { credential: undefined, got: [] };
  const [kind, id] = reader === "person" ? ["manual", `person ${w.seq}`] : ["applied", `${reader} yes`];
  const seen = seenBy(m, "K1", bare ? undefined : credential);
  putReport(m, { id, k: "K1", s: reader, kind, at: w.now(m), rev: null, seen, got });
  w.seq++;
};
const LINK = "L";
const setLink = (rel) => (w, m) => {
  if (m.gone.has("S") || m.gone.has("P")) return;
  const row = knows(m, LINK);
  if (!row) create(w, m, "link", LINK, { rel, removed: false }, { src: "set", rid: `id${w.seq}` });
  else if (row.src !== "set" || row.c.removed || row.c.rel !== rel)
    writeLocal(w, m, row, { rel, removed: false }, { src: "set" });
};
const removeLink = (w, m) => {
  const row = knows(m, LINK);
  if (row && !row.c.removed) writeLocal(w, m, row, { removed: true }, { src: "set" });
};
/** 收工：沒有關聯就建立；自動建立的「相關」升級成「接續」，沿用原列與時間；人決定過的不動。 */
const finalizeLink = (rel) => (w, m) => {
  if (m.gone.has("S") || m.gone.has("P")) return;
  const row = knows(m, LINK);
  if (!row) create(w, m, "link", LINK, { rel, removed: false }, { src: "auto", rid: `id${w.seq}` });
  else if (row.src === "auto" && row.c.rel === "related" && rel === "continues")
    writeLocal(w, m, row, { rel }, { src: "auto", at: row.at });
};
const voidEvidence = (voided) => (w, m) => {
  const row = knows(m, "E");
  if (row && row.c.voided !== voided) writeLocal(w, m, row, { voided });
};
/** 人選了決策整理成哪一筆知識；目標已經永久刪除就選不到。 */
const point = (k) => (w, m) => {
  const row = knows(m, "J");
  if (row && !m.gone.has(k)) writeLocal(w, m, row, { status: "promoted", k });
};
const reviewDecision = (status) => (w, m) => {
  const row = knows(m, "J");
  if (row) writeLocal(w, m, row, { status, k: null });
};
/** 永久刪除一筆知識：指向它的格清空，不是修改。 */
const deleteTarget = (k) => (w, m) => {
  if (m.gone.has("P")) return;
  m.gone.add(k);
  const row = knows(m, "J");
  if (row?.c.k === k) m.rows.set("J", { ...row, c: { ...row.c, k: null } });
};
const putDrawing = (w, m, id, place, text) =>
  create(w, m, "diagram", id, { drawn: text, voided: false }, { place, made: w.now(m) });
/** 重新收尾：每個位置要畫的東西；多的拿掉。圖表組變了，工作也算改了一次。 */
const finalizeWith = (names) => (w, m) => {
  const session = knows(m, "S");
  if (!session) return;
  const was = new Map(m.rows);
  const wanted = names(w, m);
  let h = session.h;
  for (const [place, name] of wanted.entries()) {
    const row = setOf(m.rows).find((one) => one.place === place);
    if (row?.c.drawn === name) continue;
    // 同一個位置換一張新的圖，不改原來那一列。
    if (row) m.rows.delete(row.id);
    putDrawing(w, m, `D${w.seq}.${place}`, place, name);
    h |= (row?.h ?? 0n) | [...m.rows.values()].at(-1).h;
  }
  for (const row of setOf(m.rows).slice(wanted.length)) {
    m.rows.delete(row.id);
    h |= row.h;
  }
  countSet(w, m, was, h);
};
function countSet(w, m, was, h = m.rows.get("S").h) {
  if (sameSet(was, m.rows)) return;
  const session = m.rows.get("S");
  const vv = wrong("a drawing changed is no change of its Session") ? session.vv : plusOne(session.vv, m.author);
  m.rows.set("S", { ...session, at: newest(w.now(m), session), vv, h: h | w.event() });
}
/** 加證據、加關聯只動工作的時間，不是修改。 */
const touch = (w, m) => {
  const session = knows(m, "S");
  if (session) m.rows.set("S", { ...session, at: newest(w.now(m), session) });
};
const movesTime = (act) => (w, m) => {
  const was = JSON.stringify([m.rows.get("E")?.vv, m.rows.get("L")?.vv]);
  act(w, m);
  if (was !== JSON.stringify([m.rows.get("E")?.vv, m.rows.get("L")?.vv])) touch(w, m);
};
/** 換一個出處：決策和工作都算改了一次。 */
const decide = (origin) => (w, m) => {
  const row = knows(m, "J");
  const session = knows(m, "S");
  if (!row || !session.c.lists || row.c.origin === origin) return;
  writeLocal(w, m, row, { origin });
  const h = m.rows.get("J").h;
  m.rows.set("J", { ...m.rows.get("J"), oh: row.oh | (h & ~row.h) });
  m.rows.set("S", { ...session, at: newest(w.now(m), session), vv: wrong("who decided is no change of the Session") ? session.vv : plusOne(session.vv, m.author), h: session.h | m.rows.get("J").oh | w.event() });
};
/** 收工沒列這條決策：沒人看過的刪掉，看過的留著。 */
const leaveOut = (w, m) => {
  const session = knows(m, "S");
  if (!session?.c.lists) return;
  const row = knows(m, "J");
  writeLocal(w, m, session, { lists: false });
  m.rows.set("S", { ...m.rows.get("S"), h: m.rows.get("S").h | (row?.oh ?? 0n) });
  if (row?.c.status === "open") m.rows.delete("J");
};
const firstDrawing = (m) => setOf(m.rows)[0];
const voidDrawing = (voided) => (w, m) => {
  const row = firstDrawing(m);
  if (!row || row.c.voided === voided) return;
  const was = new Map(m.rows);
  writeLocal(w, m, row, { voided });
  if (!wrong("a void is no change of the Session")) countSet(w, m, was, knows(m, "S").h | m.rows.get(row.id).h);
};
/** 遮蔽：改了字的列不留由舊內容算出的碼；圖改了，工作的碼也是由它算的。 */
const isGuessed = (row) => row.guessed || Object.keys(row.vv ?? {}).some(isFirstCode);
const forget = (m, id) => {
  // 1.7 沒有碼可留：升級時的碼由遮蔽後的字算。
  if (m.old) return;
  const row = m.rows.get(id);
  if (!wrong("what masks a row keeps its first code")) m.rows.set(id, { ...row, hidden: true, guessed: isGuessed(row), vv: without(row.vv, isFirstCode) });
};
const maskDrawing = (w, m) => {
  const row = firstDrawing(m);
  if (!row || row.c.drawn === MASKED) return;
  const was = new Map(m.rows);
  writeLocal(w, m, row, { drawn: MASKED });
  countSet(w, m, was, knows(m, "S").h | m.rows.get(row.id).h);
  for (const id of [row.id, "S"]) forget(m, id);
};
const editSession = (w, m) => {
  const row = knows(m, "S");
  if (row) writeLocal(w, m, row, { title: `t${w.seq}` });
};
const titleSession = (title) => (w, m) => {
  const row = knows(m, "S");
  if (row && row.c.title !== title) writeLocal(w, m, row, { title });
};
const cleanUp = (w, m) => {
  const row = knows(m, "I");
  if (!row || row.c.status === "done") return;
  writeLocal(w, m, row, { status: "done" });
  m.events.set(`e${w.seq}`, { id: `e${w.seq}`, owner: "I", source: "web", to: "done", at: w.now(m) });
};
const savePage = (w, m) => {
  if (!knows(m, "G")) return;
  m.events.set(`v${w.seq}`, { id: `v${w.seq}`, owner: "G", source: "agent", body: `b${w.seq}`, at: w.now(m) });
  w.seq++;
};
const deleteSession = (w, m) => {
  if (!m.rows.has("S")) return;
  m.gone.add("S");
  for (const row of [...m.rows.values()]) if (row.id === "S" || SESSION_CHILDREN.has(row.t)) m.rows.delete(row.id);
  for (const report of [...m.reports.values()]) if (report.s === "S") m.reports.delete(report.id);
  for (const event of [...m.events.values()]) if (!m.rows.has(event.owner)) m.events.delete(event.id);
  // 知識的來源 Session 欄被清空，不是修改。
  if (wrong("a cleared reference is a version"))
    for (const row of knowledgeOf(m.rows)) m.rows.set(row.id, { ...row, vv: plusOne(row.vv, m.author) });
};
const deleteProject = (w, m) => {
  m.gone.add("P");
  for (const part of [m.rows, m.reports, m.events]) part.clear();
};
const restore = (w, m) => {
  if (!m.before) return;
  const { old } = m;
  Object.assign(m, snapshot(m.before));
  if (!wrong("a restore keeps the author")) m.author = w.author();
  if (!old) upgrade(w, m);
};

const ACTIONS = {
  upgrade,
  "edit K1": editKnowledge("K1", (w) => ({ title: `t${w.seq}` })),
  "same edit K1": editKnowledge("K1", () => ({ title: "same" })),
  "secret edit K1": editKnowledge("K1", (w) => ({ title: `s${w.seq}` })),
  "archive K1": setStatus("K1", "archived"),
  "activate K1": setStatus("K1", "active"),
  "supersede K1": supersede("K1"),
  "archive newest": (w, m) => setStatus(newestKnowledge(m), "archived")(w, m),
  "activate newest": (w, m) => setStatus(newestKnowledge(m), "active")(w, m),
  "archive oldest fork": (w, m) => setStatus(oldestFork(m), "archived")(w, m),
  "activate oldest fork": (w, m) => setStatus(oldestFork(m), "active")(w, m),
  "S contradicts": contradict("S"),
  "X contradicts": contradict("X"),
  "Z contradicts": contradict("Z"),
  "X retracts": retract("X"),
  "Y reads": read("Y"),
  "Y applies": confirm("Y"),
  "Y applies bare": confirm("Y", { bare: true }),
  "person reads": read("person"),
  "person confirms": confirm("person"),
  "link continues": movesTime(setLink("continues")),
  "link related": movesTime(setLink("related")),
  "remove link": movesTime(removeLink),
  "finalize link": movesTime(finalizeLink("related")),
  "finalize continues": movesTime(finalizeLink("continues")),
  "void E": movesTime(voidEvidence(true)),
  "unvoid E": movesTime(voidEvidence(false)),
  "clean up I": cleanUp,
  "save page": savePage,
  "point J at N1": point("N1"),
  "point J at N2": point("N2"),
  // 推翻審核：狀態回到待審，審核時間留著，所以不是沒人看過的。
  "reopen J": reviewDecision("reopened"),
  "reject J": reviewDecision("rejected"),
  "J by a person": decide("person"),
  "J by the Agent": decide("agent"),
  "leave J out": leaveOut,
  "delete N1": deleteTarget("N1"),
  "redraw D": finalizeWith((w, m) => [`d${w.seq}`, ...setOf(m.rows).slice(1).map((row) => row.c.drawn)]),
  "draw D alike": finalizeWith((w, m) => ["alike", ...setOf(m.rows).slice(1).map((row) => row.c.drawn)]),
  "draw one more": finalizeWith((w, m) => [...setOf(m.rows).map((row) => row.c.drawn), `d${w.seq}`].slice(0, 2)),
  "draw one less": finalizeWith((_w, m) => setOf(m.rows).slice(0, -1).map((row) => row.c.drawn)),
  "void D": voidDrawing("r"),
  "void D otherwise": voidDrawing("q"),
  "unvoid D": voidDrawing(false),
  "mask D": maskDrawing,
  "edit S": editSession,
  "title S anew": titleSession("new"),
  "title S back": titleSession("t"),
  "delete S": deleteSession,
  "delete project": deleteProject,
};
const newestKnowledge = (m) => knowledgeOf(m.rows).at(-1)?.id;
const oldestFork = (m) => knowledgeOf(m.rows).find((row) => row.c.sup !== null)?.id;

const IMPORTS = {
  import: {},
  "import, answer local": { answers: "local" },
  "import, answer file": { answers: "file" },
  "import only new": { onlyNew: true },
  "import old copy": { from: "before" },
  "import, take back": { takeBack: true },
  "import old copy, take back": { from: "before", takeBack: true },
};

// ---------------------------------------------------------------- 檢查：只看內容、列出了什麼、與 h
class Fault extends Error {}
const fault = (kind, detail) => {
  throw new Fault(`${kind}: ${detail}`);
};
const within = (x, y) => (x & ~y) === 0n;
const sameTruth = (x, y) => {
  if (x.t === "decision" && x.c.status === y.c.status && (x.c.k === null || y.c.k === null)) return true;
  return JSON.stringify(x.c) === JSON.stringify(y.c) && (x.t !== "link" || (x.src === "set") === (y.src === "set"));
};

const bitsOf = (h) => [...h.toString(2)].reverse().flatMap((bit, at) => (bit === "1" ? [BigInt(at)] : []));
const madeIn = (w, row, h) => bitsOf(h).map((at) => ({ bit: 1n << at, ...w.made.get(`${row.id} ${at}`) }));

/** 這台的規則會改掉的字，這台看不到差別。 */
const saysSame = (m) => (x, y) => sameTruth({ ...x.row, c: rewritten(m, x.row.c) }, { ...y.row, c: rewritten(m, y.row.c) });
const drawsSame = (x, y) => same(x.set, y.set);

/**
 * `row` 裡 `other` 沒看過、又一定要問的修改。1.8 計過次的（含回答）都要問。1.7 的那次 e 可以不提，只有在 `other` 看過寫同樣內容的
 * 一次 i，而且兩邊都知道的裡面，i 的依據不比 e 少：先看過別人的內容才改掉它的，不能拿更早寫的同樣的字抵。
 */
function unseenIn(w, row, other, alike) {
  let missing = row.h & ~other.h;
  const seen = missing === 0n ? [] : madeIn(w, row, other.h).filter((i) => i.row);
  for (const e of madeIn(w, row, missing & ~w.counted)) {
    if (!e.row || !seen.some((i) => alike(i, e) && (e.base & ~i.base & ~i.bit & other.h) === 0n)) continue;
    missing &= ~(e.bit | (e.base & ~w.counted));
  }
  return missing;
}

/** 錯版用的：這一列說的，和兩邊都看過的最後一次修改之後一樣。 */
function saidBefore(w, m, row, other) {
  const start = madeIn(w, row, row.h & other.h).at(-1);
  return start?.row !== undefined && sameTruth({ ...start.row, c: rewritten(m, start.row.c) }, row);
}

const tally = () => ({ steps: 0, imports: 0, questions: 0, unknown: 0, blankQuestions: 0, needless: 0, faults: new Map(), first: undefined });

/** 列出來的列：回答之前不可以動；能證明先後的不必問。 */
function checkAsked(before, file, after, asked, how, count) {
  if (!how.answers && !sameTruth(before, after)) fault("changed before an answer", file.id);
  if (asked === "unknown") {
    const alike = file.t === "knowledge" && file.c.title === before.c.title && shown(file) === shown(before);
    count.unknown += 1;
    count.blankQuestions += Number(alike);
  }
  const known = within(before.h, file.h) || within(file.h, before.h);
  // 第一個碼說的是「有這一份」，不是「有人改過」，所以碰過舊檔的列可以多問；沒碰過的不行。
  const guessed = [before, file].some(isGuessed) || file.vv === undefined;
  if (known && ["equal", "diverged"].includes(asked) && !guessed) fault("asked though the order is known", file.id);
  if (known) count.needless += 1;
  if (asked === "diverged" && (before.h & file.h) === 0n) fault("says what nobody knows", file.id);
}

/** 沒有列出來的列：只能是能證明的後者；證明不了的只有關聯可以取 max（兩邊都是人的決定的除外）。 */
function checkUntold(w, m, before, file, after) {
  const here = unseenIn(w, file, before, saysSame(m)) === 0n;
  const there = unseenIn(w, before, file, saysSame(m)) === 0n;
  if (here || there) {
    if (!(here && sameTruth(before, after)) && !(there && sameTruth(file, after)))
      fault(here ? "silent loss" : "a later change stayed out", here ? `${file.id}: a later local change went` : file.id);
    return;
  }
  const explicit = file.src === "set" && before.src === "set";
  if (file.t !== "link" || explicit) fault("silent loss", `${file.id}: both changed and nobody was told`);
  if (!sameTruth(after, rightLink(before, file))) fault("silent loss", "the link is not the maximum");
}

/** 每一列：兩邊的修改都還在，或者列出來了。 */
function checkRow(w, m, before, file, after, asked, how, count) {
  if (!sameTruth(before, file)) {
    if (asked) checkAsked(before, file, after, asked, how, count);
    else checkUntold(w, m, before, file, after);
  } else if (!asked && !sameTruth(before, after)) {
    fault("silent loss", `${file.id} changed though both were alike`);
  }
}

/** 工作自己的歷史：誰決定的由 `checkDecision` 判，不在這裡再算一次。 */
const withoutOrigins = (w, session) => session && { ...session, h: session.h & ~w.origins };

/** 收尾圖表組：拿掉的、沒進來的，都要是另一邊看過的，或工作列出來了；列出來時整組不動。 */
function checkSet(w, before, file, m, asked, how) {
  const [here, theirs, after] = [withoutOrigins(w, before.rows.get("S")), withoutOrigins(w, file.rows.get("S")), m.rows.get("S")];
  if (!here || !theirs || !after || how.answers) return;
  const stays = sameSet(before.rows, m.rows);
  if (asked.has("S")) {
    if (!stays) fault("changed before an answer", "a drawing");
    return;
  }
  // 工作的次數含檔案的，就是說看過了：檔案多出來的修改不能還有一張圖沒進來。
  if (covers(after.vv, theirs.vv ?? {}) && !covers(here.vv, theirs.vv ?? {}) && !sameSet(m.rows, file.rows))
    fault("counted as seen while a drawing is not", "S");
  if (!sameSet(m.rows, file.rows) && unseenIn(w, theirs, here, drawsSame) !== 0n) fault("the set is not that of the Session that won", "S");
  const drawnNow = drawn(m.rows);
  for (const [i, row] of setOf(before.rows).entries())
    if (!drawnNow.some((now) => same(now, drawn(before.rows)[i])) && !within(row.h, theirs.h)) fault("silent loss", `${row.id}: a change of the drawing went with it`);
}

/** 誰決定的：這裡改過、檔案的工作沒看過的，不能沒說就不見或換掉。 */
function checkDecision(before, file, m, asked, how) {
  const [here, theirs] = [before.rows.get("J"), file.rows.get("S")];
  if (!here || !theirs || !m.rows.has("S") || how.answers || within(here.oh, theirs.h | (file.rows.get("J")?.h ?? 0n)) || asked.has("S") || asked.has("J")) return;
  if (m.rows.get("J")?.c.origin !== here.c.origin) fault("silent loss", "J: who decided went");
}

/** 還沒回答的，不算看過：工作的歷史合併了，也不含檔案那邊是誰決定的。 */
function unlearnDecision(before, file, m) {
  const [here, session] = [before.rows.get("S"), m.rows.get("S")];
  const theirs = file.rows.get("J").oh & ~before.rows.get("J").oh;
  if (here && session) m.rows.set("S", { ...session, h: here.h | (session.h & ~theirs) });
}

/** 每一台都有人留著一個版本，匯入之後卻一個也不剩：要列出來。 */
function checkOneLeft(before, file, m, made, how) {
  const active = (rows, u) => below(rows, u).filter((id) => rows.get(id).c.own === "active").length > 0;
  for (const { id: u } of knowledgeOf(m.rows)) {
    const lost = active(before.rows, u) && active(file.rows, u) && !active(m.rows, u);
    const told = made.questions.some(({ reason, ids }) => reason === "opposed" && ids.some((id) => id === u || below(m.rows, u).includes(id)));
    if (lost && !told && !how.answers) fault("no version is left in force", u);
  }
}

function checkSettled(m) {
  if (inDoubt(m, "K1")) return;
  const heard = confirmations(m, "K1");
  for (const d of contradictions(m, "K1")) {
    const byOldRule = heard.some((e) => e.seen === null && e.at >= d.at);
    if (!byOldRule && !heard.some((e) => e.got?.includes(d.s))) fault("settled unseen", `${d.s} was never delivered`);
  }
}
/** 沒列著、也沒人看過的決策：留著或刪掉，誰都看不出來（產品的 `placeDecisions` 兩種都會有）。 */
const unseen = (m, row) => row.id === "J" && row.c.status === "open" && !m.rows.get("S")?.c.lists;
const visible = (m) =>
  JSON.stringify([
    [...m.rows.values()].filter((row) => !unseen(m, row)).sort((x, y) => (x.id < y.id ? -1 : 1)).map((row) => ({ ...row, h: undefined, guessed: undefined, hidden: undefined, oh: undefined })),
    [...m.reports.values()].sort((x, y) => (x.id < y.id ? -1 : 1)),
    [...m.events.keys()].sort(),
    [...m.gone].sort(),
  ]);

function checkImport(w, index, file, how, count) {
  const m = w.machines[index];
  const before = snapshot(m);
  const second = w.clone();
  const made = importFile(w, m, file, how);
  count.imports += 1;
  count.questions += made.questions.length;
  const asked = new Map(made.newer.map((id) => [id, "newer"]));
  for (const { ids, reason } of made.questions) for (const id of ids) asked.set(id, reason);
  for (const row of file.rows.values()) {
    // 圖是工作的一部分：由 `checkSet` 照工作的歷史判。
    if (blocked(m, row) || row.t === "diagram") continue;
    const session = row.id === "S";
    const local = session ? withoutOrigins(w, before.rows.get("S")) : before.rows.get(row.id);
    const told = asked.get(row.id);
    // 這台的規則會改掉的字，這台看不到差別。
    const read = { ...(session ? withoutOrigins(w, row) : row), c: rewritten(m, row.c) };
    if (local && m.rows.has(row.id)) checkRow(w, m, local, read, m.rows.get(row.id), told, how, count);
    if (!m.rows.has(row.id) && row.id !== "J") fault("silent loss", `${row.id} was not added`);
  }
  checkSet(w, before, file, m, asked, how);
  checkDecision(before, file, m, asked, how);
  if (asked.has("J") && !how.answers) unlearnDecision(before, file, m);
  checkOneLeft(before, file, m, made, how);
  for (const event of file.events.values())
    if (m.rows.has(event.owner) && !m.events.has(event.id)) fault("silent loss", `${event.id} was refused`);
  importFile(second, second.machines[index], file, { ...how, path: "file" });
  if (visible(second.machines[index]) !== visible(m)) fault("the two import paths differ", m.name);
  const again = w.clone();
  const repeat = importFile(again, again.machines[index], file, { onlyNew: how.onlyNew });
  if (visible(again.machines[index]) !== visible(m)) fault("the same file again changed something", m.name);
  // 已接受的代價：人藏過字的列不留原文的碼，含原文的舊檔再匯會再問。
  const hidden = repeat.questions.every(({ ids }) => ids.some((id) => m.rows.get(id)?.hidden));
  if (how.answers && repeat.questions.length > 0 && !hidden)
    fault("an answered question came back", m.name);
}

/** 顯示的狀態就是公式算出來的，自己的狀態沒有被推導蓋掉。 */
function checkHeld(m) {
  for (const row of knowledgeOf(m.rows))
    if (row.held !== (row.c.own === "active" && aliveBelow(m.rows, row.id))) fault("held is not the formula", row.id);
}

/** 沒有人回答也沒有人再改，互匯幾輪之後，次數和內容都不再變。 */
function checkRests(world) {
  const w = world.clone();
  for (const m of w.machines) upgrade(w, m);
  const here = w.machines.filter((m) => !m.gone.has("P"));
  const round = () => {
    for (const to of here) for (const from of here) if (to !== from) importFile(w, to, exported(from));
    return here.map(visible).join();
  };
  for (let time = 0; time < 4; time += 1) round();
  if (round() !== round()) fault("exchanges do not come to rest", here.map(({ name }) => name).join());
}

/** 答完各台相同：一直互匯並回答到沒有變更；刪掉專案的電腦不算，任一台刪掉的 Session 底下的列不算。 */
function checkConverges(world, choice) {
  const w = world.clone();
  for (const m of w.machines) upgrade(w, m);
  const here = w.machines.flatMap((m, i) => (m.gone.has("P") ? [] : [i]));
  const round = () => {
    const was = here.map((i) => visible(w.machines[i])).join();
    for (const to of here)
      for (const from of here)
        if (to !== from) {
          importFile(w, w.machines[to], exported(w.machines[from]), { answers: choice });
        }
    return was !== here.map((i) => visible(w.machines[i])).join();
  };
  let left = 10;
  while (round() && left > 0) left -= 1;
  if (left === 0) fault("answers do not settle", choice);
  const noSession = here.some((i) => w.machines[i].gone.has("S"));
  const targetGone = here.some((i) => w.machines[i].gone.has("N1"));
  // 這裡有一台會遮蔽：字用遮蔽後的比，只有它不聯集次數。
  const masker = here.map((i) => w.machines[i]).find(({ redacts }) => redacts);
  const said = (row) => (masker ? rewritten(masker, row.c) : row.c);
  const counted = (row) => (masker && here.some((i) => w.machines[i].rows.has(row.id) && said(w.machines[i].rows.get(row.id)) !== w.machines[i].rows.get(row.id).c) ? undefined : row.vv);
  // 藏過字的列不留原文的碼，別台可以有。
  const hides = (id) => here.some((i) => w.machines[i].rows.get(id)?.hidden);
  const view = (m) =>
    JSON.stringify([
      [...m.rows.values()]
        .filter((row) => !unseen(m, row) && (!noSession || !(row.id === "S" || SESSION_CHILDREN.has(row.t))))
        .sort((x, y) => (x.place ?? 0) - (y.place ?? 0) || (x.id < y.id ? -1 : 1))
        .map((row) => row.t === "diagram" ? [row.place, row.c] : [row.id, targetGone ? { ...said(row), k: undefined } : said(row), hides(row.id) ? without(row.vv, isFirstCode) : counted(row), row.held, row.rid]),
      noSession ? "" : inDoubt(m, "K1"),
      versionsOf(m, "G").map(({ id }) => id),
    ]);
  const views = here.map((i) => view(w.machines[i]));
  if (new Set(views).size > 1) fault("the computers differ after every answer", `${choice}\n${views.join("\n")}`);
}

// ---------------------------------------------------------------- 一步
/** 步驟的寫法："A: edit K1"、"A<-B: import"、"A: restore"、"B: save file"、"A<-0: import"（存下的第 0 份檔案）。 */
function step(w, name, count) {
  const [place, action] = name.split(": ");
  const [to, from] = place.split("<-");
  const index = "ABC".indexOf(to);
  const m = w.machines[index];
  const [first, counts] = [w.seq, !m.old];
  count.steps += 1;
  if (action === "save file") {
    const file = exported(m);
    if (file) w.saved = [...w.saved, file].slice(-4);
    return;
  }
  if (action === "restore") restore(w, m);
  else if (from === undefined) {
    m.before = snapshot(m);
    ACTIONS[action](w, m);
    settleHeld(m);
  } else {
    const how = IMPORTS[action];
    const source = "ABC".includes(from) ? w.machines["ABC".indexOf(from)] : undefined;
    let file = source ? (how.from === "before" ? source.before : exported(source)) : w.saved[Number(from)];
    if (!file || file.gone.has("P")) return;
    if (source && how.from === "before" && file.old) file = oldFormat(file);
    m.before = snapshot(m);
    if (m.old) importInOld(m, file);
    else checkImport(w, index, file, how, count);
  }
  if (counts) w.counted |= (1n << BigInt(w.seq)) - (1n << BigInt(first));
  w.note(first);
  checkHeld(m);
  checkSettled(m);
}
function record(count, error, path) {
  if (!(error instanceof Fault)) throw error;
  const kind = error.message.split(":")[0];
  count.faults.set(kind, (count.faults.get(kind) ?? 0) + 1);
  if (!count.first || path.length < count.first.path.length) count.first = { path: [...path], message: error.message };
}

// ---------------------------------------------------------------- 兩台窮舉
const BOTH = ["import", "import, answer local", "import, answer file"];
const PLAIN = [{}, { upgraded: true }, { apart: true }];
/** 有電腦還在 1.7。 */
const OLD = [{ old: "AB" }, { apart: true }];
const ALPHABETS = {
  // 接合：每一種規則各出最能碰到別人的動作。
  joined: {
    depth: 4,
    starts: PLAIN,
    actions: [
      ...["edit K1", "supersede K1", "archive newest", "S contradicts", "Y reads", "Y applies"],
      ...["link continues", "remove link", "void E", "delete S", "delete project", "restore"],
    ],
    imports: ["import", "import, answer file", "import, take back"],
  },
  versions: {
    depth: 5,
    starts: PLAIN,
    actions: ["edit K1", "same edit K1", "restore"],
    imports: [...BOTH, "import old copy"],
  },
  chains: {
    depth: 5,
    starts: [{ forked: true }, {}],
    actions: ["edit K1", "supersede K1", "archive newest", "activate newest", "archive oldest fork"],
    imports: BOTH,
  },
  seen: {
    depth: 5,
    starts: [{}],
    actions: [
      ...["S contradicts", "X contradicts", "X retracts", "Y reads", "Y applies"],
      ...["person reads", "person confirms", "delete S"],
    ],
    imports: ["import"],
  },
  cut: {
    depth: 5,
    starts: [{}],
    actions: ["S contradicts", "X contradicts", "Z contradicts", "Y reads", "Y applies"],
    imports: ["import"],
  },
  links: {
    depth: 5,
    starts: PLAIN,
    actions: ["link continues", "link related", "remove link", "finalize link", "finalize continues"],
    imports: BOTH,
  },
  picks: {
    depth: 5,
    starts: PLAIN,
    actions: ["point J at N1", "point J at N2", "reopen J", "reject J", "delete N1"],
    imports: BOTH,
  },
  drawings: {
    depth: 5,
    starts: [...PLAIN, { redrawn: true }],
    actions: ["redraw D", "draw one less", "void D", "unvoid D", "edit S"],
    imports: BOTH,
  },
  "more drawings": {
    depth: 5,
    starts: [{}, { upgraded: true }],
    actions: ["draw one more", "draw one less", "void D", "mask D"],
    imports: ["import", "import, answer file", "import old copy"],
  },
  "old rows": { depth: 6, starts: OLD, actions: ["void E", "unvoid E", "upgrade"], imports: ["import", "import, answer local", "import, answer file"] },
  "old Sessions": { depth: 6, starts: OLD, actions: ["title S anew", "title S back", "upgrade"], imports: ["import", "import, answer local", "import, answer file"] },
  "old drawings": { depth: 6, starts: OLD, actions: ["void D", "unvoid D", "upgrade"], imports: ["import", "import, answer file"] },
  "old links": { depth: 5, starts: OLD, actions: ["link continues", "remove link", "finalize link", "upgrade"], imports: BOTH },
  "who decided": {
    depth: 5,
    starts: [...PLAIN, { old: "AB" }],
    actions: ["J by a person", "J by the Agent", "leave J out", "reject J", "edit S", "upgrade"],
    imports: ["import", "import, answer file"],
  },
  restores: { depth: 7, starts: [{}], actions: ["edit K1", "restore"], imports: ["import"] },
  deletion: { depth: 5, starts: PLAIN, actions: ["edit K1", "void E", "delete S", "delete project"], imports: [...BOTH, "import, take back"] },
  "taking back": {
    depth: 7,
    starts: [{}],
    actions: ["edit K1", "delete project"],
    imports: ["import", "import old copy, take back"],
  },
};
const stepsOf = ({ actions, imports }) => [
  ...["A", "B"].flatMap((m) => actions.map((action) => `${m}: ${action}`)),
  ...["A<-B", "B<-A"].flatMap((pair) => imports.map((action) => `${pair}: ${action}`)),
];
/** 一步沒有改變任何東西時，後面的歷史較短的那一條已經走過，不再往下。 */
const stateOf = (w) => w.machines.map((m) => visible(m) + m.author + JSON.stringify([...m.reads])).join("|");

function exhaust(alphabet, depth, count, { part = 0, parts = 1 } = {}) {
  const steps = stepsOf(alphabet);
  const settled = new Set();
  const walk = (w, path, state) => {
    if (path.length === depth) return;
    steps.forEach((name, i) => {
      if (path.length === 1 && i % parts !== part) return;
      const next = w.clone();
      path.push(name);
      try {
        step(next, name, count);
        const reached = stateOf(next);
        if (reached !== state) {
          if (!settled.has(reached)) {
            checkRests(next);
            for (const choice of ["local", "file"]) checkConverges(next, choice);
          }
          settled.add(reached);
          walk(next, path, reached);
        }
      } catch (error) {
        record(count, error, path);
      }
      path.pop();
    });
  };
  for (const start of alphabet.starts) {
    const w = World.start(2, start);
    walk(w, [], stateOf(w));
  }
}

// ---------------------------------------------------------------- 三台隨機
export function random(seed) {
  let state = seed >>> 0;
  return (below_) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), state | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below_;
  };
}
const LENGTH = 30;
function randomStep(pick, w) {
  const to = pick(3);
  const roll = pick(100);
  const names = Object.keys(ACTIONS);
  if (roll < 50) {
    const action = names[pick(names.length)];
    // 刪專案、刪 Session 太常發生就沒有別的可看。
    return action.startsWith("delete") && pick(4) > 0 ? undefined : `${"ABC"[to]}: ${action}`;
  }
  if (roll < 55) return `${"ABC"[to]}: restore`;
  if (roll < 60) return `${"ABC"[to]}: save file`;
  const from = pick(4) === 0 && w.saved.length > 0 ? pick(w.saved.length) : "ABC"[(to + 1 + pick(2)) % 3];
  const kinds = Object.keys(IMPORTS);
  const action = w.machines[to].gone.has("P") ? "import, take back" : kinds[pick(kinds.length)];
  return `${"ABC"[to]}<-${from}: ${action}`;
}
function randomHistories(from, histories, count) {
  for (let seed = from; seed < from + histories; seed += 1) {
    const pick = random(seed);
    const w = World.start(3, { old: ["", "", "A", "AB", "ABC"][pick(5)], upgraded: pick(4) === 0, apart: pick(4) === 0, forked: pick(2) === 0, redacts: pick(4) === 0, skew: [0, pick(3) * 40, 0] });
    const path = [];
    try {
      while (path.length < LENGTH) {
        const name = randomStep(pick, w);
        if (!name) continue;
        path.push(name);
        step(w, name, count);
      }
      checkRests(w);
      for (const choice of ["local", "file"]) checkConverges(w, choice);
    } catch (error) {
      record(count, error, path);
    }
  }
}

/**
 * 憑證規則多問幾次：三台照平常的順序工作。一個 Session 開始時讀知識，做完才回報用過；中間別人可能反駁、收回、匯入。
 * `carried`：一百次回報裡帶憑證的次數。只算回報當下有反駁的那些。
 */
const askTally = () => ({ uses: 0, byTime: 0, byTimeUnseen: 0, settled: 0, neededAgain: 0, extraNoCredential: 0, extraChanged: 0 });
function countUse(m, reader, carries, asks) {
  const now = idsIn(contradictions(m, "K1"));
  if (now.length === 0 || now.includes(reader)) return;
  const { credential, got } = m.reads.get(reader) ?? { credential: undefined, got: [] };
  const delivered = now.every((id) => got.includes(id));
  const settled = carries && credential !== undefined && credential === credentialOf("K1", contradictions(m, "K1"));
  asks.uses += 1;
  asks.byTime += 1; // 時間規則：回報晚於反駁，全部結清
  asks.byTimeUnseen += Number(!delivered);
  asks.settled += Number(settled);
  asks.neededAgain += Number(!delivered);
  asks.extraNoCredential += Number(delivered && !carries);
  asks.extraChanged += Number(delivered && carries && !settled);
}
function measureAsks(carried, histories) {
  const asks = askTally();
  for (let seed = 1; seed <= histories; seed += 1) {
    const pick = random(seed);
    const w = World.start(3);
    const working = [undefined, undefined, undefined];
    for (let turn = 0; turn < 60; turn += 1) {
      const at = pick(3);
      const m = w.machines[at];
      const roll = pick(100);
      if (roll < 15) importFile(w, m, exported(w.machines[(at + 1 + pick(2)) % 3]));
      else if (roll < 22) contradict(`c${turn}`)(w, m);
      else if (roll < 25 && contradictions(m, "K1").length > 0) retract(contradictions(m, "K1")[0].s)(w, m);
      else if (working[at] === undefined) {
        working[at] = `s${turn}`;
        read(working[at])(w, m);
      } else {
        const carries = pick(100) < carried;
        countUse(m, working[at], carries, asks);
        confirm(working[at], { bare: !carries })(w, m);
        working[at] = undefined;
      }
    }
  }
  return asks;
}

// ---------------------------------------------------------------- 錯版
/** 名稱 → 窮舉哪一組、多深。沒有寫的只看隨機歷史與直接情境。 */
const WRONG = {
  "divergence takes the later": ["versions", 4],
  "an answer takes one side's vector": ["versions", 4],
  "a restore keeps the author": ["restores", 6],
  "taking back keeps the author": ["taking back", 7],
  "the derived archive is a version": ["chains", 5],
  "the shown status is the content": ["chains", 4],
  "opposite verdicts are not looked for": ["chains", 4],
  "only one row of the group is held": ["chains", 4],
  "the same content keeps its own vector": ["versions", 4],
  "a cleared reference is a version": ["deletion", 4],
  "an unproved copy is older": ["versions", 4],
  "no common author says both changed": ["versions", 4],
  "an upgrade counts under this computer": ["versions", 4],
  "the first code leaves out the time": ["old rows", 5],
  "what a decision points to is no content": ["picks", 4],
  "a pick deleted here is compared as empty": ["picks", 4],
  "a drawing changed is no change of its Session": ["drawings", 4],
  "Sessions alike in text are alike": ["drawings", 4],
  "a void is no part of the drawings": ["drawings", 4],
  "a void is no change of the Session": ["drawings", 4],
  "the drawings here stay beside the file's": ["drawings", 4],
  "the first code leaves out the drawings": ["old drawings", 5],
  "what masks a row keeps its first code": undefined,
  "the first code of a Session leaves out the time": ["old Sessions", 5],
  "the first code leaves out who decided": ["who decided", 4],
  "who decided is no change of the Session": ["who decided", 4],
  "a decision taken in counts nothing on its Session": ["who decided", 5],
  "a decision asked about counts on its Session": ["who decided", 4],
  "a decision asked about is compared with its Session": ["who decided", 4],
  "an answer that keeps who decided counts nothing on its Session": ["who decided", 4],
  "a Session of which a decision is asked about joins the counts": ["who decided", 5],
  "a difference from before the upgrade is asked about twice": ["who decided", 5],
  "an answered decision counts nothing on its Session": ["who decided", 4],
  "every first code is compared": ["old rows", 5],
  "a first code in common settles all the others": undefined,
  "an author in common settles the first codes": undefined,
  "the side that says again what both knew gives way": ["versions", 4],
  "an answer brings the code of hidden words back": undefined,
  "a masked row keeps the file's first code": undefined,
  "a new masked row counts a change here": undefined,
  "alike only after masking takes the counts": undefined,
  "a person's link is alike to an automatic one": undefined,
  "a link kept by its rule counts nothing": ["links", 4],
  "a link taken by its rule counts nothing": ["links", 5],
  "a Session is compared before its decisions": undefined,
  "a rewritten row is applied": undefined,
  "a Session counts who decided as seen while the decision stays out": undefined,
  "links compare times before vectors": ["links", 4],
  "an answered link keeps its time": undefined,
  "links of an old file compare times": ["links", 4],
  "what a link says comes before who said it": ["links", 4],
  "the latest automatic link wins": undefined,
  "automatic links compare times only": ["links", 4],
  "the credential omits the Sessions of N(k)": ["seen", 5],
  "a cut list still gives a credential": ["cut", 5],
  "a use without a credential has seen all": ["seen", 4],
  "a later use settles unseen (rule as written)": ["seen", 4],
  "the streamed rows drop the vector": ["versions", 4],
  "the streamed rows drop an event's source": undefined,
};

// ---------------------------------------------------------------- 直接情境
function expect(name, real, wanted) {
  const [x, y] = [JSON.stringify(real), JSON.stringify(wanted)];
  if (x !== y) fault(name, `${x} instead of ${y}`);
}
/** 走一串步驟，回傳世界。 */
function walked(names, { count = tally(), ...start } = {}) {
  const w = World.start(2, start);
  for (const name of names) step(w, name, count);
  return w;
}
const [ONE, TWO] = [(w) => w.machines[0], (w) => w.machines[1]];
const SCENES = {
  "#536 a newer import of an older file voids nothing again": () => {
    const names = ["A: void E", "A: save file", "A: unvoid E", "A<-0: import"];
    const count = tally();
    expect("evidence", ONE(walked(names, { count })).rows.get("E").c.voided, false);
    expect("questions", count.questions, 0);
  },
  "#536 the same with a file from before the vectors": () => {
    const count = tally();
    const names = ["A: void E", "A: save file", "A: upgrade", "A: unvoid E", "A<-0: import"];
    expect("evidence", ONE(walked(names, { count, old: "A" })).rows.get("E").c.voided, false);
    expect("questions", count.questions, 0);
  },
  "#534 a cleanup's audit event arrives by both import paths": () => {
    const w = walked(["B: clean up I", "A<-B: import"]);
    expect("events", [...ONE(w).events.values()].map(({ source, to }) => [source, to]), [["web", "done"]]);
    expect("item", ONE(w).rows.get("I").c.status, "done");
  },
  "#588 a page's body is its newest version on both computers, and a resend writes nothing": () => {
    const w = walked(["A: save page", "B: save page", "A: save page", "A<-B: import", "B<-A: import", "A<-B: import"]);
    const said = w.machines.map((m) => versionsOf(m, "G").map(({ body }, i) => [i + 1, body]));
    expect("versions", said[0], said[1]);
    expect("count", said[0].length, 3);
  },
  "#466 #471 the same link made on both computers is one row and no question": () => {
    const count = tally();
    const names = ["A: link related", "B: link related", "A<-B: import", "B<-A: import", "A<-B: import"];
    const w = walked(names, { count });
    expect("questions", count.questions, 0);
    expect("one ID", ONE(w).rows.get("L").rid, TWO(w).rows.get("L").rid);
  },
  "#613 a finalize says more of an automatic link, never of a person's": () => {
    const said = (names, m = ONE) => (({ c, src, at }) => [c.rel, src, at])(m(walked(names)).rows.get("L"));
    const both = ["A: finalize link", "B: finalize continues"];
    expect("later continues", said([...both, "A<-B: import"]).slice(0, 2), ["continues", "auto"]);
    expect("the other way", said([...both, "A<-B: import", "B<-A: import"], TWO), said([...both, "A<-B: import"]));
    expect("in place", said(["A: finalize link", "A: finalize continues"])[2], said(["A: finalize link"])[2]);
    expect("a person's", said(["A: link related", "B: finalize continues", "A<-B: import"]).slice(0, 2), ["related", "set"]);
    const alike = ["A: finalize link", "B: finalize link", "A<-B: import"];
    expect("the earliest", said(alike)[2], said(["A: finalize link"])[2]);
  },
  "an answered link is later than both copies": () => {
    const apart = ["B: link related", "A: link continues"];
    const time = (names, m) => m(walked(names)).rows.get("L").at;
    const answered = time([...apart, "B<-A: import, answer local"], TWO);
    expect("later", answered > Math.max(time(apart, ONE), time(apart, TWO)), true);
  },
  "an answered link stands against an old file with a later time": () => {
    const w = walked(["A: link related", "B: link continues", "A<-B: import, answer local", "A<-B: import"], { old: "B" });
    expect("link", ONE(w).rows.get("L").c.rel, "related");
  },
  "a decision pointed at other Knowledge arrives, and asks where both computers pointed it elsewhere": () => {
    const count = tally();
    const w = walked(["A: point J at N1", "B<-A: import", "A: point J at N2", "B<-A: import"], { count });
    expect("points at", [TWO(w).rows.get("J").c.k, count.questions], ["N2", 0]);
    for (const name of ["A: point J at N1", "B: reject J", "A<-B: import"]) step(w, name, count);
    expect("stays", [ONE(w).rows.get("J").c.k, count.questions], ["N1", 1]);
  },
  "what is deleted for good empties a decision without changing it": () => {
    const count = tally();
    const w = walked(["A: point J at N1", "B<-A: import", "A: delete N1", "B<-A: import", "A<-B: import"], { count });
    expect("points at", w.machines.map((m) => m.rows.get("J").c.k), [null, "N1"]);
    expect("questions", count.questions, 0);
  },
  "a diagram drawn again by the same finalize arrives": () => {
    const w = walked(["A: redraw D", "B<-A: import"]);
    expect("drawn", drawn(TWO(w).rows), drawn(ONE(w).rows));
  },
  "a computer that only sends keeps being followed after the upgrade": () => {
    const count = tally();
    const w = walked(["B<-A: import", "A: edit K1", "B<-A: import", "A: edit K1", "B<-A: import"], { count, upgraded: true });
    expect("title", [TWO(w).rows.get("K1").c.title, count.questions], [ONE(w).rows.get("K1").c.title, 0]);
  },
  "copies apart before the upgrade are listed as of unknown order": () => {
    const w = World.start(2, { apart: true });
    const { questions } = importFile(w, TWO(w), exported(ONE(w)));
    expect("reasons", questions.map(({ reason, ids }) => [ids[0], reason]), [["K1", "unknown"], ["E", "unknown"], ["J", "unknown"]]);
  },
  "an older version's file that went back to an earlier content is listed": () => {
    const count = tally();
    const names = ["A: void E", "B<-A: import, answer file", "A: unvoid E", "B<-A: import"];
    walked(names, { count, old: "A" });
    expect("questions", count.questions, 2);
  },
  "a Session an older version changed and changed back is listed": () => {
    const count = tally();
    const names = ["A: title S anew", "B<-A: import, answer file", "A: title S back", "B<-A: import"];
    walked(names, { count, old: "A" });
    expect("questions", count.questions, 2);
  },
  "an older version's file sent again asks nothing after the answer": () => {
    const count = tally();
    const names = ["A: title S anew", "B<-A: import, answer local", "B<-A: import"];
    walked(names, { count, old: "A" });
    expect("questions", count.questions, 1);
  },
  "one computer only sends its drawings: nothing is asked": () => {
    const count = tally();
    const names = ["draw one more", "redraw D", "draw one less", "draw one more", "edit S", "void D", "unvoid D", "draw one more"];
    const w = walked(names.flatMap((name) => [`A: ${name}`, "B<-A: import"]), { count });
    expect("questions", count.questions, 0);
    expect("drawn", drawn(TWO(w).rows), drawn(ONE(w).rows));
  },
  "a title changed there and a drawing added here are both listed or both kept": () => {
    const w = walked(["A: draw one more", "B: edit S", "B<-A: import", "A<-B: import"]);
    expect("drawings", w.machines.map((m) => setOf(m.rows).length), [2, 1]);
  },
  "a drawing taken out here does not come back from an earlier file": () => {
    const count = tally();
    const w = walked(["A: draw one more", "A: save file", "A: draw one less", "A<-0: import"], { count });
    expect("drawings", [setOf(ONE(w).rows).length, count.questions], [1, 0]);
  },
  "the same drawing made on each computer is no question": () => {
    const count = tally();
    walked(["A: draw one less", "A: draw one more", "A: mask D", "B: mask D", "A<-B: import", "B<-A: import"], { count });
    expect("questions", count.questions, 0);
  },
  "what another item archives here is no change of the item": () => {
    const count = tally();
    const w = World.start(3);
    const names = ["A: supersede K1", "B: edit K1", "C<-B: import", "B<-A: import", "C: edit K1", "B<-C: import"];
    for (const name of names) step(w, name, count);
    // 一題是 A 的封存和 B 的修改；C 接著 B 改的那一份不必問。
    expect("questions", [count.questions, TWO(w).rows.get("K1").held], [1, true]);
  },
  "a drawing drawn again on one computer and taken out on the other in turn asks nothing": () => {
    const count = tally();
    const w = walked(["A: redraw D", "B<-A: import", "B: draw one less", "A<-B: import"], { count });
    expect("drawings", [setOf(ONE(w).rows).length, count.questions], [0, 0]);
  },
  "drawn again there and voided here: both are told": () => {
    const count = tally();
    walked(["A: redraw D", "B: void D", "B<-A: import", "A<-B: import"], { count });
    expect("questions", count.questions, 2);
  },
  "taken out there while voided or restored here: both are told, and it stays": () => {
    for (const names of [["A: void D"], ["A: void D", "B<-A: import", "A: unvoid D"]]) {
      const count = tally();
      const w = walked([...names, "B: draw one less", "B<-A: import", "A<-B: import"], { count });
      expect("questions", [count.questions, setOf(ONE(w).rows).length], [2, 1]);
      step(w, "A<-B: import, answer local", count);
      step(w, "B<-A: import", count);
      expect("asked again once answered", [count.questions, setOf(TWO(w).rows).length], [3, 1]);
    }
  },
  "a drawing asked about is still asked about after another title": () => {
    const w = walked(["A: redraw D", "B: void D", "B<-A: import", "B: edit S"]);
    const [count, was] = [tally(), drawn(ONE(w).rows)];
    step(w, "A<-B: import", count);
    expect("kept or told", count.questions > 0 || same(drawn(ONE(w).rows), was), true);
  },
  "a drawing asked about is still asked about after it is drawn again": () => {
    const w = walked(["A: void D", "B: redraw D", "A<-B: import", "A: redraw D"]);
    const [count, was] = [tally(), drawn(TWO(w).rows)];
    step(w, "B<-A: import", count);
    expect("kept or told", count.questions > 0 || same(drawn(TWO(w).rows), was), true);
  },
  "a void of what both drew alike and exchanged is no question": () => {
    const count = tally();
    const w = walked(["A: draw D alike", "B: draw D alike", "A<-B: import", "B<-A: import", "B: void D", "A<-B: import"], { count });
    expect("void", [count.questions, Boolean(firstDrawing(ONE(w)).c.voided)], [0, true]);
  },
  "a drawing voided and then taken out on one computer is no question": () => {
    const count = tally();
    const w = walked(["B: void D", "A<-B: import", "B: draw one less", "A<-B: import"], { count });
    expect("drawings", [count.questions, setOf(ONE(w).rows).length], [0, 0]);
  },
  "drawings only one computer changed before the upgrade are listed": () => {
    const count = tally();
    const w = walked(["A<-B: import", "B<-A: import"], { count, redrawn: true });
    expect("questions", [count.questions, w.machines.map((m) => drawn(m.rows)[0][1])], [2, ["t", "old"]]);
  },
  "a masked drawing leaves no code made from what it said": () => {
    const count = tally();
    const w = walked(["A: mask D"], { count, upgraded: true });
    for (const id of ["D", "S"]) expect("codes", Object.keys(ONE(w).rows.get(id).vv).some(isFirstCode), false);
  },
  "a masked drawing is no question of two changes": () => {
    const count = tally();
    const w = walked(["A: mask D", "B<-A: import", "A<-B: import"], { count });
    expect("questions", [count.questions, drawn(TWO(w).rows)], [0, [[0, "x", false]]]);
  },
  "alike under two first codes keeps both, and either file is known from then on": () => {
    const [mine, theirs] = [{ "#a": 1, u0: 2 }, { "#b": 1 }].map((vv) => ({ t: "evidence", id: "E", c: {}, at: 0, h: 0n, vv }));
    const w = World.start(1);
    const { vv } = verdict(w, ONE(w), theirs, mine).row;
    expect("vector", vv, { "#a": 1, "#b": 1, u0: 2 });
    expect("order", [orderOf(theirs.vv, vv), orderOf(vv, theirs.vv), orderOf({ "#a": 1, u1: 1 }, theirs.vv)], ["local", "file", "unknown"]);
    // 兩個碼裡只有一個相同，接在後面改的一次就看得出來。
    expect("a change after", orderOf({ "#a": 1, u1: 1 }, { "#a": 1, "#b": 1 }), "file");
  },
  "a link its rule settles is a change made here, whichever copy stays": () => {
    const kept = ["B: finalize link", "A<-B: import, answer local", "B: remove link", "B: save file", "C<-0: import, answer local", "C<-A: import, answer file"];
    const taken = ["A: finalize link", "B: finalize link", "A: archive newest", "C<-A: import old copy", "A: finalize continues", "C: person reads", "B<-C: import old copy, take back", "C<-A: import", "C<-B: import, answer file"];
    for (const [start, names] of [[{ old: "AB" }, kept], [{ old: "A", apart: true, forked: true }, taken]]) {
      const w = World.start(3, start);
      for (const name of names) step(w, name, tally());
    }
  },
  "a person's link is not passed over by a change of the automatic one": () => {
    const count = tally();
    const names = ["A: finalize link", "B: finalize link", "A: link related", "A: upgrade", "B: upgrade", "A<-B: import"];
    const w = walked([...names, "B: link continues"], { count, old: "AB" });
    expect("questions", count.questions, 0);
    step(w, "A<-B: import", count);
    expect("asked", count.questions, 1);
  },
  "two Sessions of one time that differ in a drawing, or in who decided, have two first codes": () => {
    const w = walked([]);
    const codes = ["one", "other"].map((text) => {
      const rows = new Map([...ONE(w).rows, ["D", { ...ONE(w).rows.get("D"), c: { drawn: text, voided: false } }]]);
      return Object.keys(firstVersion(ONE(w), rows.get("S"), rows))[0];
    });
    expect("alike", codes[0] === codes[1], false);
    const made = ["person", "agent"].map((origin) => {
      const rows = new Map([...ONE(w).rows, ["J", { ...ONE(w).rows.get("J"), c: { ...ONE(w).rows.get("J").c, origin } }]]);
      return Object.keys(firstVersion(ONE(w), rows.get("S"), rows))[0];
    });
    expect("alike", made[0] === made[1], false);
  },
  "keeping the row whose text was hidden brings back no code of an old file": () => {
    const w = walked(["A: mask D", "A<-B: import, answer local"], { old: "B", upgraded: true });
    expect("codes", Object.keys(ONE(w).rows.get("S").vv).some(isFirstCode), false);
  },
  "a new masked row counts what its file counts, and the computer it came from is asked": () => {
    const count = tally();
    const w = World.start(2, { redacts: true });
    TWO(w).rows.delete("K1");
    for (const name of ["A: secret edit K1", "B<-A: import", "A<-B: import", "B<-A: import"]) step(w, name, count);
    expect("title", [ONE(w).rows.get("K1").c.title[0], TWO(w).rows.get("K1").c.title[0], count.questions], ["s", "x", 1]);
    expect("counts", TWO(w).rows.get("K1").vv, ONE(w).rows.get("K1").vv);
  },
  "a masked row of a file without counts is known when the file comes again": () => {
    const count = tally();
    const w = World.start(2, { redacts: true, old: "A" });
    TWO(w).rows.delete("K1");
    const names = ["A: secret edit K1", "B<-A: import", "B: edit K1", "B<-A: import"];
    for (const name of names) step(w, name, count);
    expect("questions", count.questions, 0);
    expect("no code of what it said", Object.keys(TWO(w).rows.get("K1").vv).some((code) => /"s\d/.test(code)), false);
  },
  "who decided is told where the other computer leaves the decision out": () => {
    for (const [names, start] of [[["A: J by a person", "B: leave J out"], {}], [["B: leave J out"], { apart: true }]]) {
      const count = tally();
      const w = walked([...names, "A<-B: import"], { count, ...start });
      expect("told", [count.questions > 0, ONE(w).rows.has("J")], [true, true]);
    }
  },
  "a decision asked about counts nothing on the Session taken in, and its answer counts once": () => {
    const names = ["A: J by a person", "A: edit S", "B: reject J", "B<-A: import"];
    const w = walked(names);
    expect("S", [TWO(w).rows.get("J").c.origin, TWO(w).rows.get("S").vv], ["agent", ONE(w).rows.get("S").vv]);
    for (const choice of ["local", "file"]) {
      const after = TWO(walked([...names, `B<-A: import, answer ${choice}`])).rows.get("S").vv;
      expect(choice, after, plusOne(ONE(w).rows.get("S").vv, TWO(w).author));
    }
  },
  "a change that never met the same change made elsewhere is asked about": () => {
    const w = World.start(3, { old: "A" });
    for (const name of ["A: void E", "B: void E", "B<-A: import", "A: unvoid E", "C<-A: import", "C<-B: import"]) step(w, name, tally());
    expect("C has", w.machines[2].rows.get("E").c.voided, false);
  },
  "a choice made knowing another one is asked about where only the earlier same words were seen": () => {
    const w = World.start(3, { old: "A" });
    const names = ["A: point J at N1", "C: point J at N2", "B<-C: import", "B<-A: import, answer file", "A: point J at N2", "C<-A: import, answer local"];
    for (const name of [...names, "A: J by the Agent", "C<-B: import, answer file", "C<-A: import old copy, take back"]) step(w, name, tally());
  },
  "a Session has not seen who decided while the decision stays out": () => {
    const w = World.start(3);
    const before = ONE(w).rows.get("S").vv;
    for (const name of ["C: J by a person", "A<-C: import only new"]) step(w, name, tally());
    expect("A counts", ONE(w).rows.get("S").vv, before);
  },
  "who decided does not go with a Session of which it is still asked": () => {
    const names = ["B: J by a person", "A<-B: import", "C: leave J out", "A<-C: import", "B: upgrade", "B<-A: import"];
    const w = World.start(3, { old: "B" });
    for (const name of names) step(w, name, tally());
    expect("B has", TWO(w).rows.get("J")?.c.origin, "person");
  },
  "a decision taken in beside a drawing changed here is still known when it is left out": () => {
    const w = World.start(3);
    const names = ["C: void D", "B: J by a person", "A<-C: import, answer file", "C<-B: import, take back", "A: leave J out", "A: point J at N1", "C<-A: import old copy, take back"];
    for (const name of names) step(w, name, tally());
  },
  "a person's supersede of a held row archives it for good": () => {
    const w = walked(["A: supersede K1", "B: edit K1", "B<-A: import"]);
    expect("held", [TWO(w).rows.get("K1").held, TWO(w).rows.get("K1").c.own], [true, "active"]);
    step(w, "B: archive newest", tally());
    expect("in force again", TWO(w).rows.get("K1").held, false);
    step(w, "B: activate newest", tally());
    expect("archived", [TWO(w).rows.get("K1").held, TWO(w).rows.get("K1").c.own], [false, "archived"]);
  },
  "a contradiction that came by import after the reading stays open": () => {
    const w = walked(["B: Y reads", "A: X contradicts", "B<-A: import", "B: Y applies"]);
    expect("in doubt", inDoubt(TWO(w), "K1"), true);
    for (const name of ["B: Y reads", "B: Y applies"]) step(w, name, tally());
    expect("settled", inDoubt(TWO(w), "K1"), false);
  },
  "a contradiction that took another's place was not seen": () => {
    const w = walked(["A: X contradicts", "A: Y reads", "A: X retracts", "A: S contradicts", "A: Y applies"]);
    expect("in doubt", inDoubt(ONE(w), "K1"), true);
  },
  "after a restore, two new edits do not pass over the edit that was taken back": () => {
    const count = tally();
    walked(["A: edit K1", "B<-A: import", "A: restore", "A: edit K1", "A: edit K1", "B<-A: import"], { count });
    expect("questions", count.questions, 1);
  },
  "two computers that each kept another version are asked, and nothing moves": () => {
    const count = tally();
    const w = walked(["A: archive newest", "B: archive oldest fork", "A<-B: import"], { count, forked: true });
    expect("questions", count.questions, 1);
    expect("in force", ["K2", "K3"].map((id) => ONE(w).rows.get(id).c.own), ["active", "archived"]);
  },
  "three contradictions give no credential": () => {
    const w = walked(["A: S contradicts", "A: X contradicts", "A: Z contradicts", "A: Y reads", "A: Y applies"]);
    expect("in doubt", inDoubt(ONE(w), "K1"), true);
  },
  "a rewritten row is not applied": () => {
    const count = tally();
    const w = walked(["A: secret edit K1", "B<-A: import"], { count, redacts: true });
    expect("title", [TWO(w).rows.get("K1").c.title, count.questions], ["t", 1]);
  },
};

function scenes() {
  return Object.entries(SCENES).map(([name, run]) => {
    try {
      run();
      return { name, passed: true };
    } catch (error) {
      if (!(error instanceof Fault)) throw error;
      return { name, passed: false, message: error.message };
    }
  });
}

// ---------------------------------------------------------------- 執行
const QUICK = process.argv.includes("--quick");
const ASKED = Number(process.argv.slice(2).find((word) => word.startsWith("--histories="))?.slice(12));
const HISTORIES = ASKED || (QUICK ? 400 : 2000);
const PARTS = 8;

/**
 * 在這個模型裡和正確版沒有差別的，另外列，不算通過標準。裁定說「回答寫題目的每一列」，這裡只寫內容不同的列。改出處時工作
 * 已經加過一次（"who decided is no change of the Session"），所以比工作時不看出處也比得出來。
 */
const NOT_SEEN = ["an answer skips the rows that are alike", "who decided is no content of the Session"];

function runJob(job) {
  wrongNow = new Set(job.wrong ? [job.wrong] : []);
  const count = tally();
  if (job.kind === "exhaust") {
    const { depth } = ALPHABETS[job.alphabet];
    exhaust(ALPHABETS[job.alphabet], job.depth ?? depth, count, job);
  }
  if (job.kind === "random") randomHistories(job.from, job.histories, count);
  const failed = job.kind === "scenes" || job.wrong ? scenes().filter(({ passed }) => !passed) : [];
  return { job, count, failed };
}
const ONLY = process.argv.slice(2).find((word) => word.startsWith("--only="))?.slice(7);
function jobs() {
  const right = Object.keys(ALPHABETS).flatMap((alphabet) =>
    Array.from({ length: PARTS }, (_, part) => ({ kind: "exhaust", alphabet, part, parts: PARTS, ...(QUICK ? { depth: 3 } : {}) })),
  );
  const chunk = HISTORIES / 8;
  const histories = Array.from({ length: 8 }, (_, i) => ({ kind: "random", from: 1 + i * chunk, histories: chunk }));
  const broken = Object.entries(WRONG).flatMap(([name, where]) => [
    { kind: "random", wrong: name, from: 1, histories: 500 },
    ...(where ? [{ kind: "exhaust", wrong: name, alphabet: where[0], depth: where[1] }] : []),
  ]);
  for (const [i, alphabet] of ["chains", "who decided"].entries())
    broken.push({ kind: "exhaust", wrong: NOT_SEEN[i], alphabet, depth: 5 }, { kind: "random", wrong: NOT_SEEN[i], from: 1, histories: 500 });
  if (ONLY === "right") return [...right, ...histories];
  if (ONLY === "wrong") return [...histories.slice(0, 1), ...broken];
  return [...right, ...histories, ...broken];
}
function inWorkers(list) {
  const results = [];
  let next = 0;
  const one = () =>
    new Promise((resolve, reject) => {
      const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { worker: true }, argv: process.argv.slice(2) });
      const give = () => (next < list.length ? worker.postMessage({ at: next, job: list[next++] }) : worker.terminate().then(resolve));
      worker.on("message", ({ at, result }) => {
        results[at] = result;
        give();
      });
      worker.on("error", reject);
      give();
    });
  return Promise.all(Array.from({ length: 4 }, one)).then(() => results);
}
const sum = (list, key) => list.reduce((total, { count }) => total + count[key], 0);
const faultsOf = (list) => list.reduce((n, { count }) => n + [...count.faults.values()].reduce((a, b) => a + b, 0), 0);
const kindsOf = (list) => {
  const all = new Map();
  for (const { count } of list) for (const [kind, n] of count.faults) all.set(kind, (all.get(kind) ?? 0) + n);
  return [...all].sort((x, y) => y[1] - x[1]).map(([kind, n]) => `${kind} ${n}`).join(", ");
};
const shortest = (list) =>
  list.map(({ count }) => count.first).filter(Boolean).sort((x, y) => x.path.length - y.path.length)[0];

function report(results) {
  const right = results.filter(({ job }) => !job.wrong);
  const line = (label, list) =>
    console.log(`${label}: steps ${sum(list, "steps")}, imports ${sum(list, "imports")}, questions ${sum(list, "questions")}, counterexamples ${faultsOf(list)}`);
  console.log("== the rules, two computers, every history");
  for (const [name, { depth, ...alphabet }] of Object.entries(ALPHABETS)) {
    const mine = right.filter(({ job }) => job.alphabet === name);
    line(`${name} (depth ${QUICK ? 3 : depth}, ${stepsOf(alphabet).length} steps to choose from, ${alphabet.starts.length} starts)`, mine);
  }
  console.log("== the rules, three computers, random histories");
  const histories = right.filter(({ job }) => job.kind === "random");
  line(`${HISTORIES} histories of ${LENGTH} steps, seeds 1 to ${HISTORIES}`, histories);
  console.log(`rows listed because a file has no vector: ${sum(histories, "unknown")}, of which both sides look alike on the screen: ${sum(histories, "blankQuestions")}`);
  const asks = right.filter(({ job }) => job.kind === "random" || ["old rows", "old Sessions"].includes(job.alphabet));
  console.log(`== what the first codes cost, the old computers and the random histories: listed though the order is known ${sum(asks, "needless")}, of ${sum(asks, "questions")} questions`);
  console.log("== what the credential costs: uses reported while a contradiction stands (1,000 histories of 60 turns, three computers)");
  wrongNow = new Set();
  for (const carried of [100, 90, 50, 0]) console.log(`${carried}% carry one: ${JSON.stringify(measureAsks(carried, 1000))}`);
  console.log("== scenes");
  wrongNow = new Set();
  const played = scenes();
  for (const { name, passed, message } of played) console.log(`${passed ? "ok " : "BAD"} ${name}${message ? ` (${message})` : ""}`);
  console.log("== wrong versions: counterexamples in the same histories");
  let unseen = 0;
  for (const name of Object.keys(WRONG)) {
    const mine = results.filter(({ job }) => job.wrong === name);
    if (mine.length === 0) continue;
    const first = shortest(mine);
    const red = faultsOf(mine) + Math.max(...mine.map(({ failed }) => failed.length));
    unseen += Number(red === 0);
    console.log(`${red > 0 ? "RED " : "MISS"} ${name}: ${red} (${kindsOf(mine)}); scenes ${mine[0].failed.length}`);
    if (first) console.log(`       ${first.path.join(" / ")} => ${first.message.split("\n")[0]}`);
  }
  for (const name of NOT_SEEN) console.log(`(not required) ${name}: ${faultsOf(results.filter(({ job }) => job.wrong === name))}`);
  const n = faultsOf(right) + played.filter(({ passed }) => !passed).length;
  const first = shortest(right);
  if (first) console.log(`FIRST: ${first.path.join(" / ")} => ${first.message}`);
  console.log(`== counterexamples ${n}, steps ${sum(right, "steps")}, wrong versions ${Object.keys(WRONG).length}, not seen ${unseen}`);
  if (n > 0 || unseen > 0) process.exitCode = 1;
}

if (!isMainThread && workerData?.worker) {
  parentPort.on("message", ({ at, job }) => parentPort.postMessage({ at, result: runJob(job) }));
} else if (isMainModule(import.meta)) {
  report(await inWorkers(jobs()));
}
