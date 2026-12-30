// node site-origins.mjs <base commit> : for every query call site, the newest commit since the base that wrote a line of
// its SQL text, as `key<TAB>commit<TAB>subject`. A site with no such commit kept its SQL: only the function around it moved.
import { execFileSync } from "node:child_process";
import { scanCallSites } from "../../../../packages/storage/bench/lib/call-sites.mjs";

const [base] = process.argv.slice(2);
const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 1 << 28 });

/** The commit, its time and its subject, of every line of `file`; undefined for a line the base already had. */
function blameOf(file) {
  const lines = [];
  const commits = new Map();
  let commit;
  for (const text of git("blame", "-w", "-M", "-C", "--porcelain", `${base}..HEAD`, "--", file).split("\n")) {
    const start = /^([0-9a-f]{40}) \d+ (\d+)/.exec(text);
    if (start) {
      commit = commits.get(start[1]) ?? { id: start[1], old: false };
      commits.set(start[1], commit);
      lines[Number(start[2])] = commit;
    } else if (text === "boundary") commit.old = true;
    else if (text.startsWith("committer-time ")) commit.time = Number(text.slice(15));
    else if (text.startsWith("summary ")) commit.subject = text.slice(8);
  }
  return lines.map((line) => (line.old ? undefined : line));
}

const blames = new Map();
for (const { key, file, line, sql } of scanCallSites().sites) {
  if (!blames.has(file)) blames.set(file, blameOf(file));
  const lineAt = (at) => sql.getSourceFile().getLineAndCharacterOfPosition(at).line + 1;
  const [from, to] = sql ? [lineAt(sql.getStart()), lineAt(sql.end)] : [line, line];
  const newest = blames.get(file).slice(from, to + 1).filter(Boolean).sort((a, b) => b.time - a.time)[0];
  console.log([key, newest?.id.slice(0, 9) ?? "-", newest?.subject ?? ""].join("\t"));
}
