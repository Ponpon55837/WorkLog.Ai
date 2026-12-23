// 投影進度與回收的窮舉模型（純 JavaScript、去重的廣度優先搜尋）。
// 用法：node projection-progress.model.mjs [秒數上限] [錯版名稱]；不帶錯版名稱＝正版。
// 狀態＝事實、變更佇列、修訂計數、兩個投影存下的進度、兩個行程的喚醒旗標。
// 每個操作＝一個 IMMEDIATE 交易（寫鎖把交易排成一列，所以交錯＝操作的順序；交易中途當掉＝什麼都沒寫）。
// 判準只看結果：讀到「最新」時，投影內容與跳過清單要等於由事實重算，不看「執行過」或「位置越過」。
const LIMIT = Number(process.argv[2] ?? 45) * 1000;
const MUT = process.argv[3] ?? "";
const W = Number(process.env.WRITES ?? 3); // 改事實的次數上限
const ADMIN = Number(process.env.ADMIN ?? 2); // 升級、還原、停用、當掉、搶鎖失敗等的次數上限
const DATA = process.env.DATA === "1"; // 只留一個行程，換更多次寫入；喚醒規則由兩個行程的那幾組涵蓋
const IDS = ["a", "b"];
const P = [0, 1];

// 事實值：null 不存在｜A、B 內容｜V 作廢（內容 A）｜X 過大。derive 是唯一的推導規則。
const derive = (v) => (v === "A" || v === "B" ? { row: v, skip: false } : { row: null, skip: v === "X" });
const proj = () => ({ st: "ready", stale: false, c: 0, from: null, cur: null, rows: { a: "A", b: null }, skip: { a: false, b: false } });
// 行程：live＝活著且版本相符、old＝活著但版本舊、dead。pend＝已知有工作；dirty＝別的連線提交過（data_version 變了）
const init = () => ({
  f: { a: "A", b: null },
  q: { a: null, b: null },
  dv: 0,
  p: [proj(), proj()],
  x: [{ s: "live", pend: true, dirty: false }, DATA ? { s: "dead", pend: false, dirty: false } : { s: "live", pend: true, dirty: false }],
  w: 0,
  m: 0,
});

function clone(s) {
  return {
    f: { ...s.f },
    q: { a: s.q.a && { ...s.q.a }, b: s.q.b && { ...s.q.b } },
    dv: s.dv,
    p: s.p.map((p) => ({ ...p, rows: { ...p.rows }, skip: { ...p.skip } })),
    x: s.x.map((x) => ({ ...x })),
    w: s.w,
    m: s.m,
  };
}
// 修訂號只留大小順序，投影的內容不變
function key(s) {
  const v = [s.dv, s.q.a?.r, s.q.b?.r, s.p[0].c, s.p[1].c, s.p[0].from, s.p[1].from];
  const rank = [...new Set(v.filter((n) => n != null))].sort((l, r) => l - r);
  const k = (n) => (n == null ? "-" : rank.indexOf(n));
  const e = (q) => (q ? k(q.r) + q.op[0] : "-");
  let t = `${s.f.a},${s.f.b}|${e(s.q.a)},${e(s.q.b)}|${k(s.dv)}|${s.w}${s.m}`;
  for (const p of s.p)
    t += `|${p.st[0]}${+p.stale}${k(p.c)}${k(p.from)}${p.cur ?? "-"}${p.rows.a ?? "-"}${p.rows.b ?? "-"}${+p.skip.a}${+p.skip.b}`;
  for (const x of s.x) t += `|${x.s[0]}${+x.pend}${+x.dirty}`;
  return t;
}

const above = (s, p) => IDS.filter((i) => s.q[i] && s.q[i].r > p.c);
/** 讀者在自己的快照裡判斷，投影用同一式。 */
function current(s, p) {
  if (MUT === "current-ignores-queue") return p.st === "ready" && !p.stale;
  return p.st === "ready" && !p.stale && above(s, p).length === 0;
}
const complete = (p) => MUT === "skip-reported-complete" || IDS.every((i) => !p.skip[i]);
function bound(s) {
  const pos = [];
  for (const p of s.p) {
    if (p.st === "disabled") continue;
    if (p.st === "building" && MUT === "reclaim-ignores-building") continue;
    pos.push(p.st === "building" ? (p.from ?? p.c) : p.c);
  }
  return pos.length ? Math.min(...pos) : s.dv;
}
const reclaimable = (s) => {
  const b = MUT === "reclaim-max" ? Math.max(...s.p.map((p) => p.c)) : bound(s);
  return IDS.filter((i) => s.q[i]?.op === "delete" && s.q[i].r <= b);
};
const work = (s) => s.p.some((p) => p.st !== "disabled" && !current(s, p)) || reclaimable(s).length > 0;

