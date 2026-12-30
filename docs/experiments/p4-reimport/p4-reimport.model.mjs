// 同一檔匯第二次的窮舉模型：一張知識頁的版本歷史、目前正文、查核時間、檢查進度與更新請求。
// node docs/experiments/p4-reimport/p4-reimport.model.mjs
//
// 不讀產品、不讀時鐘。每一組設定從起點走遍所有走得到的狀態；每個狀態的每一次匯入都立刻再匯同一檔一次。
// 對應的產品函式寫在各規則旁（packages/storage/src/project-data-transfer.ts 與 knowledge-page-import.ts）。
// 簡化：Session 都和這一頁有關；晚到的用集合記，不分到達的先後；只有 newer-wins。
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort, workerData } from "node:worker_threads";

// ---------------------------------------------------------------- 狀態
// version  { id, no, at, text, web }          歷史的一列；at 是寫入時間
// computer { versions, no, text, lowered, needs, source, position, late, sessions, seen, request }
//   lowered 本機存的查核時間是不是檔案帶來的較早時間；needs 引用的來源在這台要重新查核（匯出時會調早）
//   source  被引用的 Session 改過幾次；position、late、sessions 是檢查進度；seen 是真值：有人看過的 Session
const opening = () => ({
  versions: [{ id: 1, no: 1, at: 1, text: 1, web: false }],
  no: 1,
  text: 1,
  lowered: false,
  needs: false,
  source: 0,
  position: 0,
  late: [],
  sessions: [],
  seen: [],
  request: 0,
});

const union = (...lists) => [...new Set(lists.flat())].sort((a, b) => a - b);
const numbered = (versions, no) => versions.find((version) => version.no === no);

// ---------------------------------------------------------------- 匯出（exportedPageRow：進度停在第一個還沒看的之前）
function exported(computer) {
  const before = computer.sessions.filter((id) => id <= computer.position && !(id >= computer.late[0]));
  return { ...computer, lowered: computer.lowered || computer.needs, position: before.at(-1) ?? 0 };
}

// ---------------------------------------------------------------- 補歷史（orderPageVersions、newestPageVersion）
function joinedHistory(local, file) {
  const added = file.versions.filter(({ id }) => !local.versions.some((version) => version.id === id));
  const all = [...local.versions, ...added];
  const collides = new Set(all.map(({ no }) => no)).size < all.length;
  const ordered = [...all]
    .sort(collides ? (a, b) => a.at - b.at || a.id - b.id : (a, b) => a.no - b.no)
    .map((version, index) => ({ ...version, no: collides ? index + 1 : version.no }));
  const [previous, last] = [ordered.at(-2), ordered.at(-1)];
  const tied = collides && previous?.at === last.at && previous.text !== last.text;
  return { added, ordered, newest: tied ? undefined : last };
}

const isAdded = (history, version) => history.added.some(({ id }) => id === version?.id);

// ---------------------------------------------------------------- 是不是同一版（sharesCurrentVersion）
const SAME_VERSION = {
  id: (local, file) => numbered(local.versions, local.no)?.id === numbered(file.versions, file.no)?.id,
  number: (local, file) => local.no === file.no,
  text: () => true,
};

// ---------------------------------------------------------------- 正文取哪一邊（pageBodyOf）
const SAME = { same: true, imported: false };
const LOCAL = { same: false, imported: false };

function settledOrUnknown(local, file) {
  const source = numbered(file.versions, file.no);
  const newest = [...local.versions].sort((a, b) => a.no - b.no).at(-1);
  const settled = newest.id !== source.id && local.versions.some(({ id }) => id === source.id);
  return settled ? LOCAL : { unknown: true };
}

function bodyOf(rule, local, file, history) {
  const sameText = local.text === file.text;
  const sameVersion = () => sameText && SAME_VERSION[rule.version](local, file);
  if (sameText && local.lowered === file.lowered) return SAME;
  if (rule.versionFirst && sameVersion()) return SAME;
  if (history.added.length > 0) {
    if (!history.newest) return { unknown: true };
    return { same: false, imported: isAdded(history, history.newest), newest: history.newest };
  }
  return sameVersion() ? SAME : settledOrUnknown(local, file);
}

// ---------------------------------------------------------------- 檢查進度（advancedPosition、adoptedProgress）
/** 從 from 之後沿本機的 Session 往前走，檔案沒有替它作保就停。 */
function walked(sessions, from, vouched) {
  const after = sessions.filter((id) => id > from);
  const stop = after.findIndex((id) => !vouched(id));
  return (stop < 0 ? after : after.slice(0, stop)).at(-1) ?? from;
}

