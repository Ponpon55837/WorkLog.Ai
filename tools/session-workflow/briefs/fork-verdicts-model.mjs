#!/usr/bin/env node
// 兩台電腦對同一組規則裁決相反（#722）的小模型。只用合成資料，不讀任何資料庫。
// 用法：node fork-verdicts-model.mjs            （全部，約 20 秒內）
//       node fork-verdicts-model.mjs quick      （只跑指名情境）
//
// 模型裡的東西：
//   列      = [狀態(1 有效/0 封存), 版本, 來源標記]；版本只在同一列之間比較，較大者勝（代表「列規則」，
//             現在是 updated_at，第四階段換成版本向量也只換這一格）。
//   裁決 K  = {n: 記在哪個被取代者的歷程, S: 式子看得到的 ID 集合, R: 真值（當時的分支與有效規則）}
//   隱藏真值：每次人為封存記下當時這台有哪些 K（saw）；每台記下收到過哪些封存（del）。式子看不到這兩樣。
//
// 式子（variant "fix"）：
//   活_s(U)   ⟺ U 裡有一列在 s 這邊有效
//   甲式(K,u) ⟺ K ∈ kept_s ∖ kept_s′ ∧ u ∈ K.S ∧ 活_s(樹(u)) ∧ ¬活_M(樹(u))          s∈{本機,檔案}
//   乙式(u)   ⟺ 活_本機(下(u)) ∧ 活_檔案(下(u)) ∧ ¬活_M(下(u))
//   衝突(g)   ⟺ g 裡有任何一個甲式或乙式成立；成立時 g 整組不寫（列與歷程都維持本機）。
//   M = 照列規則合併後的樣子；樹(u) = u 與所有後代；下(u) = u 的所有後代；g = 取代關係的連通分量。

const SHAPES = {
  two: { p: null, X: "p", Y: "p" },
  three: { p: null, X: "p", Y: "p", Z: "p" },
  nested: { P: null, A: "P", B: "P", A1: "A", A2: "A" },
  deep: { P0: null, P: "P0", W: "P0", X: "P", Y: "P" },
};

const clone = (value) => JSON.parse(JSON.stringify(value));

function start(shapeName, machines) {
  const parent = { ...SHAPES[shapeName] };
  const inner = new Set(Object.values(parent).filter(Boolean));
  const rows = {};
  for (const id of Object.keys(parent)) rows[id] = [inner.has(id) ? 0 : 1, 0, "i"];
  return {
    parent,
    K: [],
    human: 0,
    revised: false,
    m: Array.from({ length: machines }, () => ({ rows: clone(rows), kept: [], del: [] })),
  };
}

// ---- 樹 ----
function kids(state, id) {
  return Object.keys(state.parent).filter((child) => state.parent[child] === id);
}
function tree(state, id) {
  const out = [id];
  for (let i = 0; i < out.length; i += 1) out.push(...kids(state, out[i]));
  return out;
}
const below = (state, id) => tree(state, id).slice(1);
function root(state, id) {
  let at = id;
  while (state.parent[at]) at = state.parent[at];
  return at;
}
function above(state, id) {
  const out = [id];
  while (state.parent[out.at(-1)]) out.push(state.parent[out.at(-1)]);
  return out;
}
const live = (rows, ids) => ids.some((id) => rows[id]?.[0] === 1);

// ---- 單機：分岔是否還要問 ----
// reader "set"：K 可以記在 n 或 n 的上層；一支算涵蓋 ⟺ 樹(那一支) ∩ K.S ≠ ∅。
// reader "own"：現行程式，只看記在 n 自己的 K，而且 K.S 要含每一支的 ID。
function branches(state, rows, n) {
  return kids(state, n).filter((child) => live(rows, tree(state, child)));
}
function open(state, machine, n, reader) {
  const live_ = branches(state, machine.rows, n);
  if (live_.length < 2) return false;
  const at = reader === "own" ? [n] : above(state, n);
  return !machine.kept.some((k) => {
    const decision = state.K[k];
    if (!at.includes(decision.n)) return false;
    const covered = new Set(decision.S);
    return live_.every((branch) =>
      reader === "own" ? covered.has(branch) : tree(state, branch).some((id) => covered.has(id)),
    );
  });
}
const inners = (state) => [...new Set(Object.values(state.parent).filter(Boolean))];
const openForks = (state, machine, reader) => inners(state).filter((n) => open(state, machine, n, reader));

