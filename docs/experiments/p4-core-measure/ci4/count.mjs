/*
 * The two gated import cases, called directly: node count.mjs <built root> <db> <preview|reimport|bundle> <request> [mode]
 * The database is the one read-paths.bench.mjs leaves with WI_BENCH_CACHE; `bundle` writes the request file from it.
 * mode: time (default), count (statements, VM steps, JSON calls), alloc (heap allocated by function).
 * RESPONSE=<file> also writes the answer, to compare two builds.
 */
import { copyFileSync, mkdtempSync, statSync, writeFileSync } from "node:fs";
import { Session } from "node:inspector/promises";
import { dirname, join } from "node:path";
import process from "node:process";
import { performance } from "node:perf_hooks";
import { installProbe } from "../probe.mjs";
const [root, database, op, request, mode = "time"] = process.argv.slice(2);
const json = { parse: 0, parsedChars: 0, stringify: 0, writtenChars: 0 };
const probe = mode === "count" ? installProbe() : undefined;
if (mode === "count") {
  const { parse, stringify } = JSON;
  JSON.parse = (text, ...rest) => ((json.parse += 1), (json.parsedChars += String(text).length), parse(text, ...rest));
  JSON.stringify = (...args) => { const out = stringify(...args); json.stringify += 1; json.writtenChars += out?.length ?? 0; return out; };
}
const { WorkIntelligenceStore } = await import(`${root}/packages/storage/dist/index.js`);
const work = mkdtempSync(join(dirname(request), "run-"));
copyFileSync(database, join(work, "db.sqlite"));
const store = new WorkIntelligenceStore(join(work, "db.sqlite"));
if (op === "bundle") {
  const bundle = store.exportProjectData({ projectIds: store.listProjects().map((p) => p.id) });
  writeFileSync(request, `{"bundle":${JSON.stringify(bundle)}}`);
  store.close();
  console.log(statSync(request).size);
  process.exit(0);
}
const http = await import(`${root}/apps/server/dist/http.js`);
const path = join(work, "import.json");
copyFileSync(request, path);
const upload = { path, directory: work };
let session;
if (mode === "alloc") {
  session = new Session();
  session.connect();
  await session.post("HeapProfiler.startSampling", { samplingInterval: 65536, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true });
}
probe?.start();
const begun = performance.now();
const result = op === "preview" ? http.previewProjectDataImportUpload(store, upload) : http.importProjectDataUpload(store, upload);
const ms = performance.now() - begun;
const out = { ms: Math.round(ms), peakMiB: Math.round(process.resourceUsage().maxRSS / 1024) };
if (process.env.RESPONSE) writeFileSync(process.env.RESPONSE, JSON.stringify(result, null, 1));
if (session) {
  const { profile } = await session.post("HeapProfiler.stopSampling");
  const by = new Map();
  let total = 0;
  const walk = (node, stack) => {
    const { functionName, url } = node.callFrame;
    const names = url.includes("/packages/") || url.includes("/apps/") ? new Set([...stack, `${functionName || "(anonymous)"} ${url.split("/").at(-1)}`]) : stack;
    total += node.selfSize;
    for (const name of names) by.set(name, (by.get(name) ?? 0) + node.selfSize);
    for (const child of node.children) walk(child, names);
  };
  walk(profile.head, new Set());
  out.allocatedMiB = Math.round(total / 2 ** 20);
  out.by = Object.fromEntries([...by].sort((a, b) => b[1] - a[1]).map(([k, v]) => [k, Math.round(v / 2 ** 20)]));
}
if (probe) {
  const c = probe.report();
  writeFileSync(`${request}.${op}.sql.json`, JSON.stringify(c));
  Object.assign(out, { statements: c.statements, vmSteps: c.vmSteps, changes: c.changes, execCalls: c.execCalls, ...json });
  out.responseChars = JSON.stringify(result).length;
}
store.close();
console.log(JSON.stringify(out));