function progressOf(rule, local, file, { sameVersion, adopted }) {
  const sessions = union(local.sessions, file.sessions);
  const arrived = sessions.filter((id) => !local.sessions.includes(id));
  const vouched = (id) => id <= file.position && file.sessions.includes(id);
  if (adopted) return { sessions, position: walked(sessions, 0, vouched), late: [] };
  const waiting = union(
    local.late,
    arrived.filter((id) => id <= local.position),
  );
  if (rule.further) return { sessions, position: Math.max(local.position, file.position), late: waiting };
  if (!sameVersion) return { sessions, position: local.position, late: waiting };
  return {
    sessions,
    position: walked(sessions, local.position, vouched),
    late: waiting.filter((id) => !vouched(id)),
  };
}

// ---------------------------------------------------------------- 更新請求（mergedUpdateRequest）
function requestOf(local, file, newest) {
  const latest = Math.max(local.request, file.request);
  return newest?.web && newest.at >= latest ? 0 : latest;
}

// ---------------------------------------------------------------- 一次匯入（planKnowledgePage、settle、syncPageVersionCounters）
function imported(rule, local, file) {
  const history = joinedHistory(local, file);
  const body = bodyOf(rule, local, file, history);
  const source = Math.max(local.source, file.source);
  const progress = (transfer) => progressOf(rule, local, file, transfer);
  const top = history.ordered.at(-1).no;
  const kept = {
    ...local,
    versions: history.ordered,
    source,
    needs: local.needs || source > local.source,
    seen: union(local.seen, file.seen),
  };
  if (body.unknown) {
    const no = history.added.length > 0 ? Math.max(local.no, top) : local.no;
    return { after: { ...kept, no, ...progress({}) }, conflicts: 1, taken: false };
  }
  const sameVersion = body.same && SAME_VERSION[rule.version](local, file);
  const adopted = body.same && !sameVersion ? isAdded(history, history.newest) : body.imported;
  const no = body.imported ? file.no : body.same ? Math.max(local.no, file.no) : local.no;
  const after = {
    ...kept,
    no: Math.max(no, top),
    request: requestOf(local, file, rule.newestAlways ? history.newest : body.newest),
    ...progress({ sameVersion, adopted }),
  };
  if (body.imported) Object.assign(after, { text: file.text, lowered: file.lowered });
  if (adopted) after.needs = file.lowered || source !== file.source;
  return { after, conflicts: 0, taken: adopted };
}

// ---------------------------------------------------------------- 檢查
const text = (value) => JSON.stringify(value);

/** 不變式：同一檔立刻再匯一次，新增、更新、衝突都是 0，內容不變。 */
function repeated(rule, once, file) {
  const twice = imported(rule, once.after, file);
  if (text(twice.after) !== text(once.after)) {
    const columns = Object.keys(once.after).filter((key) => text(twice.after[key]) !== text(once.after[key]));
    return `第二次又寫：${columns.join("、")}`;
  }
  return twice.conflicts > 0 || twice.taken ? "第二次仍有更新或衝突" : undefined;
}

/** 進度經過的都有人看過；目前的版本號指到的就是正文；進度只在取用正文或兩邊同一版時推進。 */
function unsound(before, file, { after, taken }) {
  const passed = after.sessions.filter((id) => id <= after.position && !after.late.includes(id));
  if (passed.some((id) => !after.seen.includes(id))) return "進度經過沒有人看過的 Session";
  if (numbered(after.versions, after.no)?.text !== after.text) return "目前的版本號指到別的正文";
  const moved = !taken && after.position > before.position;
  return moved && !SAME_VERSION.id(before, file) ? "不是同一版卻推進進度" : undefined;
}

// ---------------------------------------------------------------- 走一步
const patched = (world, index, computer, used = {}) => ({
  ...world,
  used: { ...world.used, ...used },
  computers: world.computers.map((other, at) => (at === index ? computer : other)),
});

function saved(world, index, { web, sameTextAs, at }) {
  const computer = world.computers[index];
  const id = world.used.versions + 1;
  const version = { id, no: computer.no + 1, at, text: sameTextAs ?? id, web };
  return patched(
    world,
    index,
    {
      ...computer,
      versions: [...computer.versions, version],
      no: version.no,
      text: version.text,
      lowered: false,
      needs: false,
      position: computer.sessions.at(-1) ?? computer.position,
      late: [],
      seen: computer.sessions,
      request: 0,
    },
    { versions: id, clock: world.used.clock + 1 },
  );
}

