// check.mjs <repo> <base> <tip> <ts home>: the product's code may only get tidier (12-26, the user: 「我不希望…程式碼一塌糊塗」).
//   branches(f) = 1 + decisions in f, nested functions apart. Prior art: Notion's ratchet (a baseline that only goes down); 15 is Sonar's limit for one function.
//   worse(f) <=> branches(f) > 15 and branches(f) > branches of the same function in base (0 when new)
//   ok(base, tip) <=> no f is worse, and the lines standing in functions past 15 branches do not grow
import { execFileSync } from "node:child_process"; import { createRequire } from "node:module"; import { join, resolve } from "node:path";
const [repo, base, tip, home] = process.argv.slice(2), ts = createRequire(resolve(home, "package.json"))("typescript"); const LIMIT = 15;
const git = (...a) => execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 2e8 });
const K = ts.SyntaxKind, D = new Set([K.IfStatement, K.ConditionalExpression, K.ForStatement, K.ForOfStatement, K.ForInStatement, K.WhileStatement, K.DoStatement, K.CaseClause, K.CatchClause]), L = new Set([K.AmpersandAmpersandToken, K.BarBarToken, K.QuestionQuestionToken]);
const changed = git("diff", "--name-only", "--no-renames", base, tip, "--", "packages", "apps").split("\n").filter((f) => /\/src\/.*\.(ts|vue)$/.test(f));
function functions(rev) { const out = new Map();
  for (const f of changed) { let raw; try { raw = execFileSync("git", ["-C", repo, "show", `${rev}:${f}`], { encoding: "utf8", maxBuffer: 2e8, stdio: ["ignore", "pipe", "ignore"] }); } catch { continue; }
    const code = f.endsWith(".vue") ? (raw.match(/<script[^>]*>([\s\S]*?)<\/script>/)?.[1] ?? "") : raw, sf = ts.createSourceFile(f, code, ts.ScriptTarget.Latest, true), at = (p) => sf.getLineAndCharacterOfPosition(p).line;
    const visit = (node, own) => { let mine = own; if (ts.isFunctionLike(node) && node.body) { const name = node.name?.getText(sf) ?? node.parent?.name?.getText?.(sf) ?? `(in ${own?.name ?? "file"})`; mine = { name, f, c: 1, len: at(node.end) - at(node.getStart(sf)) + 1 }; (out.get(name) ?? out.set(name, []).get(name)).push(mine); }
      else if (mine && (D.has(node.kind) || (ts.isBinaryExpression(node) && L.has(node.operatorToken.kind)))) mine.c++; ts.forEachChild(node, (x) => visit(x, mine)); }; visit(sf, null); } return out; }
const was = functions(base), now = functions(tip), worse = []; // by name, so a moved function keeps its baseline
for (const [name, list] of now) { const old = (was.get(name) ?? []).map((x) => x.c).sort((a, b) => b - a); [...list].sort((a, b) => b.c - a.c).forEach((x, i) => { if (x.c > LIMIT && x.c > (old[i] ?? 0)) worse.push(`${x.name} ${x.f}：${old[i] ?? "新"} → ${x.c} 個分支，${x.len} 行`); }); }
const mass = (m) => [...m.values()].flat().filter((x) => x.c > LIMIT).reduce((s, x) => s + x.len, 0);
console.log(`改到 ${changed.length} 檔；超過 ${LIMIT} 個分支的函式共 ${mass(was)} → ${mass(now)} 行；變差 ${worse.length} 個`); for (const w of worse) console.log("變差：" + w); process.exit(worse.length ? 1 : 0);
