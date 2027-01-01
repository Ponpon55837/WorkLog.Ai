// Writes `release-1.7.36.sqlite.gz`: synthetic reminders hidden by the 1.7.36 build itself, one project per case.
//   node tests/fixtures/reminders/generate.mjs <a built checkout of 1.7.36>
import crypto from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join, resolve } from "node:path";
import process from "node:process";
import { DatabaseSync } from "node:sqlite";
import { mock } from "node:test";
import { pathToFileURL, URL } from "node:url";
import { gzipSync } from "node:zlib";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.ts";

const release = resolve(process.argv[2]);
const product = await import(pathToFileURL(join(release, "packages/storage/dist/index.js")).href);

let ids = 0;
crypto.randomUUID = () => {
  ids += 1;
  const head = ((ids * 2654435761) % 2 ** 32).toString(16).padStart(8, "0");
  return `${head}-0000-4000-8000-${ids.toString(16).padStart(12, "0")}`;
};
syncBuiltinESMExports();
let now = Date.UTC(2030, 0, 1, 8);
mock.timers.enable({ apis: ["Date"], now });
const tick = () => {
  now += 1000;
  mock.timers.setTime(now);
  return new Date(now).toISOString();
};

const scratch = makeTemporaryDirectory("wi-release-reminders-");
const path = join(scratch, "work.db");
const store = new product.WorkIntelligenceStore(path, { backup: { directory: join(scratch, "backups") } });
const FRAME = "src/hive/frame.ts";
const SLUG = "architecture";
let keys = 0;
const ok = (result, expected) => {
  if (!expected.test(result?.outcome ?? "")) throw new Error(JSON.stringify(result).slice(0, 300));
  return result;
};

function project(name) {
  const root = join(scratch, name);
  mkdirSync(root);
  const { id } = store.addProject(name, root);
  store.updateProject(id, { status: "tracked" });
  const session = ({
    files = ["docs/other.md"],
    contradicts,
    items = [],
    decisions = [],
    verified = true,
    at,
    same,
  } = {}) => {
    const t = same ? new Date(now).toISOString() : tick();
    return ok(
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `s-${(keys += 1)}`,
        title: `Fictional ${keys}`,
        summary: "Fictional.",
        completedAt: at ?? t,
        changedFiles: files,
        ...(verified ? { verification: { status: "passed" } } : {}),
        ...(contradicts ? { contradictedKnowledgeIds: contradicts } : {}),
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: decisions.map((text) => ({ text, origin: "agent_autonomous" })),
          verification: [],
          nextSteps: items,
        },
      }),
      /^finalized/,
    ).session.id;
  };
  const request = () => {
    tick();
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: SLUG });
  };
  const context = () => {
    tick();
    return ok(store.getKnowledgePageContext({ projectRoot: root, slug: SLUG }), /^knowledge_page_context/);
  };
  const write = (sources) => {
    request();
    const { reviewToken } = context();
    tick();
    ok(
      store.saveKnowledgePage({
        projectRoot: root,
        slug: SLUG,
        idempotencyKey: `p-${(keys += 1)}`,
        reviewToken,
        sections: [{ heading: "Hive", content: "Fictional rule.", sourceSessionIds: sources }],
      }),
      /^knowledge_page/,
    );
  };
  const items = () => ok(store.getAttention({ projectId: id, pageSize: 50 }), /^attention$/).items;
  /** Hides the one reminder of `kind`. */
  const hide = (kind) => {
    tick();
    const item = items().find((candidate) => candidate.kind === kind);
    if (!item) throw new Error(`${name} has no ${kind} reminder: ${JSON.stringify(items())}`);
    ok(
      store.updateAttentionPreference({
        projectId: id,
        kind,
        sourceId: item.sourceId,
        sourceRevision: item.sourceRevision,
        expectedRevision: item.preference.revision,
        action: "hide",
      }),
      /^attention_preference$/,
    );
  };
  return { id, root, session, request, context, write, hide };
}

// A Session that arrived late.
{
  const p = project("late");
  const s = p.session({ files: [FRAME] });
  p.write([s]);
  p.session({ files: [FRAME], at: "2029-12-01T00:00:00.000Z" });
  p.request();
  p.hide("knowledge_page");
}
// Sessions in the millisecond of the page's position.
{
  const p = project("tied");
  const s = p.session({ files: [FRAME] });
  p.write([s]);
  const same = [p.session()];
  for (let i = 0; i < 5; i++) same.push(p.session({ same: true }));
  const { reviewToken } = p.context();
  tick();
  ok(
    store.markKnowledgePageChecked({ projectRoot: p.root, slug: SLUG, throughSessionId: same.sort()[3], reviewToken }),
    /./,
  );
  p.request();
  p.hide("knowledge_page");
}
// An earlier Session marked as checked after the save.
{
  const p = project("checked-behind");
  const earlier = p.session();
  const s = p.session({ files: [FRAME] });
  p.write([s]);
  const { reviewToken } = p.context();
  tick();
  ok(store.markKnowledgePageChecked({ projectRoot: p.root, slug: SLUG, throughSessionId: earlier, reviewToken }), /./);
  for (let i = 0; i < 3; i++) p.session();
  p.hide("knowledge_page");
}
// The cited source voided, then an unrelated Session that arrived late.
{
  const p = project("voided-source");
  const s = p.session({ files: [FRAME] });
  p.write([s]);
  tick();
  ok(store.setSessionVoid({ sessionId: s, voided: true, reason: "Fictional." }), /updated/);
  p.session({ at: "2029-12-01T00:00:00.000Z" });
  p.hide("knowledge_page");
}
// One hidden reminder of every other kind, and a second project that is then paused.
for (const name of ["every-kind", "paused"]) {
  const p = project(name);
  tick();
  ok(
    store.recordKnowledge({
      projectRoot: p.root,
      idempotencyKey: `r-${(keys += 1)}`,
      kind: "gotcha",
      appliesTo: [FRAME],
      title: "Fictional rule",
      body: "Fictional body.",
    }),
    /recorded/,
  );
  p.session({ files: [FRAME], items: ["Fictional item"], decisions: ["Fictional decision."], verified: false });
  tick();
  ok(store.createReportSynthesisRequest({ period: "day", date: "2030-01-01", timeZone: "UTC", projectId: p.id }), /./);
  tick();
  ok(store.createMetadataBackfillRequest({ projectId: p.id }), /./);
  for (const kind of ["knowledge", "outstanding", "metadata", "decision", "synthesis", "backfill"]) p.hide(kind);
  if (name === "paused") store.updateProject(p.id, { status: "paused" });
}
// Hidden, then news: 1.7.36 shows it again, so the upgrade must not hide it.
{
  const p = project("came-back");
  p.session({ items: ["Fictional item"] });
  p.hide("outstanding");
  p.session({ items: ["Another fictional item"] });
}

store.close();
const db = new DatabaseSync(path);
db.exec("PRAGMA journal_mode = DELETE; VACUUM");
db.close();
writeFileSync(new URL("release-1.7.36.sqlite.gz", import.meta.url), gzipSync(readFileSync(path), { level: 9 }));
rmSync(scratch, { recursive: true, force: true });
