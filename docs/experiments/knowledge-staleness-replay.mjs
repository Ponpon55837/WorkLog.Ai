// Knowledge staleness replay (research experiment, read-only for the source database).
//
// Usage (from the repository root after `pnpm build`):
//   node --experimental-sqlite docs/experiments/knowledge-staleness-replay.mjs <database> [--baseline <storage index.js>]
//   node --experimental-sqlite docs/experiments/knowledge-staleness-replay.mjs --self-check   (synthetic fictional data)
//
// It replays recorded verdicts on Knowledge and asks the store whether each item would have been flagged possibly
// stale at the moment of the verdict. A verdict is "still valid" (a manual confirmation, which Agent review
// confirmations also write), "stale" (the item was superseded by a newer Knowledge) or "archived" (archived without a
// successor; the reason is not recorded, so it is reported apart from "stale"). For every verdict time the
// replay rebuilds the state just before it on a temp copy: Sessions completed at or after the cluster start are
// removed and each judged Knowledge gets back the title, body, references, appliesTo, confirmation and review it had
// before the verdict (the latest knowledge_audit snapshot older than the verdict). Verdicts within one hour of each
// other share one copy. With --baseline, a second storage build (for example the previous release) evaluates the same
// copies so the two rules can be compared.
//
// Features. Independently of the store, the same prepared copy is read directly with node:sqlite and, per judged
// Knowledge K at its verdict time, the later Sessions are classified. since = max(K.lastConfirmedAt, K.createdAt) from the
// restored snapshot; later Sessions completed after since, not voided, same project, 1-20 changed files, excluding the
// Sessions K was recorded or last confirmed by. Paths are normalized with the product's normalizePath (storage dist
// search-text.js); terms come from its tokenize. A changed file is `exact` (equals a plain appliesTo entry), `covered`
// (inside a plain directory entry or matched by a glob) or none. A covered file is direct when K names it (a path-like
// word of references/title/body equals the file, a >= 2 segment suffix of it, or its basename when that basename is
// unique among K's covered changed paths); otherwise it is area. A Session is direct when any of its files is direct
// and area when it only has covered files. hub(p) is the share of the project's newest 200 focused Sessions that
// changed p (0 under 10 such Sessions). overlap counts shared distinctive terms between a Session (title, summary,
// outcomes, decisions, scope) and K (title, body, tags), path-like words removed and terms present in more than 20% of
// the window's Session texts removed. Output (counts per verdict class, and per half split at the median stale verdict
// time): histograms (direct and area Session counts, min hub, min file count, max overlap, distinct direct paths,
// basis, removed, days to the first direct Session, kind), two cross-tabs (min hub x max overlap, min hub x min
// files), and a grid of strong/weak counts over hub threshold H, size bound B, overlap threshold tau, combine
// (or/and) and the removed shortcut. `unreachable` counts verdicts with no later Session of any size. Approximation:
// the replay ignores Sessions the product would exclude for other reasons (for example parent/related links) and uses
// the window of the project's newest 200 focused Sessions both for hubs and for common terms.
//
// Safety. The source is opened read-only and copied with VACUUM INTO into a fresh 0700 temp directory that is deleted
// in `finally`. Every project on the copy is set to tracked with an empty root inside the temp directory. The output is
// one JSON document of counts only; before printing, a leak scan checks it for every id, title and path read from the
// database (Session and Knowledge titles and changed files included) and exits 2 without output on a hit.
import assert from "node:assert/strict";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";

const CLUSTER_MS = 60 * 60 * 1000;
const PAGE_SIZE = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const WINDOW_SIZE = 200;
const MIN_WINDOW_FOR_HUBS = 10;
const COMMON_TERM_SHARE = 0.2;
const MAX_FOCUSED_FILES = 20;
const BASIS_ORDER = ["exact", "mention-full", "mention-suffix", "mention-name"];
const CLASSES = ["valid", "stale", "archived"];
const HALVES = ["all", "first", "second"];
const GRID_HUBS = [0.05, 0.1, 0.15, 0.25, "off"];
const GRID_SIZES = [8, 15, 30, "off"];
const GRID_TAUS = [1, 2, 3, "off"];
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const defaultStorage = join(repositoryRoot, "packages/storage/dist/index.js");