/** 這一次存檔可能的時間：一起走的時鐘；慢的時鐘；和上一次存檔同一刻。 */
function timesOf(limits, clock) {
  if (limits.clock === "slow") return [clock + 1, clock - 1.5];
  return limits.clock === "ties" ? [clock + 1, clock] : [clock + 1];
}

function* saves(world, index, limits) {
  if (world.used.versions >= limits.versions) return;
  const last = world.used.lastText;
  for (const at of timesOf(limits, world.used.clock)) {
    for (const web of [false, true]) {
      for (const sameTextAs of [undefined, world.computers[index].text === last ? undefined : last]) {
        const next = saved(world, index, { web, sameTextAs, at });
        next.used.lastText = next.computers[index].text;
        yield [`${"ABC"[index]} ${web ? "在網頁存" : "由 Agent 存"} ${sameTextAs ? "相同文字的" : ""}第 ${next.used.versions} 份 (時間 ${at})`, next];
        if (sameTextAs === undefined && world.computers[index].text === last) break;
      }
    }
  }
}

function* ownSteps(world, index, limits) {
  const computer = world.computers[index];
  const { used } = world;
  const name = "ABC"[index];
  yield* saves(world, index, limits);
  if (used.sessions < limits.sessions) {
    const id = used.sessions + 1;
    // 完成時間較早的 Session 可以較晚才到，所以每個 Session 的先後就是它的編號。
    yield [`${name} 完成 S${id}`, patched(world, index, { ...computer, sessions: union(computer.sessions, [id]) }, { sessions: id })];
  }
  if (used.corrections < limits.corrections && computer.source === used.corrections) {
    const corrected = { ...computer, source: computer.source + 1, needs: true };
    yield [`${name} 更正被引用的來源`, patched(world, index, corrected, { corrections: used.corrections + 1 })];
  }
  if (computer.position < (computer.sessions.at(-1) ?? 0) || computer.late.length > 0) {
    const checked = { ...computer, position: computer.sessions.at(-1), late: [], seen: computer.sessions };
    yield [`${name} 標記已核對`, patched(world, index, checked)];
  }
  if (used.requests < limits.requests) {
    const at = used.clock + 1;
    yield [`${name} 要求更新 (時間 ${at})`, patched(world, index, { ...computer, request: at }, { requests: used.requests + 1, clock: at })];
  }
}

// ---------------------------------------------------------------- 窮舉
const trail = (from, state) => {
  const steps = [];
  for (let at = state; from.get(at)?.step; at = from.get(at).parent) steps.unshift(from.get(at).step);
  return steps;
};

function* files(world, index, limits) {
  for (const [at, computer] of world.computers.entries()) {
    if (at !== index) yield [`${"ABC"[at]} 現在的檔`, exported(computer)];
  }
  if (limits.kept && world.kept) yield ["先前留下的檔", world.kept];
}

function* successors(world, limits) {
  for (const [index, computer] of world.computers.entries()) {
    yield* ownSteps(world, index, limits);
    if (limits.kept && !world.kept) {
      yield [`留下 ${"ABC"[index]} 的檔`, { ...world, kept: exported(computer) }];
    }
  }
}

/** 走遍一組設定。先寬後深，所以每一種違反留下的第一個反例就是最短的。 */
function explore(rule, limits) {
  const used = { versions: 1, sessions: 0, corrections: 0, requests: 0, clock: 1, lastText: 1 };
  const start = { computers: Array.from({ length: limits.computers }, opening), used };
  const from = new Map([[text(start), {}]]);
  const found = new Map();
  let imports = 0;
  let queue = [text(start)];
  const visit = (parent, step, next) => {
    const key = text(next);
    if (from.has(key)) return;
    from.set(key, { parent, step });
    queue.push(key);
  };
  const note = (kind, state, step) => {
    if (!kind) return;
    const known = found.get(kind);
    if (known) known.count += 1;
    else found.set(kind, { count: 1, steps: [...trail(from, state), step] });
  };
  while (queue.length > 0) {
    const level = queue;
    queue = [];
    for (const state of level) {
      const world = JSON.parse(state);
      for (const [step, next] of successors(world, limits)) visit(state, step, next);
      for (const [index, computer] of world.computers.entries()) {
        for (const [name, file] of files(world, index, limits)) {
          imports += 1;
          const once = imported(rule, computer, file);
          const step = `${"ABC"[index]} 匯入${name}`;
          note(repeated(rule, once, file), state, `${step}，再匯一次`);
          note(unsound(computer, file, once), state, step);
          visit(state, step, patched(world, index, once.after));
        }
      }
    }
  }
  return { states: from.size, imports, found: [...found] };
}