// ---- 人的操作 ----
const nextVersion = (state, id) => 1 + Math.max(...state.m.map((machine) => machine.rows[id]?.[1] ?? 0));
const sawOf = (tag) => (tag.split(":")[2] ?? "").split(",").filter(Boolean).map(Number);
const rowOf = (tag) => tag.split(":")[1];

function archive(state, i, id) {
  const machine = state.m[i];
  // 每一次封存是不同的一筆：同一列的版本不重複，拿來當這一筆的編號。
  const version = nextVersion(state, id);
  const tag = `a:${id}:${[...machine.kept].sort().join(",")}:${version}`;
  machine.rows[id] = [0, version, tag];
  if (!machine.del.includes(tag)) machine.del.push(tag);
  state.human += 1;
}
function restore(state, i, id) {
  state.m[i].rows[id] = [1, nextVersion(state, id), "r"];
  state.human += 1;
}
function keep(state, i, n, cfg) {
  const machine = state.m[i];
  const live_ = branches(state, machine.rows, n);
  const rules = below(state, n).filter((id) => machine.rows[id]?.[0] === 1);
  const R = [...new Set([...live_, ...rules])].sort();
  state.K.push({ n, S: cfg.store === "branches" ? [...live_].sort() : R, R });
  machine.kept.push(state.K.length - 1);
  state.human += 1;
}
function revise(state, i, id) {
  const next = `${id}'`;
  state.parent[next] = id;
  state.m[i].rows[next] = [1, 1, "i"];
  state.m[i].rows[id] = [0, nextVersion(state, id), "s"];
  state.revised = true;
  state.human += 1;
}

// ---- 匯入 ----
// 推導封存（有效而且底下還有有效的後代）有兩種寫法：
//   預設：照 ruling-p4-import-rule 的 own/held，狀態格只放人的決定，被後代壓住是算出來的，後代都封存就自己回來。
//   sticky：匯入尾端把它寫成封存，之後不會自己回來（第四階段之前的行為）。
function derive(state, rows) {
  for (const id of Object.keys(rows)) {
    if (rows[id][0] === 1 && live(rows, below(state, id))) rows[id] = [0, rows[id][1], "s"];
  }
}
function plan(state, L, F, cfg) {
  const rows = {};
  for (const id of Object.keys(state.parent)) {
    const [l, f] = [L.rows[id], F.rows[id]];
    const taken = !l ? f : !f ? l : f[1] > l[1] ? f : l;
    if (taken) rows[id] = [...taken];
  }
  if (cfg.sticky) derive(state, rows);
  return rows;
}

function fires(state, L, F, M, cfg) {
  const found = [];
  const sides = cfg.oneWay ? [["L", L, F]] : [["L", L, F], ["F", F, L]];
  for (const [s, mine, other] of sides) {
    for (const k of mine.kept) {
      if (!cfg.noSeen && other.kept.includes(k)) continue;
      if (cfg.noSeen && !sides.length) continue;
      for (const u of state.K[k].S) {
        const unit = tree(state, u);
        if (live(mine.rows, unit) && !live(M, unit)) found.push({ kind: "甲", k, u, s });
      }
    }
  }
  const nodes = cfg.emptyAt === "root" ? inners(state).filter((n) => !state.parent[n]) : inners(state);
  for (const u of nodes) {
    const under = cfg.emptyAt === "root" ? tree(state, u) : below(state, u);
    const both = cfg.emptyOneSide ? live(L.rows, under) : live(L.rows, under) && live(F.rows, under);
    if (cfg.empty !== false && both && !live(M, under)) found.push({ kind: "乙", u });
  }
  return found;
}