function parseArguments(argv) {
  const options = { database: undefined, baseline: undefined, selfCheck: false };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value === "--self-check") options.selfCheck = true;
    else if (value === "--baseline") options.baseline = resolve(argv[++index] ?? "");
    else if (!options.database) options.database = resolve(value);
  }
  if (!options.database && !options.selfCheck) throw new Error("usage: knowledge-staleness-replay.mjs <database> [--baseline <storage>]");
  return options;
}

function readVerdicts(source) {
  const confirmations = source
    .prepare(
      `SELECT f.knowledge_id AS knowledgeId, f.project_id AS projectId, f.occurred_at AS at
         FROM knowledge_feedback f WHERE f.kind = 'manual_confirm'`,
    )
    .all()
    .map((row) => ({ ...row, verdict: "valid" }));
  const supersedes = source
    .prepare(
      `SELECT k.supersedes_id AS knowledgeId, k.project_id AS projectId, k.created_at AS at
         FROM knowledge k WHERE k.supersedes_id IS NOT NULL`,
    )
    .all()
    .map((row) => ({ ...row, verdict: "stale" }));
  const archives = source
    .prepare(
      `SELECT a.knowledge_id AS knowledgeId, a.project_id AS projectId, a.occurred_at AS at
         FROM knowledge_audit a
        WHERE a.action = 'archived'
          AND NOT EXISTS (SELECT 1 FROM knowledge k WHERE k.supersedes_id = a.knowledge_id)`,
    )
    .all()
    .map((row) => ({ ...row, verdict: "archived" }));
  return [...confirmations, ...supersedes, ...archives].sort((left, right) => left.at.localeCompare(right.at));
}

function clusterVerdicts(verdicts) {
  const clusters = [];
  for (const verdict of verdicts) {
    const current = clusters.at(-1);
    if (current && Date.parse(verdict.at) - Date.parse(current.start) <= CLUSTER_MS) current.verdicts.push(verdict);
    else clusters.push({ start: verdict.at, verdicts: [verdict] });
  }
  return clusters;
}

function snapshotBefore(source, knowledgeId, at) {
  const row = source
    .prepare(
      `SELECT after_json AS json FROM knowledge_audit
        WHERE knowledge_id = ? AND occurred_at < ? ORDER BY occurred_at DESC, id DESC LIMIT 1`,
    )
    .get(knowledgeId, at);
  if (!row) return undefined;
  try {
    return JSON.parse(row.json);
  } catch {
    return undefined;
  }
}