const fails = new Map();
const bad = (kind, path) => {
  if (!fails.has(kind)) fails.set(kind, path);
};

/** 一個投影、一個擁有者的唯一規則：由現在的事實重算，換掉已存的。 */
function apply(s, p, i) {
  const d = derive(s.f[i]);
  p.rows[i] = d.row;
  p.skip[i] = d.skip;
}
function reset(p, s, truncate) {
  p.st = "building";
  p.stale = false;
  p.from = s.dv;
  if (MUT !== "reset-keeps-cursor") p.cur = null;
  if (truncate) for (const i of IDS) (p.rows[i] = null), (p.skip[i] = false);
}
/** 推進者的一片：一個投影、一個單位，同一交易順便回收一批（這裡一筆）。 */
function slice(s, n, path) {
  const p = s.p[n];
  if (p.st !== "disabled" && !current(s, p)) {
    if (p.stale) reset(p, s, false);
    else if (p.st === "building" && p.cur !== "z") {
      const after = (i) => p.cur === null || i > p.cur;
      const owners = IDS.filter((i) => s.f[i] !== null || (MUT !== "enumerate-facts-only" && (p.rows[i] !== null || p.skip[i])));
      const next = owners.find(after);
      if (next) {
        apply(s, p, next);
        p.cur = next;
      } else {
        p.c = MUT === "build-ends-at-now" ? s.dv : p.from;
        // 列舉完有自己的值；寫回 NULL 就分不出「還沒開始」與「追平中」
        p.cur = MUT === "catch-up-cursor-null" ? null : "z";
      }
    } else {
      const todo = above(s, p).sort((l, r) => s.q[l].r - s.q[r].r);
      if (todo.length) {
        const r = s.q[todo[0]].r;
        const group = todo.filter((i) => s.q[i].r === r);
        for (const i of MUT === "split-revision-group" ? group.slice(0, 1) : group) apply(s, p, i);
        p.c = MUT === "advance-to-counter" ? s.dv : r;
      }
      if (p.st === "building" && above(s, p).length === 0) {
        p.st = "ready";
        p.cur = null;
        p.from = null;
      }
    }
  }
  const dead = reclaimable(s)[0];
  if (dead) {
    s.q[dead] = null;
    // 回收後不再有人會通知這一筆，所以每個投影不是已經沒有它的列，就是重建還會走到它
    for (const o of s.p) {
      const left = o.rows[dead] !== null || o.skip[dead];
      const willVisit = o.stale || (o.st === "building" && (o.cur === null || o.cur < dead));
      if (o.st !== "disabled" && left && s.f[dead] === null && !willVisit) bad("回收了還沒處理的變更", path);
    }
  }
}
function tick(s, n, t, path) {
  slice(s, t, path);
  const me = s.x[n];
  s.x[1 - n].dirty = true;
  me.dirty = false;
  me.pend = work(s);
}
const attempts = (s, x) => x.s === "live" && (x.pend || x.dirty);

/** 一個改事實的交易：ids 共用一個修訂號（一次 trigger 記兩個實體），或逐筆各一個。 */
function write(s, by, changes, sameRevision, cascade) {
  if (sameRevision) s.dv++;
  for (const [i, v] of changes) {
    if (!sameRevision) s.dv++;
    s.f[i] = v;
    s.q[i] = { r: s.dv, op: v === null ? "delete" : "upsert" };
    // 永久刪除：同一交易刪掉每個投影裡它的列與跳過標記，不論投影在什麼狀態；串聯刪掉的子列只留佇列列
    if (v === null && !cascade) for (const p of s.p) (p.rows[i] = null), (p.skip[i] = false);
  }
  s.w++;
  committed(s, by);
}
function committed(s, by) {
  s.x.forEach((x, n) => (n === by ? (x.pend = MUT === "own-commit-no-wake" ? x.pend : true) : (x.dirty = true)));
}