/** 匯入；回傳這次列出的衝突，並把違反與誤報記到 report。 */
function carry(state, to, from, cfg, report) {
  const [L, F] = [state.m[to], clone(state.m[from])];
  const before = clone(L);
  const M = plan(state, L, F, cfg);
  const found = cfg.detect === false ? [] : fires(state, L, F, M, cfg);

  if (report) {
    for (const fire of found) {
      if (fire.kind === "甲") {
        const dead = fire.s === "L" ? F : before;
        const unit = tree(state, fire.u);
        const sawIt = dead.del.some((tag) => unit.includes(rowOf(tag)) && sawOf(tag).includes(fire.k));
        const blind = unit.some((id) => {
          const row = dead.rows[id];
          return row && row[0] === 0 && row[2].startsWith("a:") && !sawOf(row[2]).includes(fire.k);
        });
        if (sawIt || !blind) report.false.push({ fire, state: clone(state), to, from });
      } else {
        // 真的互相沒看過：合併後留在這一組底下的封存裡，有一筆是對方做的而這邊沒收過，反過來也有一筆。
        const under = below(state, fire.u);
        const unseen = (mine, theirs) =>
          under.some((id) => M[id][0] === 0 && M[id][2].startsWith("a:") && theirs.rows[id]?.[2] === M[id][2] && !mine.del.includes(M[id][2]));
        if (!(unseen(before, F) && unseen(F, before))) report.false.push({ fire, state: clone(state), to, from });
      }
    }
  }

  let frozen;
  if (cfg.hold === "rows") {
    // 錯版：只擋點到名的那幾列。
    const ids = new Set(found.flatMap((fire) => (fire.kind === "甲" ? tree(state, fire.u) : below(state, fire.u))));
    const heldK = new Set(found.filter((fire) => fire.kind === "甲" && fire.s === "F").map((fire) => fire.k));
    frozen = { row: (id) => ids.has(id), k: (k) => heldK.has(k) };
  } else {
    const roots = new Set(found.map((fire) => root(state, fire.u)));
    frozen = { row: (id) => roots.has(root(state, id)), k: (k) => !cfg.noHoldK && roots.has(root(state, state.K[k].n)) };
  }
  for (const id of Object.keys(M)) if (!frozen.row(id)) L.rows[id] = M[id];
  if (cfg.sticky) derive(state, L.rows);
  for (const k of F.kept) if (!L.kept.includes(k) && !frozen.k(k)) L.kept.push(k);
  for (const tag of F.del) if (!L.del.includes(tag) && !frozen.row(rowOf(tag))) L.del.push(tag);
  L.kept.sort();
  L.del.sort();

  if (report) {
    // 乙的安全性：兩邊都有有效規則的地方，匯入後不可以一條都沒有。
    for (const u of inners(state)) {
      const under = below(state, u);
      if (live(before.rows, under) && live(F.rows, under) && !live(L.rows, under)) {
        report.empty.push({ u, state: clone(state), to, from });
      }
    }
    // 終止用的量：版本只增不減、裁決只多不少。
    for (const id of Object.keys(before.rows)) if (L.rows[id][1] < before.rows[id][1]) report.shrink.push({ id });
    if (!before.kept.every((k) => L.kept.includes(k))) report.shrink.push({ kept: true });
  }
  return found;
}

/** 甲的安全性：有 K 的機器上，K 當時涵蓋的單位死了 ⟹ 這台收到過一筆「看過 K 之後」的封存。 */
function overridden(state) {
  const bad = [];
  state.m.forEach((machine, i) => {
    for (const k of machine.kept) {
      for (const u of state.K[k].R) {
        const unit = tree(state, u);
        if (live(machine.rows, unit)) continue;
        if (!machine.del.some((tag) => unit.includes(rowOf(tag)) && sawOf(tag).includes(k))) bad.push({ machine: i, k, u });
      }
    }
  });
  return bad;
}

// ---- 窮舉 ----
function key(state) {
  const copy = clone(state);
  for (const id of Object.keys(copy.parent)) {
    const versions = [...new Set(copy.m.map((machine) => machine.rows[id]?.[1]).filter((v) => v !== undefined))].sort(
      (a, b) => a - b,
    );
    for (const machine of copy.m) if (machine.rows[id]) machine.rows[id][1] = versions.indexOf(machine.rows[id][1]);
  }
  return JSON.stringify([copy.parent, copy.K, copy.human, copy.m]);
}