function prepareCopy(copyPath, directory, cluster, snapshots) {
  const db = new DatabaseSync(copyPath);
  try {
    db.exec("PRAGMA foreign_keys = OFF");
    db.exec("BEGIN");
    db.prepare("DELETE FROM sessions WHERE completed_at >= ?").run(cluster.start);
    const projects = db.prepare("SELECT id FROM projects ORDER BY id").all();
    const track = db.prepare("UPDATE projects SET status = 'tracked', root_path = ? WHERE id = ?");
    projects.forEach((project, index) => {
      const root = join(directory, `root-${index}`);
      mkdirSync(root, { recursive: true });
      track.run(root, project.id);
    });
    const restore = db.prepare(
      `UPDATE knowledge SET status = 'active', title = ?, body = ?, references_json = ?, applies_to_json = ?,
              last_confirmed_at = ?, last_confirmed_session_id = ?, review_json = ? WHERE id = ?`,
    );
    for (const [knowledgeId, snapshot] of snapshots) {
      restore.run(
        snapshot.title,
        snapshot.body,
        JSON.stringify(snapshot.references ?? []),
        JSON.stringify(snapshot.appliesTo ?? []),
        snapshot.lastConfirmedAt ?? null,
        snapshot.lastConfirmedSessionId ?? null,
        snapshot.review ? JSON.stringify(snapshot.review) : null,
        knowledgeId,
      );
    }
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

function evaluate(Store, copyPath, wanted) {
  const store = new Store(copyPath);
  const results = new Map();
  try {
    const projects = new Set([...wanted.values()]);
    for (const projectId of projects) {
      for (let page = 1; ; page += 1) {
        const result = store.searchKnowledge({ projectId, status: "active", page, pageSize: PAGE_SIZE });
        for (const item of result.items ?? []) {
          if (!wanted.has(item.id)) continue;
          const applies = new Set((item.appliesTo ?? []).map((entry) => entry.toLowerCase().replace(/\/+$/, "")));
          const paths = item.possiblyStale?.paths ?? [];
          results.set(item.id, {
            reason: item.possiblyStale?.reason,
            trigger: paths.some((path) => applies.has(path.toLowerCase())) ? "exact" : "covered",
            sessions: item.possiblyStale?.sessionCount ?? 0,
            globs: (item.appliesTo ?? []).some((entry) => /[*?]/.test(entry)),
            unchecked: item.stalenessUnchecked === true,
            directSessions: item.possiblyStale?.directSessions ?? 0,
          });
        }
        if (!result.pageInfo?.hasNext) break;
      }
    }
  } finally {
    store.close();
  }
  return results;
}

function emptyTally() {
  return {
    judged: 0,
    notFound: 0,
    unchecked: 0,
    flagged: 0,
    reasons: {},
    triggers: {},
    sessionCounts: {},
    labels: {},
    withGlobs: 0,
  };
}

function increment(counts, key) {
  counts[key] = (counts[key] ?? 0) + 1;
}

function bandOf(count) {
  if (count <= 1) return "1";
  if (count <= 4) return "2-4";
  if (count <= 9) return "5-9";
  return "10+";
}

function tally(bucket, outcome) {
  bucket.judged += 1;
  if (!outcome) {
    bucket.notFound += 1;
    return;
  }
  if (outcome.unchecked) bucket.unchecked += 1;
  if (outcome.globs) bucket.withGlobs += 1;
  if (!outcome.reason) return;
  bucket.flagged += 1;
  increment(bucket.labels, outcome.directSessions > 0 ? "direct" : "areaOnly");
  increment(bucket.reasons, outcome.reason);
  increment(bucket.triggers, outcome.trigger);
  increment(bucket.sessionCounts, bandOf(outcome.sessions));
}

function addSecret(secrets, value) {
  if (typeof value === "string" && value.length >= 8) secrets.add(value);
}

function parseJson(text, fallback) {
  try {
    return JSON.parse(text) ?? fallback;
  } catch {
    return fallback;
  }
}

function stringsOf(value) {
  return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
}

function trimWord(word) {
  return word.replace(/^[\s"'`([{<]+/, "").replace(/[\s"'`)\]}>.,;:!?]+$/, "");
}

function splitWords(text) {
  return text.split(/[\s(),]+/).map(trimWord).filter(Boolean);
}

function isPathLike(normalized) {
  if (normalized.includes("://")) return false;
  if (normalized.includes("/")) return true;
  return /^[^\s/]*[a-z0-9_-]\.[a-z][a-z0-9]{1,7}$/.test(normalized);
}

function termsOf(text, search) {
  const kept = splitWords(text).filter((word) => !isPathLike(search.normalizePath(word)));
  return new Set(search.tokenize(kept.join(" ")));
}

function globMatcher(pattern) {
  let source = "";
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === "*" && pattern[index + 1] === "*") {
      source += ".*";
      index += 1;
    } else if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${source}$`);
}

function coverageOf(appliesTo) {
  const plain = new Set();
  const globs = [];
  for (const entry of appliesTo) {
    if (/[*?]/.test(entry)) globs.push(globMatcher(entry));
    else plain.add(entry);
  }
  return (file) => {
    if (plain.has(file)) return "exact";
    for (const entry of plain) if (file.startsWith(`${entry}/`)) return "covered";
    return globs.some((glob) => glob.test(file)) ? "covered" : "none";
  };
}

function removedPathsOf(changesJson, search) {
  const removed = new Set();
  for (const change of parseJson(changesJson, [])) {
    if (!change || typeof change !== "object") continue;
    if (change.status === "deleted" && typeof change.path === "string") removed.add(search.normalizePath(change.path));
    if (change.status === "renamed" && typeof change.previousPath === "string")
      removed.add(search.normalizePath(change.previousPath));
  }
  return removed;
}

function loadProject(db, projectId, ctx) {
  const rows = db
    .prepare(
      `SELECT id, title, summary, work_summary_json AS work, completed_at AS completedAt,
              changed_files_json AS files, changed_file_changes_json AS changes
         FROM sessions WHERE project_id = ? AND voided_at IS NULL ORDER BY completed_at DESC, id DESC`,
    )
    .all(projectId);
  const all = rows.map((row) => ({ id: row.id, completedAt: Date.parse(row.completedAt) }));
  const focused = [];
  for (const row of rows) {
    const files = [...new Set(stringsOf(parseJson(row.files, [])).map((file) => ctx.search.normalizePath(file)))].filter(Boolean);
    if (files.length < 1 || files.length > MAX_FOCUSED_FILES) continue;
    const work = parseJson(row.work, {});
    const text = [row.title, row.summary, ...["outcomes", "decisions", "scope"].flatMap((key) => stringsOf(work?.[key]))].join(" ");
    addSecret(ctx.secrets, row.title);
    files.forEach((file) => addSecret(ctx.secrets, file));
    focused.push({
      id: row.id,
      completedAt: Date.parse(row.completedAt),
      files,
      removed: removedPathsOf(row.changes, ctx.search),
      terms: termsOf(text, ctx.search),
    });
  }
  const window = focused.slice(0, WINDOW_SIZE);
  const pathCounts = new Map();
  const termCounts = new Map();
  for (const session of window) {
    for (const file of session.files) pathCounts.set(file, (pathCounts.get(file) ?? 0) + 1);
    for (const term of session.terms) termCounts.set(term, (termCounts.get(term) ?? 0) + 1);
  }
  const common = new Set([...termCounts].filter(([, count]) => count / window.length > COMMON_TERM_SHARE).map(([term]) => term));
  const hub = (file) => (window.length < MIN_WINDOW_FOR_HUBS ? 0 : (pathCounts.get(file) ?? 0) / window.length);
  return { all, focused, common, hub };
}

function mentionedWords(row, ctx) {
  const texts = [...stringsOf(parseJson(row.references, [])), row.title, row.body];
  const words = new Set();
  for (const word of texts.flatMap(splitWords)) {
    const normalized = ctx.search.normalizePath(word);
    if (isPathLike(normalized)) words.add(normalized);
  }
  return words;
}

function mentionBasis(file, words, uniqueNames) {
  if (words.has(file)) return "mention-full";
  for (const word of words) if (word.includes("/") && file.endsWith(`/${word}`)) return "mention-suffix";
  const name = basename(file);
  return words.has(name) && uniqueNames.has(name) ? "mention-name" : undefined;
}

function uniqueBasenames(paths) {
  const counts = new Map();
  for (const path of paths) counts.set(basename(path), (counts.get(basename(path)) ?? 0) + 1);
  return new Set([...counts].filter(([, count]) => count === 1).map(([name]) => name));
}

function overlapOf(session, knowledgeTerms, common) {
  let shared = 0;
  for (const term of session.terms) if (knowledgeTerms.has(term) && !common.has(term)) shared += 1;
  return shared;
}

function knowledgeFeatures(db, verdict, projects, ctx) {
  const row = db
    .prepare(
      `SELECT project_id AS projectId, session_id AS sessionId, kind, title, body, tags_json AS tags,
              references_json AS refs, applies_to_json AS applies, created_at AS createdAt,
              last_confirmed_at AS confirmedAt, last_confirmed_session_id AS confirmedSessionId
         FROM knowledge WHERE id = ?`,
    )
    .get(verdict.knowledgeId);
  if (!row) return undefined;
  const appliesTo = stringsOf(parseJson(row.applies, [])).map((entry) => ctx.search.normalizePath(entry));
  [row.title, ...appliesTo, ...stringsOf(parseJson(row.refs, []))].forEach((value) => addSecret(ctx.secrets, value));
  if (!projects.has(row.projectId)) projects.set(row.projectId, loadProject(db, row.projectId, ctx));
  const project = projects.get(row.projectId);
  const since = Math.max(Date.parse(row.createdAt), row.confirmedAt ? Date.parse(row.confirmedAt) : 0);
  const excluded = new Set([row.sessionId, row.confirmedSessionId]);
  const later = project.focused.filter((session) => session.completedAt > since && !excluded.has(session.id));
  const coverage = coverageOf(appliesTo);
  const covered = new Map();
  for (const session of later)
    for (const file of session.files) if (coverage(file) !== "none") covered.set(file, coverage(file));
  const words = mentionedWords(row, ctx);
  const uniqueNames = uniqueBasenames(covered.keys());
  const basisOf = (file) => {
    if (covered.get(file) === "exact") return "exact";
    return mentionBasis(file, words, uniqueNames);
  };
  const knowledgeTerms = termsOf([row.title, row.body, ...stringsOf(parseJson(row.tags, []))].join(" "), ctx.search);
  const direct = [];
  const area = [];
  const directPaths = new Map();
  for (const session of later) {
    const coveredFiles = session.files.filter((file) => covered.has(file));
    if (coveredFiles.length === 0) continue;
    const directFiles = coveredFiles.filter((file) => basisOf(file));
    const overlap = overlapOf(session, knowledgeTerms, project.common);
    if (directFiles.length === 0) {
      area.push({ overlap });
      continue;
    }
    directFiles.forEach((file) => directPaths.set(file, basisOf(file)));
    direct.push({
      minHub: Math.min(...directFiles.map(project.hub)),
      fileCount: session.files.length,
      overlap,
      removed: directFiles.some((file) => session.removed.has(file)),
      completedAt: session.completedAt,
    });
  }
  const bases = new Set(directPaths.values());
  const firstDirect = Math.min(...direct.map((session) => session.completedAt));
  const maxOf = (items) => (items.length === 0 ? null : Math.max(...items.map((item) => item.overlap)));
  return {
    cls: verdict.verdict,
    at: Date.parse(verdict.at),
    kind: row.kind,
    unreachable: !project.all.some((session) => session.completedAt > since && !excluded.has(session.id)),
    directCount: direct.length,
    areaCount: area.length,
    minHub: direct.length === 0 ? null : Math.min(...direct.map((session) => session.minHub)),
    minFiles: direct.length === 0 ? null : Math.min(...direct.map((session) => session.fileCount)),
    maxOverlapDirect: maxOf(direct),
    maxOverlapArea: maxOf(area),
    distinctDirectPaths: directPaths.size,
    basis: BASIS_ORDER.find((basis) => bases.has(basis)) ?? null,
    anyRemoved: direct.some((session) => session.removed),
    daysToFirstDirect: direct.length === 0 ? null : (firstDirect - since) / DAY_MS,
    direct,
  };
}

function countBand(count) {
  if (count <= 1) return String(count);
  return count <= 4 ? "2-4" : "5+";
}

function hubBand(share) {
  if (share === null) return "none";
  const percent = share * 100;
  if (percent < 2) return "<2%";
  if (percent < 5) return "2-5%";
  if (percent < 10) return "5-10%";
  return percent < 20 ? "10-20%" : ">=20%";
}

function filesBand(count) {
  if (count === null) return "none";
  if (count <= 3) return "1-3";
  if (count <= 8) return "4-8";
  if (count <= 15) return "9-15";
  return count <= 30 ? "16-30" : "31+";
}

function overlapBand(count) {
  if (count === null) return "none";
  if (count <= 2) return String(count);
  return count <= 4 ? "3-4" : "5+";
}

function daysBand(days) {
  if (days === null) return "none";
  if (days < 7) return "<7";
  return days <= 30 ? "7-30" : "30+";
}

const HISTOGRAMS = {
  directSessions: (record) => countBand(record.directCount),
  areaSessions: (record) => countBand(record.areaCount),
  minHub: (record) => hubBand(record.minHub),
  minFiles: (record) => filesBand(record.minFiles),
  maxOverlapDirect: (record) => overlapBand(record.maxOverlapDirect),
  maxOverlapArea: (record) => overlapBand(record.maxOverlapArea),
  distinctDirectPaths: (record) => (record.distinctDirectPaths === 0 ? "none" : String(Math.min(record.distinctDirectPaths, 3))),
  basis: (record) => record.basis ?? "none",
  anyRemoved: (record) => (record.anyRemoved ? "yes" : "no"),
  daysToFirstDirect: (record) => daysBand(record.daysToFirstDirect),
  kind: (record) => record.kind,
};

function histogramOf(records, bucketOf) {
  const counts = {};
  for (const record of records) increment(counts, bucketOf(record));
  return counts;
}

function crossTabOf(records, rowOf, columnOf) {
  const table = {};
  for (const record of records) {
    const row = (table[rowOf(record)] ??= {});
    increment(row, columnOf(record));
  }
  return table;
}

function isStrong(record, point) {
  return record.direct.some((session) => {
    if (point.removedShortcut && session.removed) return true;
    if (point.size !== "off" && session.fileCount > point.size) return false;
    const terms = [];
    if (point.hub !== "off") terms.push(session.minHub < point.hub);
    if (point.tau !== "off") terms.push(session.overlap >= point.tau);
    if (terms.length === 0) return true;
    return point.combine === "and" ? terms.every(Boolean) : terms.some(Boolean);
  });
}

function gridPoints() {
  const points = [];
  for (const hub of GRID_HUBS)
    for (const size of GRID_SIZES)
      for (const tau of GRID_TAUS)
        for (const combine of ["or", "and"])
          for (const removedShortcut of [true, false]) points.push({ hub, size, tau, combine, removedShortcut });
  return points;
}

function gridCounts(groups, point) {
  const counts = {};
  for (const [cls, records] of Object.entries(groups)) {
    let strong = 0;
    let weak = 0;
    for (const record of records) {
      if (isStrong(record, point)) strong += 1;
      else if (record.directCount + record.areaCount > 0) weak += 1;
    }
    counts[cls] = { strong, weak };
  }
  return counts;
}

function aggregateFeatures(records) {
  const direct = records.filter((record) => record.directCount > 0);
  return {
    n: records.length,
    unreachable: records.filter((record) => record.unreachable).length,
    histograms: Object.fromEntries(Object.entries(HISTOGRAMS).map(([name, bucketOf]) => [name, histogramOf(records, bucketOf)])),
    crossTabs: {
      minHubByMaxOverlap: crossTabOf(direct, HISTOGRAMS.minHub, HISTOGRAMS.maxOverlapDirect),
      minHubByMinFiles: crossTabOf(direct, HISTOGRAMS.minHub, HISTOGRAMS.minFiles),
    },
  };
}

function summarizeFeatures(records) {
  const staleTimes = records.filter((record) => record.cls === "stale").map((record) => record.at).sort((a, b) => a - b);
  const split = staleTimes.length === 0 ? Infinity : staleTimes[Math.floor(staleTimes.length / 2)];
  const inHalf = (record, half) => half === "all" || (half === "first") === record.at < split;
  const groupsOf = (half) =>
    Object.fromEntries(CLASSES.map((cls) => [cls, records.filter((record) => record.cls === cls && inHalf(record, half))]));
  const halves = Object.fromEntries(HALVES.map((half) => [half, groupsOf(half)]));
  return {
    byClass: Object.fromEntries(
      CLASSES.map((cls) => [cls, Object.fromEntries(HALVES.map((half) => [half, aggregateFeatures(halves[half][cls])]))]),
    ),
    grid: gridPoints().map((point) => ({
      hub: point.hub,
      size: point.size,
      tau: point.tau,
      combine: point.combine,
      removedShortcut: point.removedShortcut,
      counts: Object.fromEntries(HALVES.map((half) => [half, gridCounts(halves[half], point)])),
    })),
  };
}

function leaks(output, secrets) {
  return [...secrets].some((secret) => output.includes(secret));
}

async function replay(databasePath, builds, search) {
  const directory = mkdtempSync(join(tmpdir(), "wi-staleness-replay-"));
  chmodSync(directory, 0o700);
  const ctx = { search, secrets: new Set() };
  const secrets = ctx.secrets;
  const source = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const verdicts = readVerdicts(source);
    const clusters = clusterVerdicts(verdicts);
    const summary = Object.fromEntries(
      Object.keys(builds).map((name) => [name, { valid: emptyTally(), stale: emptyTally(), archived: emptyTally() }]),
    );
    const flaggedByBoth = {
      valid: 0,
      stale: 0,
      archived: 0,
      onlyBaseline: { valid: 0, stale: 0, archived: 0 },
      onlyCurrent: { valid: 0, stale: 0, archived: 0 },
    };
    const featureRecords = [];
    let skippedNoBaseline = 0;
    for (const [index, cluster] of clusters.entries()) {
      const snapshots = new Map();
      const wanted = new Map();
      const judged = [];
      for (const verdict of cluster.verdicts) {
        const snapshot = snapshotBefore(source, verdict.knowledgeId, verdict.at);
        if (!snapshot) {
          skippedNoBaseline += 1;
          continue;
        }
        for (const value of [verdict.knowledgeId, verdict.projectId, snapshot.title, ...(snapshot.appliesTo ?? [])])
          addSecret(secrets, value);
        snapshots.set(verdict.knowledgeId, snapshot);
        wanted.set(verdict.knowledgeId, verdict.projectId);
        judged.push(verdict);
      }
      if (judged.length === 0) continue;
      const base = join(directory, `cluster-${index}.sqlite`);
      source.exec(`VACUUM INTO '${base.replaceAll("'", "''")}'`);
      prepareCopy(base, directory, cluster, snapshots);
      const prepared = new DatabaseSync(base, { readOnly: true });
      try {
        const projects = new Map();
        for (const verdict of judged) {
          const record = knowledgeFeatures(prepared, verdict, projects, ctx);
          if (record) featureRecords.push(record);
        }
      } finally {
        prepared.close();
      }
      const outcomes = {};
      for (const [name, Store] of Object.entries(builds)) {
        const copy = join(directory, `cluster-${index}-${name}.sqlite`);
        copyFileSync(base, copy);
        outcomes[name] = evaluate(Store, copy, wanted);
        rmSync(copy, { force: true });
      }
      rmSync(base, { force: true });
      for (const verdict of judged) {
        for (const name of Object.keys(builds)) tally(summary[name][verdict.verdict], outcomes[name].get(verdict.knowledgeId));
        if (!builds.baseline) continue;
        const before = Boolean(outcomes.baseline.get(verdict.knowledgeId)?.reason);
        const after = Boolean(outcomes.current.get(verdict.knowledgeId)?.reason);
        if (before && after) flaggedByBoth[verdict.verdict] += 1;
        else if (before) flaggedByBoth.onlyBaseline[verdict.verdict] += 1;
        else if (after) flaggedByBoth.onlyCurrent[verdict.verdict] += 1;
      }
    }
    const output = JSON.stringify(
      {
        verdicts: verdicts.length,
        clusters: clusters.length,
        skippedNoBaseline,
        summary,
        ...(builds.baseline ? { comparison: flaggedByBoth } : {}),
        features: summarizeFeatures(featureRecords),
      },
      null,
      2,
    );
    return { output, leaked: leaks(output, secrets), secrets };
  } finally {
    source.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

const sleepCell = new Int32Array(new SharedArrayBuffer(4));
function tick() {
  const start = Date.now();
  do Atomics.wait(sleepCell, 0, 0, 2);
  while (Date.now() <= start);
}

function seedSynthetic(Store, databasePath, base) {
  const root = join(base, "fictional-harbor");
  mkdirSync(root, { recursive: true });
  const store = new Store(databasePath);
  let counter = 0;
  const project = store.addProject("Fictional harbor", root);
  store.updateProject(project.id, { status: "tracked" });
  const knowledge = (title, body, appliesTo, extra = {}) => {
    tick();
    const result = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: `replay-knowledge-${counter++}`,
      kind: "pattern",
      title,
      body,
      appliesTo,
      ...extra,
    });
    assert.equal(result.outcome, "knowledge_recorded");
    return result.knowledge.id;
  };
  const session = (title, files) => {
    tick();
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `replay-session-${counter++}`,
      title,
      summary: `${title}.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: files,
      verification: { status: "passed" },
    });
    assert.equal(result.outcome, "finalized");
  };
  const exactKnowledge = knowledge("Plover gate hinge rule", "Oil the hinge.", ["src/dock/gate.ts"]);
  const mentionedKnowledge = knowledge("Lantern beam rule", "Keep src/lantern/beam.ts aligned.", ["src/lantern/"]);
  const areaKnowledge = knowledge("Kelp frond habit", "Trim fronds.", ["src/kelp/**"]);
  session("Polish dock gate hinge", ["src/dock/gate.ts"]);
  session("Trim lantern beam", ["src/lantern/beam.ts", "src/lantern/lens.ts"]);
  session("Comb kelp frond", ["src/kelp/frond.ts"]);
  for (let index = 0; index < 12; index += 1) session(`Sort crate ${index}`, [`src/crate/item-${index}.ts`]);
  const lateKnowledge = knowledge("Quokka tide table", "Read the table.", ["src/never/"]);
  tick();
  assert.equal(store.updateKnowledge({ projectRoot: root, knowledgeId: exactKnowledge, confirm: true }).outcome, "knowledge_updated");
  knowledge("Lantern beam rule revised", "Keep the beam aligned.", [], { supersedesId: mentionedKnowledge });
  knowledge("Quokka tide table revised", "Read the table twice.", [], { supersedesId: lateKnowledge });
  tick();
  assert.equal(store.updateKnowledge({ projectRoot: root, knowledgeId: areaKnowledge, status: "archived" }).outcome, "knowledge_updated");
  store.close();
}

function assertShape(report) {
  const { features } = report;
  assert.deepEqual(Object.keys(features), ["byClass", "grid"]);
  assert.equal(features.grid.length, GRID_HUBS.length * GRID_SIZES.length * GRID_TAUS.length * 4);
  for (const cls of CLASSES) for (const half of HALVES) assert.ok(features.byClass[cls][half].histograms.directSessions);
  const all = (cls) => features.byClass[cls].all;
  assert.equal(all("valid").histograms.directSessions["1"], 1);
  assert.equal(all("valid").histograms.basis.exact, 1);
  assert.equal(all("stale").histograms.basis["mention-full"], 1);
  assert.equal(all("stale").unreachable, 1);
  assert.equal(all("archived").histograms.areaSessions["1"], 1);
  assert.equal(all("archived").histograms.directSessions["0"], 1);
  assert.equal(all("valid").crossTabs.minHubByMinFiles["5-10%"]["1-3"], 1);
  const loose = features.grid.find(
    (point) => point.hub === "off" && point.size === "off" && point.tau === "off" && point.combine === "or" && !point.removedShortcut,
  );
  assert.deepEqual(loose.counts.all.valid, { strong: 1, weak: 0 });
  assert.deepEqual(loose.counts.all.stale, { strong: 1, weak: 0 });
  assert.deepEqual(loose.counts.all.archived, { strong: 0, weak: 1 });
  assert.equal(report.summary.current.valid.judged, 1);
}

async function selfCheck(Store, search) {
  const base = mkdtempSync(join(tmpdir(), "wi-staleness-replay-selfcheck-"));
  chmodSync(base, 0o700);
  try {
    const databasePath = join(base, "synthetic.sqlite");
    seedSynthetic(Store, databasePath, base);
    const { output, leaked, secrets } = await replay(databasePath, { current: Store }, search);
    assert.equal(leaked, false);
    assert.ok(leaks("x Polish dock gate hinge y", secrets));
    assert.ok(!output.includes("gate.ts"));
    assertShape(JSON.parse(output));
    return { selfCheck: "passed", features: Object.keys(JSON.parse(output).features) };
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const storage = await import(pathToFileURL(defaultStorage).href);
  const search = await import(pathToFileURL(join(dirname(defaultStorage), "search-text.js")).href);
  if (options.selfCheck) {
    process.stdout.write(`${JSON.stringify(await selfCheck(storage.WorkIntelligenceStore, search), null, 2)}\n`);
    return;
  }
  const builds = { current: storage.WorkIntelligenceStore };
  if (options.baseline) builds.baseline = (await import(pathToFileURL(options.baseline).href)).WorkIntelligenceStore;
  const { output, leaked } = await replay(options.database, builds, search);
  if (leaked) {
    process.stderr.write("leak scan failed\n");
    process.exitCode = 2;
    return;
  }
  process.stdout.write(`${output}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error?.code ?? error?.name ?? "Error"}\n`);
  process.exitCode = 1;
});