function ops(s, path) {
  const out = [];
  const add = (name, fn) =>
    out.push([name, () => { const n = clone(s); fn(n, [...path, name]); return n; }]);
  if (s.w < W) {
    // by = 0：常駐行程自己寫（REST／MCP）；by = -1：另一個行程（CLI、匯入子行程）寫完就結束
    for (const by of [0, -1]) {
      if (by === 0 && s.x[0].s !== "live") continue;
      const who = by ? "外部" : "甲";
      for (const v of ["A", "B"]) if (s.f.a !== v && s.f.a !== "V") add(`${who}寫 a=${v}`, (n) => write(n, by, [["a", v]]));
      for (const v of ["A", "X"]) if (s.f.b !== v) add(`${who}寫 b=${v}`, (n) => write(n, by, [["b", v]]));
      if (s.f.a === "A") add(`${who}作廢 a`, (n) => write(n, by, [["a", "V"]]));
      if (s.f.a === "V") add(`${who}恢復 a`, (n) => write(n, by, [["a", "A"]]));
      for (const i of IDS) if (s.f[i] !== null) add(`${who}永久刪除 ${i}`, (n) => write(n, by, [[i, null]]));
    }
    if (s.f.b !== null) add("父列刪除串聯刪掉 b", (n) => write(n, -1, [["b", null]], false, true));
    if (s.f.a !== "B" || s.f.b !== "A") add("匯入 a=B b=A", (n) => write(n, -1, [["a", "B"], ["b", "A"]]));
    if (s.f.a && s.f.b) {
      add("連結 a–b（同一修訂號）", (n) => write(n, -1, [["a", s.f.a === "A" ? "B" : "A"], ["b", s.f.b === "A" ? "X" : "A"]], true));
      add("刪除專案 a、b", (n) => write(n, -1, [["a", null], ["b", null]]));
    }
  }
  if (s.m < ADMIN) {
    add("升級（投影升版）", (n) => {
      n.m++;
      // 舊版推導的列用小寫表示：沒有重寫就不等於新版的重算
      for (const p of n.p)
        if (p.st !== "disabled") {
          p.stale = MUT !== "version-ignored";
          for (const i of IDS) p.rows[i] &&= p.rows[i].toLowerCase();
        }
      n.x[0] = { s: "live", pend: true, dirty: false };
      if (n.x[1].s === "live") n.x[1] = { s: "old", pend: true, dirty: true };
    });
    // 卸下 trigger 改事實的 migration：依 G5b 同一交易歸零
    if (s.f.a === "A" || s.f.a === "B")
      add("migration 不經 trigger 改 a", (n) => {
        n.m++;
        n.f.a = n.f.a === "A" ? "B" : "A";
        if (MUT !== "respell-without-reset") for (const p of n.p) if (p.st !== "disabled") reset(p, n, false);
        committed(n, -1);
      });
    // 改列（trigger 在位）後把 data_revision 還原成原值：基準上 migration 42、44、72 的寫法
    if (MUT === "revision-rolled-back" && (s.f.a === "A" || s.f.a === "B"))
      add("migration 改 a 後還原計數器", (n) => {
        n.m++;
        const old = n.dv;
        write(n, -1, [["a", n.f.a === "A" ? "B" : "A"]]);
        n.dv = old;
        for (const p of n.p) if (p.st !== "disabled") reset(p, n, false);
      });
    add("遮罩（改事實並清空重建）", (n) => {
      n.m++;
      if (n.f.a === "A" || n.f.a === "B") {
        write(n, -1, [["a", n.f.a === "A" ? "B" : "A"]]);
        n.w--;
      }
      for (const p of n.p) if (p.st !== "disabled") reset(p, n, true);
      committed(n, -1);
    });
    add("還原備份", (n) => {
      n.m++;
      const b = init();
      const dv = n.dv + 1;
      n.f = b.f;
      n.q = b.q;
      if (MUT === "restore-clears-queue-only") n.q = { a: null, b: null };
      n.dv = dv;
      if (MUT !== "restore-clears-queue-only")
        n.p.forEach((p, k) => ((n.p[k] = b.p[k]), reset(n.p[k], n, false)));
      n.x = [{ s: "live", pend: true, dirty: false }, { s: "dead", pend: false, dirty: false }];
    });
    add(s.p[1].st === "disabled" ? "啟用投影 2" : "停用投影 2", (n) => {
      n.m++;
      const p = n.p[1];
      if (p.st === "disabled") reset(p, n, false);
      else {
        Object.assign(p, { st: "disabled", from: null, cur: null, stale: false });
        for (const i of IDS) (p.rows[i] = null), (p.skip[i] = false);
      }
      committed(n, -1);
    });
    s.x.forEach((x, k) => {
      if (DATA) return;
      if (x.s !== "dead") add(`行程${k}當掉`, (n) => { n.m++; n.x[k] = { s: "dead", pend: false, dirty: false }; });
      if (attempts(s, x)) add(`行程${k}搶鎖失敗`, (n) => { n.m++; n.x[k].dirty = false; n.x[k].pend = MUT !== "busy-forgets"; });
    });
  }
  s.x.forEach((x, k) => {
    if (x.s === "dead" && !DATA) add(`行程${k}啟動`, (n) => { n.x[k] = { s: "live", pend: true, dirty: false }; });
    if (x.s === "old" && (x.pend || x.dirty)) add(`行程${k}（舊版）被版本閘門擋下並停止`, (n) => { n.x[k] = { s: "dead", pend: false, dirty: false }; });
    if (attempts(s, x)) for (const t of P) if (!idle(s, t)) add(`行程${k}推進投影${t + 1}`, (n, pa) => tick(n, k, t, pa));
    if (attempts(s, x) && !work(s)) add(`行程${k}查過沒事`, (n) => { n.x[k].pend = false; n.x[k].dirty = false; });
  });
  return out;
}
const idle = (s, t) => (s.p[t].st === "disabled" || current(s, s.p[t])) && reclaimable(s).length === 0;