function moves(state, cfg, budget) {
  const out = [];
  state.m.forEach((machine, i) => {
    if (state.human < budget.human) {
      for (const id of Object.keys(machine.rows)) {
        const held = live(machine.rows, below(state, id));
        if (machine.rows[id][0] === 1 && !held) out.push([`封存 ${i}:${id}`, (s) => archive(s, i, id)]);
        else if (machine.rows[id][0] === 0 && !(cfg.sticky && held)) out.push([`恢復 ${i}:${id}`, (s) => restore(s, i, id)]);
      }
      if (state.K.length < budget.keeps) {
        for (const n of openForks(state, machine, cfg.reader ?? "set")) out.push([`都保留 ${i}:${n}`, (s) => keep(s, i, n, cfg)]);
      }
      if (budget.revise && !state.revised) {
        for (const id of Object.keys(machine.rows)) {
          if (machine.rows[id][0] === 1 && kids(state, id).length === 0) out.push([`再取代 ${i}:${id}`, (s) => revise(s, i, id)]);
        }
      }
    }
    state.m.forEach((_, j) => {
      if (i !== j) out.push([`匯入 ${j}→${i}`, (s, report) => carry(s, i, j, cfg, report)]);
    });
  });
  return out;
}

function explore(shapeName, machines, cfg, budget) {
  const first = start(shapeName, machines);
  const seen = new Map([[key(first), null]]);
  let frontier = [first];
  const report = { false: [], empty: [], shrink: [], kept: [], states: 0, transitions: 0, fired: 0 };
  const trace = (k) => {
    const steps = [];
    for (let at = seen.get(k); at; at = seen.get(at.from)) steps.unshift(at.name);
    return steps;
  };
  const witness = {};
  const note = (what, fromKey, name) => {
    if (!witness[what]) witness[what] = [...trace(fromKey), name];
  };
  while (frontier.length > 0) {
    const next = [];
    for (const state of frontier) {
      report.states += 1;
      const from = key(state);
      for (const [name, apply] of moves(state, cfg, budget)) {
        const after = clone(state);
        const local = { false: [], empty: [], shrink: [] };
        const found = apply(after, local);
        report.transitions += 1;
        if (Array.isArray(found) && found.length > 0) report.fired += 1;
        for (const what of ["false", "empty", "shrink"]) {
          if (local[what].length > 0) {
            report[what].push(...local[what].map(() => 1));
            note(what, from, name);
          }
        }
        const bad = overridden(after);
        if (bad.length > 0) {
          report.kept.push(1);
          note("kept", from, name);
          continue; // 已經壞掉的狀態不往下展開
        }
        const k = key(after);
        if (!seen.has(k)) {
          seen.set(k, { from, name });
          next.push(after);
        }
      }
    }
    frontier = next;
    if (seen.size > (budget.cap ?? 400000)) {
      report.capped = true;
      break;
    }
  }
  return {
    states: report.states,
    transitions: report.transitions,
    fired: report.fired,
    蓋掉沒看過的都保留: report.kept.length,
    兩邊都有卻變空: report.empty.length,
    誤報: report.false.length,
    倒退: report.shrink.length,
    capped: report.capped ?? false,
    witness,
  };
}

