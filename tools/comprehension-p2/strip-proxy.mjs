// The real MCP server with the text about an empty excerpt put back as fe076f58f had it: `strip-proxy.mjs <server.js>`.
import process from "node:process";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

/** [as the tree says it, as fe076f58f said it]; none holds a character JSON would escape. */
const TEXTS = [
  [" An empty excerpt: the record just changed and the index is behind; read it in full.", ""],
  ["completeness and an empty excerpt: see work_recall.", "completeness: see work_recall."],
  [
    "return compact hits with an `excerpt` of up to 110 characters. `truncated: true`: it is partial. Empty: the record just changed and the index is behind; read it in full.",
    "return compact hits, not complete records. Excerpts are limited to 110 characters; `truncated: true` means the excerpt is partial.",
  ],
  [
    "read its links with `work_get_session` (hits carry none; page with `linksCursor`).",
    "read that Session's links with `work_get_session` (recall hits carry no links; continue the links page with `linksCursor`).",
  ],
];

const child = spawn(process.execPath, [process.argv[2]], { stdio: ["pipe", "pipe", "inherit"] });
process.stdin.pipe(child.stdin);
createInterface({ input: child.stdout }).on("line", (line) =>
  process.stdout.write(`${TEXTS.reduce((text, [now, before]) => text.replaceAll(now, before), line)}\n`),
);
child.on("exit", (code) => process.exit(code ?? 1));
