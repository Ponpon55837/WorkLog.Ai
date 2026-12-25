// One import per line: what is stored here, what the file says, and what each build does with it. Writes scenarios.out.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { URL } from "node:url";
import { product } from "./copy.mjs";

const RealDate = Date;
let clock = RealDate.UTC(2030, 0, 1, 12);
globalThis.Date = class extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [clock]));
  }
  static now() {
    return clock;
  }
};
const hour = (n) => new RealDate(RealDate.UTC(2030, 0, 1, 12 + n)).toISOString();
const memory = mkdtempSync(join(tmpdir(), "p3-scenarios-"));
const lines = [];
const say = (line) => {
  lines.push(line);
  console.log(line);
};
let serial = 0;

/** Two computers that hold the same Session, written at hour 0. */
function pair({ WorkIntelligenceStore }) {
  clock = RealDate.UTC(2030, 0, 1, 12);
  const root = join(memory, `orchard-${serial++}`);
  mkdirSync(root);
  const [here, there] = [new WorkIntelligenceStore(":memory:"), new WorkIntelligenceStore(":memory:")];
  const project = there.addProject("Orchard", root);
  there.updateProject(project.id, { status: "tracked" });
  const { session } = there.finalizeSession({
    projectRoot: root,
    idempotencyKey: "one",
    title: "Same",
    summary: "Fictional.",
    changedFiles: ["src/a.ts"],
  });
  send(there, here);
  here.updateProject(project.id, { status: "tracked" });
  return { here, there, id: session.id };
}
const fileOf = (store) => JSON.parse(JSON.stringify(store.exportProjectData({ type: "all" })));
const read = (store, bundle) => store.importProjectData({ bundle, strategy: "newer-wins" });
const send = (from, to) => read(to, fileOf(from));
const rowOf = (store, id) => store.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
const short = (at) => (at === null ? "none" : `h${(RealDate.parse(at) - RealDate.UTC(2030, 0, 1, 12)) / 3_600_000}`);
const answerOf = (result) => {
  for (const kind of ["additions", "updates", "conflicts", "keptLocal", "skipped"]) if (result[kind].sessions) return kind;
  return "nothing";
};

/** `[title, updated_at, content_updated_at]` of each side; `undefined` leaves the column out of the file. */
const FILES = [
  ["same content, only updated_at moved there", ["Same", 0, 0], ["Same", 3, 0]],
  ["same content, only updated_at moved there, no column in the file", ["Same", 0, 0], ["Same", 3, undefined]],
  ["same content, no content time on either side", ["Same", 0, null], ["Same", 3, undefined]],
  ["edited there, both times moved", ["Same", 0, 0], ["There", 3, 3]],
  ["edited there, no column in the file", ["Same", 0, 0], ["There", 3, undefined]],
  ["edited there, no content time on either side", ["Same", 0, null], ["There", 3, undefined]],
  ["edited here, linked there later", ["Here", 1, 1], ["Same", 3, 0]],
  ["edited here, linked there later, no column in the file", ["Here", 1, 1], ["Same", 3, undefined]],
  ["edited there, linked here later", ["Same", 3, 0], ["There", 1, 1]],
  ["edited there, linked here later, no column in the file", ["Same", 3, 0], ["There", 1, undefined]],
  ["edited there, linked here later, no content time here", ["Same", 3, null], ["There", 1, 1]],
  ["edited here later, older edit there, no column in the file", ["Here", 3, 3], ["There", 1, undefined]],
  ["another content under the same content time, updated_at moved there", ["Same", 0, 0], ["There", 3, 0]],
];