// ---------------------------------------------------------------- 規則與設定
const NOW = { version: "id", versionFirst: false, newestAlways: false };
const FIXED = { version: "id", versionFirst: true, newestAlways: true };
const RULES = [
  { name: "現況", rule: NOW, red: true },
  { name: "建議：先問是不是同一版，最新一版一律由補完的歷史算", rule: FIXED, red: false },
  { name: "只做一半：先問是不是同一版", rule: { ...FIXED, newestAlways: false }, red: true },
  { name: "只做一半：最新一版由補完的歷史算", rule: { ...FIXED, versionFirst: false }, red: true },
  { name: "錯版：同一版看版本號", rule: { ...FIXED, version: "number" }, red: true },
  { name: "錯版：文字相同就算同一版", rule: { ...FIXED, version: "text" }, red: true },
  { name: "錯版：取兩邊較遠的進度", rule: { ...FIXED, further: true }, red: true },
];
const TWO = { computers: 2, versions: 3, sessions: 1, corrections: 1, requests: 1, kept: false, clock: "shared" };
const TWO_SESSIONS = { ...TWO, sessions: 2, requests: 0 };
const TWO_KEPT = { ...TWO, requests: 0, kept: true };
const THREE = { ...TWO, computers: 3, requests: 0 };
const THREE_REQUESTS = { ...TWO, computers: 3, sessions: 0, corrections: 0 };
const SMALL = [TWO, TWO_SESSIONS, TWO_KEPT, THREE_REQUESTS];
/** 不變式以外的假設：時鐘不準或同一刻。只印出來，不當成通過與否。 */
const CLOCKS = ["slow", "ties"].map((clock) => ({ ...TWO, clock }));

// 三台又有進度的那一組有三十多萬個狀態，只跑現況與建議；錯版在小的設定就會紅。大的排前面，四個執行緒才平均。
const JOBS = [
  ...[RULES[0], RULES[1]].map((entry) => ({ ...entry, limits: THREE })),
  ...RULES.flatMap((entry) => SMALL.map((limits) => ({ ...entry, limits }))),
  ...[RULES[0], RULES[1]].flatMap((entry) => CLOCKS.map((limits) => ({ ...entry, limits, aside: true }))),
];

function report({ name, limits, aside }, { states, imports, found }) {
  const title = `${aside ? "［時鐘不準］" : ""}${name}`;
  console.log(`\n${title}\n  設定 ${text(limits)}\n  狀態 ${states}，匯入 ${imports}（每次再匯一次），違反 ${found.length} 種`);
  for (const [kind, { count, steps }] of found) {
    console.log(`  ✗ ${kind}：${count} 次。最短的一個：`);
    for (const step of steps) console.log(`      ${step}`);
  }
}

/** 每條規則在兩台和三台合起來看：該紅的至少一組紅，該綠的每組都綠。 */
function judged(results) {
  return RULES.map(({ name, red }) => {
    const own = JOBS.flatMap((job, at) => (job.name === name && !job.aside ? [results[at]] : []));
    const isRed = own.some(({ found }) => found.length > 0);
    return { name, ok: isRed === red, isRed, enough: own.every(({ states }) => states >= 1000) };
  });
}

async function main() {
  const results = [];
  let next = 0;
  const lane = () =>
    new Promise((resolve, reject) => {
      const worker = new Worker(fileURLToPath(import.meta.url), { workerData: { p4Reimport: true } });
      const give = () => (next < JOBS.length ? worker.postMessage(next++) : (void worker.terminate(), resolve()));
      worker.on("message", ({ at, result }) => {
        results[at] = result;
        give();
      });
      worker.on("error", reject);
      give();
    });
  await Promise.all(Array.from({ length: 4 }, lane));
  for (const [at, job] of JOBS.entries()) report(job, results[at]);
  console.log("\n判定（時鐘準的設定）");
  for (const { name, ok, isRed, enough } of judged(results)) {
    if (!ok || !enough) process.exitCode = 1;
    console.log(`  ${ok ? "符合預期" : "不符預期"} ${isRed ? "紅" : "綠"}${enough ? "" : "（狀態不到 1,000）"} ${name}`);
  }
}

if (isMainThread) await main();
else if (workerData?.p4Reimport) {
  parentPort.on("message", (at) => parentPort.postMessage({ at, result: explore(JOBS[at].rule, JOBS[at].limits) }));
}
