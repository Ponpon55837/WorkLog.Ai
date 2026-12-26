// check.mjs <repo> <base> <tip> <ts home>: the product's code may only get tidier (12-26, the user: 「我不希望…程式碼一塌糊塗」).
//   c(f) = 1 + decisions in f, nested functions apart;  C(f) = c(f) with its nested functions' decisions.  X(rev) = sum of max(0, c(f) - 15)
//   ok(base, tip) <=> X(tip) <= X(base) over the changed files, and no function already past 15 has more branches than before
// v2 (12-26, advice-tidy.md H1-H2): the excess is what counts. Cutting 16 to 15 earns 1, taking 158 apart earns 143; a piece split off a
// large function may itself be past 15 as long as the whole got better (v1 refused that, which asked for shredding).
// Told, not refused, because features do them too; the report answers each: a function that only looks smaller because its branches moved
// into closures, a new function with more than 4 parameters. Prior art: Notion's ratchet; 15 is Sonar's limit for one function.
import { execFileSync } from "node:child_process"; import { createRequire } from "node:module"; import { join, resolve } from "node:path";
const [repo, base, tip, home] = process.argv.slice(2), ts = createRequire(resolve(home, "package.json"))("typescript"); const LIMIT = 15;
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 2e8 });
const K = ts.SyntaxKind, D = new Set([K.IfStatement, K.ConditionalExpression, K.ForStatement, K.ForOfStatement, K.ForInStatement, K.WhileStatement, K.DoStatement, K.CaseClause, K.CatchClause]), L = new Set([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken]);
const changed = git("diff", "--name-only", "--no-renames", base, tip, "--", "packages", "apps").split("\n").filter((f) => /\/src\/.*\.(ts|vue)$/.test(f));
function functions(rev) { const out = new Map();
  for (const f of changed) { let raw; try { raw = execFileSync("git", ["-C", repo, "show", `${rev}:${f}`], { encoding: "utf8", maxBuffer: 2e8, stdio: ["ignore", "pipe", "ignore"] }); } catch { continue; }
    const code = f.endsWith(".vue") ? (raw.match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? "") : raw, sf = ts.createSourceFile(f, code, ts.ScriptTarget.Latest, true), at = (p) => sf.getLineAndCharacterOfPosition(p).line;
    const visit = (node, own) => { let mine = own; if (ts.isFunctionLike(node) && node.body) { const name = node.name?.getText(sf) ?? node.parent?.name?.getText?.(sf) ?? `(in ${own?.name ?? "file"})`; mine = { name, f, c: 1, up: own, inner: 0, params: node.parameters.length, len: at(node.end) - at(node.getStart(sf)) + 1 }; (out.get(name) ?? out.set(name, []).get(name)).push(mine); }
      else if (mine && (D.has(node.kind) || (ts.isBinaryExpression(node) && L.has(node.operatorToken.kind)))) mine.c++; ts.forEachChild(node, (x) => visit(x, mine)); }; visit(sf, null); } return out; }
const was = functions(base), now = functions(tip), worse = [], told = []; // by name, so a moved function keeps its baseline
const all = (m) => [...m.values()].flat(), X = (m) => all(m).reduce((sum, x) => sum + Math.max(0, x.c - LIMIT), 0), D0 = (m) => all(m).reduce((sum, x) => sum + x.c - 1, 0);
for (const m of [was, now]) for (const x of all(m)) for (let up = x.up; up; up = up.up) up.inner += x.c - 1;
const most = (list) => [...list].sort((a, b) => b.c - a.c);
for (const [name, list] of now) { const old = most(was.get(name) ?? []); most(list).forEach((x, i) => { const o = old[i];
  if (o && x.c > LIMIT && x.c > o.c) worse.push(`${name} ${x.f}：${o.c} → ${x.c} 個分支，${x.len} 行`);
  if (o && x.c < o.c && x.c + x.inner > o.c + o.inner && x.c + x.inner > 2 * LIMIT) told.push(`${name} ${x.f}：本身 ${o.c} → ${x.c}，含巢狀函式 ${o.c + o.inner} → ${x.c + x.inner}`);
  if (!o && x.c > LIMIT) told.push(`${name} ${x.f}：新函式有 ${x.c} 個分支`);
  if (!o && x.params > 4) told.push(`${name} ${x.f}：新函式有 ${x.params} 個參數`); }); }
const grew = X(now) > X(was); if (grew) worse.push(`超標量（每個函式超過 ${LIMIT} 的部分加總）${X(was)} → ${X(now)}`);
console.log(`改到 ${changed.length} 檔；超標量 ${X(was)} → ${X(now)}；判斷總數 ${D0(was)} → ${D0(now)}；變差 ${worse.length} 項，要說明 ${told.length} 項`);
for (const w of worse) console.log("變差：" + w); for (const w of told) console.log("說明：" + w); process.exit(worse.length ? 1 : 0);