// ---- 指名情境 ----
const FIX = { reader: "set" };
const PLAIN = { detect: false, reader: "set" };
let failed = 0;
function expect(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed += 1;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `  得到 ${JSON.stringify(got)}，應為 ${JSON.stringify(want)}`}`);
}
const kinds = (found) => found.map((fire) => `${fire.kind}:${fire.u}`).sort();
const sync = (state, cfg = FIX) => {
  for (let i = 0; i < state.m.length; i += 1) for (let j = 0; j < state.m.length; j += 1) if (i !== j) carry(state, i, j, cfg);
};
const statuses = (state, i) => Object.fromEntries(Object.entries(state.m[i].rows).map(([id, row]) => [id, row[0]]));

function scenarios() {
  let s;
  console.log("## 要抓到的");
  s = start("two", 2); archive(s, 1, "Y"); keep(s, 0, "p", FIX);
  expect("甲：B 先封存 Y、A 後按都保留；A 匯入 B", kinds(carry(s, 0, 1, FIX)), ["甲:Y"]);
  expect("甲：A 的 Y 沒被封存", statuses(s, 0).Y, 1);
  expect("甲：反方向 B 匯入 A 也列出", kinds(carry(s, 1, 0, FIX)), ["甲:Y"]);
  expect("甲：B 沒有收下那筆都保留", s.m[1].kept, []);
  s = start("two", 2); keep(s, 0, "p", FIX); archive(s, 1, "Y");
  expect("甲（時間反過來）：A 先都保留、B 後封存", kinds(carry(s, 0, 1, FIX)), ["甲:Y"]);
  s = start("two", 2); archive(s, 0, "Y"); archive(s, 1, "X");
  expect("乙：各封存對方那條；A 匯入 B", kinds(carry(s, 0, 1, FIX)), ["乙:p"]);
  expect("乙：B 匯入 A", kinds(carry(s, 1, 0, FIX)), ["乙:p"]);
  expect("乙：兩台都還有有效規則", [live(s.m[0].rows, ["X", "Y"]), live(s.m[1].rows, ["X", "Y"])], [true, true]);
  s = start("nested", 2); keep(s, 0, "P", FIX); archive(s, 1, "A1");
  expect("巢狀：A 在 P 都保留三條，B 封存 A1", kinds(carry(s, 0, 1, FIX)), ["甲:A1"]);
  s = start("deep", 2); archive(s, 0, "Y"); archive(s, 1, "X");
  expect("乙在較深的一層（同組還有 W 有效）", kinds(carry(s, 0, 1, FIX)), ["乙:P"]);

  console.log("## 不可以誤算的");
  s = start("two", 2); archive(s, 1, "Y");
  expect("只有一邊裁決（封存）", kinds(carry(s, 0, 1, FIX)), []);
  expect("　Y 照舊被封存", statuses(s, 0).Y, 0);
  s = start("two", 2); keep(s, 0, "p", FIX);
  expect("只有一邊裁決（都保留）", [kinds(carry(s, 1, 0, FIX)), s.m[1].kept], [[], [0]]);
  s = start("two", 2); keep(s, 0, "p", FIX); keep(s, 1, "p", FIX);
  expect("兩邊都按都保留", [kinds(carry(s, 0, 1, FIX)), kinds(carry(s, 1, 0, FIX))], [[], []]);
  s = start("two", 2); archive(s, 0, "Y"); archive(s, 1, "Y");
  expect("兩邊都封存同一條", [kinds(carry(s, 0, 1, FIX)), kinds(carry(s, 1, 0, FIX))], [[], []]);
  s = start("two", 2); keep(s, 0, "p", FIX); carry(s, 1, 0, FIX); archive(s, 1, "Y");
  expect("B 看過都保留之後才封存", [kinds(carry(s, 0, 1, FIX)), statuses(s, 0).Y], [[], 0]);
  s = start("two", 2); archive(s, 1, "Y"); carry(s, 0, 1, FIX); restore(s, 0, "Y"); keep(s, 0, "p", FIX);
  expect("A 看過封存之後恢復並都保留", [kinds(carry(s, 1, 0, FIX)), statuses(s, 1).Y], [[], 1]);
  s = start("two", 2); archive(s, 0, "Y"); carry(s, 1, 0, FIX); archive(s, 1, "X");
  expect("B 看過 A 封存 Y 之後連 X 也封存（兩條都不要）", [kinds(carry(s, 0, 1, FIX)), live(s.m[0].rows, ["X", "Y"])], [[], false]);
  s = start("deep", 2); keep(s, 0, "P", FIX); archive(s, 1, "W");
  expect("封存一條和這個分岔無關的規則", [kinds(carry(s, 0, 1, FIX)), statuses(s, 0).W], [[], 0]);
  s = start("two", 2); keep(s, 0, "p", FIX); const old = clone(s.m[1]); carry(s, 1, 0, FIX); archive(s, 1, "Y"); carry(s, 0, 1, FIX);
  s.m.push(old);
  expect("舊檔重匯（檔案是都保留之前匯出的）", [kinds(carry(s, 0, 2, FIX)), kinds(carry(s, 1, 2, FIX)), statuses(s, 0).Y], [[], [], 0]);
  s = start("two", 2); keep(s, 0, "p", FIX); revise(s, 1, "Y");
  expect("B 把 Y 再取代成 Y'", [kinds(carry(s, 0, 1, FIX)), openForks(s, s.m[0], "set")], [[], []]);

  console.log("## 現行程式（不偵測）");
  s = start("two", 2); archive(s, 1, "Y"); keep(s, 0, "p", FIX); carry(s, 0, 1, PLAIN);
  expect("甲：Y 被無聲封存", [statuses(s, 0).Y, overridden(s).length > 0], [0, true]);
  s = start("two", 2); archive(s, 0, "Y"); archive(s, 1, "X"); sync(s, PLAIN);
  expect("乙：兩台一條都不剩", [live(s.m[0].rows, ["X", "Y"]), live(s.m[1].rows, ["X", "Y"])], [false, false]);

  console.log("## M1：看過全部並都保留之後");
  s = start("nested", 1); keep(s, 0, "P", { store: "branches" });
  expect("現行（只存分支、只看自己）：還會問 A", openForks(s, s.m[0], "own"), ["A"]);
  s = start("nested", 1); keep(s, 0, "P", FIX);
  expect("存規則、往上看：不再問", openForks(s, s.m[0], "set"), []);
  expect("　舊程式讀新資料：P 不再問，A 照舊問一次", openForks(s, s.m[0], "own"), ["A"]);
  s = start("nested", 1); keep(s, 0, "P", { store: "branches" });
  expect("新程式讀舊資料：P 不再問，A 照舊問一次", openForks(s, s.m[0], "set"), ["A"]);
  s = start("nested", 1); keep(s, 0, "P", FIX); archive(s, 0, "B");
  expect("之後封存 B：A1 對 A2 仍然不問", openForks(s, s.m[0], "set"), []);
  s = start("nested", 1); keep(s, 0, "P", FIX); s.parent.A3 = "A"; s.m[0].rows.A3 = [1, 1, "i"];
  expect("之後 A 多一條新規則 A3：只重問 A", openForks(s, s.m[0], "set"), ["A"]);
  s = start("nested", 1); keep(s, 0, "P", FIX); s.parent.C = "P"; s.m[0].rows.C = [1, 1, "i"];
  expect("之後 P 多一支 C：只重問 P", openForks(s, s.m[0], "set"), ["P"]);

  console.log("## 解決之後不再問（兩台）");
  s = start("two", 2); archive(s, 1, "Y"); keep(s, 0, "p", FIX); sync(s); archive(s, 0, "Y");
  expect("A 接受封存", [kinds(carry(s, 1, 0, FIX)), kinds(carry(s, 0, 1, FIX)), statuses(s, 0), statuses(s, 1), s.m[1].kept],
    [[], [], { p: 0, X: 1, Y: 0 }, { p: 0, X: 1, Y: 0 }, [0]]);
  s = start("two", 2); archive(s, 1, "Y"); keep(s, 0, "p", FIX); sync(s); restore(s, 1, "Y");
  expect("B 恢復 Y", [kinds(carry(s, 1, 0, FIX)), kinds(carry(s, 0, 1, FIX)), statuses(s, 0), statuses(s, 1), s.m[1].kept],
    [[], [], { p: 0, X: 1, Y: 1 }, { p: 0, X: 1, Y: 1 }, [0]]);
  s = start("two", 2); archive(s, 0, "Y"); archive(s, 1, "X"); sync(s); restore(s, 0, "Y");
  expect("乙：A 把 Y 恢復", [kinds(carry(s, 1, 0, FIX)), kinds(carry(s, 0, 1, FIX)), statuses(s, 0), statuses(s, 1)],
    [[], [], { p: 0, X: 0, Y: 1 }, { p: 0, X: 0, Y: 1 }]);

  console.log("## 三台：只擋點到名的列會誤報，整組不寫不會");
  const three = (cfg) => {
    const t = start("three", 3); // 0=A 1=B 2=D
    keep(t, 0, "p", cfg); carry(t, 2, 0, cfg); // D 也有 K
    archive(t, 1, "Z");                         // B 沒看過 K 就封存 Z
    archive(t, 0, "X");                         // A 看過 K 之後封存 X
    carry(t, 1, 0, cfg);                        // B 匯入 A：Z 矛盾
    return kinds(carry(t, 2, 1, cfg));          // D 匯入 B
  };
  expect("整組不寫：D 只被問 Z", three(FIX), ["甲:Z"]);
  expect("只擋點名的列：D 連 X 也被問（誤報）", three({ ...FIX, hold: "rows" }), ["甲:X", "甲:Z"]);
}

// ---- 三台：會不會問個不停 ----
function gossip(state, cfg) {
  // 全部互相匯入直到沒有任何改變；回傳最後一輪的衝突。
  for (let round = 0; round < 12; round += 1) {
    const before = key(state);
    let last = [];
    for (let i = 0; i < state.m.length; i += 1) {
      for (let j = 0; j < state.m.length; j += 1) {
        if (i !== j) last.push(...carry(state, i, j, cfg).map((fire) => ({ ...fire, to: i, from: j })));
      }
    }
    if (key(state) === before) return { rounds: round + 1, last };
  }
  return { rounds: Infinity, last: [] };
}

function termination(shapeName, human, keeps) {
  // 先走出每一個「三台、有限次人為操作」的狀態，再互相匯入到不動，再讓人一題一題回答。
  const cfg = FIX;
  const seen = new Set();
  let frontier = [start(shapeName, 3)];
  const out = { states: 0, maxRounds: 0, unstable: 0, maxAnswers: 0, stuck: 0, diverged: 0, withConflict: 0 };
  const settle = (state, depth) => {
    const { rounds, last } = gossip(state, cfg);
    if (rounds === Infinity) return Infinity;
    out.maxRounds = Math.max(out.maxRounds, rounds);
    if (last.length === 0) {
      const same = state.m.every((machine) => JSON.stringify([machine.rows, machine.kept]) === JSON.stringify([state.m[0].rows, state.m[0].kept]));
      if (!same) out.diverged += 1;
      return depth;
    }
    if (depth > 8) return Infinity;
    // 不動點上的衝突每一輪都一樣（沒有來回）。
    const again = gossip(clone(state), cfg).last;
    if (JSON.stringify(again) !== JSON.stringify(last)) out.unstable += 1;
    const fire = last[0];
    const unit = fire.kind === "甲" ? tree(state, fire.u) : below(state, fire.u);
    const [to, from] = [state.m[fire.to], state.m[fire.from]];
    const keeper = fire.kind === "乙" || fire.s === "L" ? fire.to : fire.from;
    const other = keeper === fire.to ? fire.from : fire.to;
    let worst = 0;
    // 回答一：留著的那台接受封存。回答二：封存的那台恢復。
    for (const answer of [1, 2]) {
      const next = clone(state);
      next.human = 0;
      if (answer === 1) {
        for (const id of unit) if (next.m[keeper].rows[id]?.[0] === 1 && next.m[other].rows[id]?.[0] === 0) archive(next, keeper, id);
      } else {
        for (const id of unit) if (state.m[keeper].rows[id]?.[0] === 1 && next.m[other].rows[id]?.[0] === 0) restore(next, other, id);
      }
      if (key(next) === key({ ...clone(state), human: 0 })) { out.stuck += 1; continue; }
      worst = Math.max(worst, settle(next, depth + 1));
    }
    void to; void from;
    return worst;
  };
  while (frontier.length > 0) {
    const next = [];
    for (const state of frontier) {
      const k = key(state);
      if (seen.has(k)) continue;
      seen.add(k);
      out.states += 1;
      const settled = clone(state);
      const answers = settle(settled, 0);
      if (answers > 0) out.withConflict += 1;
      out.maxAnswers = Math.max(out.maxAnswers, answers);
      for (const [, apply] of moves(state, cfg, { human, keeps })) {
        const after = clone(state);
        apply(after);
        next.push(after);
      }
    }
    frontier = next.filter((state) => !seen.has(key(state)));
    if (seen.size > 20000) { out.capped = true; break; }
  }
  return out;
}

// ---- 主程式 ----
const startedAt = Date.now();
scenarios();
if (process.argv[2] !== "quick") {
  const show = (name, result) => {
    const { witness, ...numbers } = result;
    console.log(`${name}\t${JSON.stringify(numbers)}`);
    for (const [what, steps] of Object.entries(witness)) console.log(`\t最短例（${what}）：${steps.join(" → ")}`);
  };
  console.log("\n## 窮舉：正確版（兩台；甲式＋乙式＋整組不寫）反例都要是 0");
  const runs = [
    ["two", { human: 5, keeps: 2, revise: true }],
    ["three", { human: 4, keeps: 2 }],
    ["nested", { human: 4, keeps: 2 }],
    ["deep", { human: 4, keeps: 1 }],
  ];
  let total = 0;
  for (const [shape, budget] of runs) {
    const result = explore(shape, 2, FIX, budget);
    total += result.蓋掉沒看過的都保留 + result.兩邊都有卻變空 + result.誤報 + result.倒退;
    show(`fix/${shape}`, result);
  }
  expect("正確版反例總數", total, 0);

  console.log("\n## 同一個正確版，推導封存改成寫死（第四階段之前）");
  const sticky = explore("two", 2, { ...FIX, sticky: true }, { human: 5, keeps: 2, revise: true });
  show("fix/two/sticky", sticky);
  expect("　安全性仍是 0", sticky.蓋掉沒看過的都保留 + sticky.兩邊都有卻變空 + sticky.倒退, 0);

  console.log("\n## 錯版：每一個都要有反例");
  const mutants = [
    ["現行（不偵測）", "two", PLAIN, { human: 3, keeps: 1 }, ["蓋掉沒看過的都保留", "兩邊都有卻變空"]],
    ["不問有沒有看過（K 兩邊都有也算）", "two", { ...FIX, noSeen: true }, { human: 3, keeps: 1 }, ["誤報"]],
    ["只看本機有 K 的方向", "two", { ...FIX, oneWay: true }, { human: 3, keeps: 1 }, ["蓋掉沒看過的都保留"]],
    ["列擋下、K 照收", "two", { ...FIX, noHoldK: true }, { human: 3, keeps: 1 }, ["蓋掉沒看過的都保留"]],
    ["K 只存分支 ID（現行存法）", "nested", { ...FIX, store: "branches" }, { human: 3, keeps: 1 }, ["蓋掉沒看過的都保留"]],
    ["乙式不要求兩邊都有", "two", { ...FIX, emptyOneSide: true }, { human: 3, keeps: 1 }, ["誤報"]],
    ["乙式只在整組（式二的 g）算", "deep", { ...FIX, emptyAt: "root" }, { human: 3, keeps: 1 }, ["兩邊都有卻變空"]],
    ["沒有乙式", "two", { ...FIX, empty: false }, { human: 3, keeps: 1 }, ["兩邊都有卻變空"]],
  ];
  for (const [name, shape, cfg, budget, wants] of mutants) {
    const result = explore(shape, 2, cfg, budget);
    show(`錯版/${name}`, result);
    expect(`　${name}：抓得到`, wants.every((what) => result[what] > 0), true);
  }

  console.log("\n## 三台窮舉：整組不寫的誤報是 0；只擋點名的列有誤報");
  const wide = explore("three", 3, FIX, { human: 3, keeps: 1 });
  show("fix/three/三台", wide);
  expect("　三台正確版反例", wide.蓋掉沒看過的都保留 + wide.兩邊都有卻變空 + wide.誤報 + wide.倒退, 0);
  const narrow = explore("three", 3, { ...FIX, hold: "rows" }, { human: 3, keeps: 1 });
  show("錯版/只擋點到名的列/三台", narrow);
  expect("　只擋點到名的列：抓得到", narrow.誤報 > 0, true);

  console.log("\n## 三台：互相匯入到不動，再由人逐題回答");
  for (const [shape, human, keeps] of [["two", 3, 1], ["three", 2, 1]]) {
    const result = termination(shape, human, keeps);
    console.log(`三台/${shape}\t${JSON.stringify(result)}`);
    expect(`　${shape}：有限輪就不動、衝突不來回、答完就停、最後三台一致`,
      [Number.isFinite(result.maxRounds), result.unstable, Number.isFinite(result.maxAnswers), result.diverged], [true, 0, true, 0]);
  }
}
console.log(`\n${failed === 0 ? "全部符合" : `不符合 ${failed} 項`}（${((Date.now() - startedAt) / 1000).toFixed(1)} 秒）`);
process.exit(failed === 0 ? 0 : 1);