for (const build of ["start", "version"]) {
  const storage = await product(build);
  say(`== ${build}: a file's Session against the one stored here ==`);
  for (const [name, [hereTitle, hereUpdated, hereContent], [title, updated, content]] of FILES) {
    const { here, there, id } = pair(storage);
    here.db
      .prepare("UPDATE sessions SET title = ?, updated_at = ?, content_updated_at = ? WHERE id = ?")
      .run(hereTitle, hour(hereUpdated), hereContent === null ? null : hour(hereContent), id);
    const bundle = fileOf(there);
    const row = bundle.tables.sessions[0];
    Object.assign(row, { title, updated_at: hour(updated) });
    if (content === undefined) delete row.content_updated_at;
    else row.content_updated_at = hour(content);
    clock = RealDate.UTC(2030, 0, 2);
    const result = read(here, bundle);
    const after = rowOf(here, id);
    say(
      `${name.padEnd(68)} ${answerOf(result).padEnd(10)} title ${after.title.padEnd(6)} updated_at ${short(after.updated_at).padEnd(5)}` +
        `content ${short(after.content_updated_at).padEnd(5)} again: ${answerOf(read(here, bundle))}`,
    );
    here.close();
    there.close();
  }
  const { there, id } = pair(storage);
  const bundle = fileOf(there);
  delete bundle.tables.sessions[0].content_updated_at;
  const fresh = new storage.WorkIntelligenceStore(":memory:");
  const answer = answerOf(read(fresh, bundle));
  say(`${"a Session this computer does not have, no column in the file".padEnd(68)} ${answer.padEnd(10)} content ${short(rowOf(fresh, id).content_updated_at)}`);
  for (const store of [fresh, there]) store.close();
  say("");
}

const minute = (n) => (clock = RealDate.UTC(2030, 0, 1, 12, n));
const editFiles = (store, sessionId, path) => store.updateSessionMetadata({ sessionId, changedFiles: [path], changedFilesMode: "replace" });
const voided = (store, sessionId) => store.setSessionVoid({ sessionId, voided: true, reason: "Fictional." });
const VOIDS = {
  "voided in the same millisecond, contents equal": ({ here, there, id }) => {
    minute(5);
    voided(here, id);
    voided(there, id);
  },
  "voided in the same millisecond, another edit before it on each": ({ here, there, id }) => {
    minute(1);
    editFiles(here, id, "src/here.ts");
    minute(2);
    editFiles(there, id, "src/there.ts");
    minute(5);
    voided(here, id);
    voided(there, id);
  },
  "the same, one minute apart": ({ here, there, id }) => {
    minute(1);
    editFiles(here, id, "src/here.ts");
    minute(2);
    editFiles(there, id, "src/there.ts");
    minute(5);
    voided(here, id);
    minute(6);
    voided(there, id);
  },
  "voided copy sent, then edited there by a clock an hour behind": ({ here, there, id }) => {
    minute(5);
    voided(here, id);
    send(here, there);
    minute(-55);
    editFiles(there, id, "src/there.ts");
  },
};
for (const build of ["start", "version", "advance"]) {
  const storage = await product(build);
  say(`== ${build}: two voided copies, each sent to the other ==`);
  for (const [name, act] of Object.entries(VOIDS)) {
    const two = pair(storage);
    act(two);
    minute(20);
    const files = { here: fileOf(two.here), there: fileOf(two.there) };
    const answers = [answerOf(read(two.here, files.there)), answerOf(read(two.there, files.here))];
    const kept = [two.here, two.there].map((store) => JSON.parse(rowOf(store, two.id).changed_files_json)[0]);
    say(`${name.padEnd(68)} here ${answers[0]} (${kept[0]}), there ${answers[1]} (${kept[1]})`);
    two.here.close();
    two.there.close();
  }
  say("");
}
for (const build of ["start", "version"]) {
  const { here, there } = pair(await product(build));
  const ids = here.db.prepare("SELECT id FROM sessions").all();
  const root = here.db.prepare("SELECT root_path AS path FROM projects").get().path;
  const second = here.finalizeSession({ projectRoot: root, idempotencyKey: "two", title: "Next", summary: "Fictional." });
  send(here, there);
  const link = (store, linked) =>
    store.linkSessions({ sessionId: second.session.id, relatedSessionId: ids[0].id, relation: "related", linked });
  minute(1);
  link(here, true);
  minute(2);
  link(there, true);
  minute(3);
  link(here, false);
  minute(20);
  const files = { here: fileOf(here), there: fileOf(there) };
  read(here, files.there);
  read(there, files.here);
  const live = [here, there].map((store) => store.db.prepare("SELECT COUNT(*) AS n FROM session_links WHERE removed_at IS NULL").get().n);
  say(`${build}: the same link made on each computer, then removed here: ${live[0]} live here, ${live[1]} live there`);
  here.close();
  there.close();
}
rmSync(memory, { recursive: true, force: true });
writeFileSync(new URL("scenarios.out", import.meta.url), `${lines.join("\n").trimEnd()}\n`);