/** 每個狀態都讀一次。 */
function check(s, path) {
  s.p.forEach((p, n) => {
    if (p.st === "disabled") {
      if (IDS.some((i) => p.rows[i] !== null || p.skip[i])) bad("停用的投影表不是空的", path);
      return;
    }
    if (!current(s, p)) return;
    for (const i of IDS) {
      const d = derive(s.f[i]);
      if (p.rows[i] !== d.row) bad(`回報最新但內容不等於重算（投影${n + 1}）`, path);
      if (d.skip && complete(p)) bad("有跳過的一筆卻回報完整", path);
      if (!d.skip && p.skip[i]) bad("沒有跳過的卻永遠回報不完整", path);
    }
  });
}

/** 停止寫入後：只剩喚醒規則在跑，一定要追到最新，且可回收的都回收。走到已證明的狀態就停。 */
const settled = new Set();
let maxSettle = 0;
function settle(s0, path) {
  let s = clone(s0);
  if (!s.x.some((x) => x.s === "live")) s.x[0] = { s: "live", pend: true, dirty: false };
  s.w = s.m = 0;
  // 讀者在這一刻讀一次並以 data_revision 為鍵快取（DataRevisionCache 的寫法）
  const read = s.p.map((p) => p.st === "disabled" || current(s, p));
  const dv = s.dv;
  const trail = [];
  for (let n = 0; n < 60; n++) {
    const k = key(s);
    if (settled.has(k)) break;
    trail.push(k);
    if (!work(s)) {
      if (MUT === "cache-keyed-on-revision" && s.dv === dv && read.includes(false)) bad("已追到最新，讀者仍一直拿到快取的「整理中」", path);
      break;
    }
    const who = s.x.findIndex((x) => attempts(s, x));
    if (who < 0) return bad("停止寫入後沒有人再醒來", path);
    const t = P.find((i) => !idle(s, i));
    tick(s, who, t, [...path, "收尾"]);
    check(s, [...path, "收尾"]);
    maxSettle = Math.max(maxSettle, n + 1);
    if (n === 59) return bad("停止寫入後追不上", path);
  }
  for (const k of trail) settled.add(k);
}

const t0 = Date.now();
const seen = new Set([key(init())]);
let level = [[init(), []]];
let depth = 0;
let done = true;
const used = new Set();
outer: while (level.length) {
  const next = [];
  for (const [s, path] of level) {
    if (Date.now() - t0 > LIMIT) {
      done = false;
      break outer;
    }
    check(s, path);
    settle(s, path);
    if (MUT && fails.size) break outer;
    for (const [name, run] of ops(s, path)) {
      used.add(name.replace(/^(甲|外部)/, "").replace(/行程\d/, "行程"));
      const n = run();
      const k = key(n);
      if (seen.has(k)) continue;
      seen.add(k);
      next.push([n, [...path, name]]);
    }
  }
  level = next;
  depth++;
}
const label = MUT ? `錯版 ${MUT}` : "正版";
console.log(`${label}：反例 ${fails.size}｜狀態 ${seen.size}｜${done ? (MUT && fails.size ? "找到就停" : "走完") : "沒走完"}｜第 ${depth} 層｜改事實 ≤ ${W}、管理操作 ≤ ${ADMIN}｜收尾最多 ${maxSettle} 片｜${((Date.now() - t0) / 1000).toFixed(1)} 秒`);
for (const [k, path] of fails) console.log(`  ${k}：${path.join(" → ") || "（初始）"}`);
if (!MUT) console.log(`  用到的操作：${[...used].join("、")}`);
process.exitCode = fails.size ? 1 : 0;
