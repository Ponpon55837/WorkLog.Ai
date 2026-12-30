/*
 * #572 and #592: the history of a file, in 1.7.36 and now, on the same database (made by 1.7.36, a copy upgraded).
 */
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { interleaved, open, project, workspace } from "./builds.mjs";

const HISTORY = "work_get_file_history";
const at = (minute) => new Date(Date.UTC(2026, 0, 1) + minute * 60_000).toISOString();

/** Both builds on the database `write` fills with 1.7.36. */
async function bothOn(write) {
  const folder = workspace();
  const files = { "1.7.36": join(folder, "old.sqlite"), now: join(folder, "now.sqlite") };
  const old = await open("1.7.36", files["1.7.36"]);
  const { root } = project(old.store, folder, "orchard");
  let minute = 0;
  const work = (changedFiles, renamed) => {
    minute += 1;
    const { session } = old.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `w${minute}`,
      title: `Work ${minute}`,
      summary: "Synthetic work.",
      completedAt: at(minute),
      changedFiles,
      ...(renamed ? { changedFileChanges: [{ status: "renamed", ...renamed }] } : {}),
      workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
      verification: { status: "passed" },
    });
    return session.id;
  };
  const made = write(work);
  await old.close();
  copyFileSync(files["1.7.36"], files.now);
  const sides = [await open("1.7.36", files["1.7.36"]), await open("now", files.now)];
  for (const side of sides) side.settle();
  return { root, sides, made };
}

/** Counts what a review reads; `pages` reads one path to its end. */
function reviewer(side, root) {
  const spent = { calls: 0, characters: 0 };
  const call = async (operation, input) => {
    const { value, characters } = await side.call(operation, input);
    spent.calls += 1;
    spent.characters += characters;
    return value;
  };
  const pages = async (path, cursor) => {
    const items = [];
    for (let next = cursor, first = true; first || next; first = false) {
      const value = await call(HISTORY, {
        projectRoot: root,
        paths: [path],
        limit: 10,
        ...(next ? { cursor: next } : {}),
      });
      // 1.7 answers every page as the file's entry; now a page after the first is that path's Sessions alone.
      const file = value.files?.[0] ?? { recent: value };
      items.push(...(file.recent.items ?? file.recent));
      next = file.nextCursor ?? file.recent.completeness?.nextCursor;
    }
    return items;
  };
  return { spent, call, pages };
}

/**
 * 1.7.36: the old name is only in the details of the Session that renamed the file, so those are read, newest first,
 * until one tells it; the old name is then read by the name alone. `cut` also drops what is later than the rename.
 */
async function byTheName({ side, root, path, cut }) {
  const { spent, call, pages } = reviewer(side, root);
  const items = await pages(path);
  const found = items.map((item) => item.id);
  for (const { id, completedAt } of items) {
    const detail = await call("work_get_session", { sessionId: id, view: "handoff" });
    const change = detail.session.files.find((each) => each.path === path && each.previousPath);
    if (!change) continue;
    const earlier = await pages(change.previousPath);
    found.push(...earlier.filter((item) => !cut || item.completedAt < completedAt).map((item) => item.id));
    break;
  }
  return { found, ...spent };
}

/** Now: the item that renamed the file says where to read on. */
async function byTheHint({ side, root, path }) {
  const { spent, pages } = reviewer(side, root);
  const found = [];
  for (let next = { path }; next;) {
    const items = await pages(next.path, next.cursor);
    found.push(...items.map((item) => item.id));
    const hint = items.find((item) => item.renamedFrom && !item.renamedFrom.uncertain)?.renamedFrom;
    next = hint && { path: hint.previousPaths[0], cursor: hint.cursor };
  }
  return { found, ...spent };
}

export async function renamedFiles() {
  // Each file: Sessions under its old name, the rename, Sessions under the new one; and in the second group, as many
  // again of another file that took the old name afterwards.
  const sizes = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32];
  const { root, sides, made } = await bothOn((work) =>
    ["never used again", "used again by another file"].map((group, reused) => ({
      group,
      files: sizes.map((size, index) => {
        const [old, name] = [`src/${reused}/old-${index}.ts`, `src/${reused}/new-${index}.ts`];
        const earlier = Array.from({ length: size }, () => work([old]));
        const own = [work([name], { path: name, previousPath: old })];
        for (let later = 0; later < 1 + (size % 5); later += 1) own.push(work([name]));
        const another = reused ? Array.from({ length: size }, () => work([old])) : [];
        return { path: name, earlier, own, another };
      }),
    })),
  );
  const [old, now] = sides;
  const readers = {
    "1.7.36, the old name as it is": (path) => byTheName({ side: old, root, path }),
    "1.7.36, dropping what is later than the rename": (path) => byTheName({ side: old, root, path, cut: true }),
    now: (path) => byTheHint({ side: now, root, path }),
  };
  const rows = [];
  for (const { group, files } of made) {
    for (const [reader, read] of Object.entries(readers)) {
      const row = {
        oldName: group,
        reader,
        files: files.length,
        earlier: 0,
        found: 0,
        wrong: 0,
        extraCalls: 0,
        characters: 0,
      };
      for (const { path, earlier, own, another } of files) {
        const { found, calls, characters } = await read(path);
        const seen = new Set(found);
        if (!own.every((id) => seen.has(id))) throw new Error(`${reader}: ${path} misses its own Sessions`);
        row.earlier += earlier.length;
        row.found += earlier.filter((id) => seen.has(id)).length;
        row.wrong += another.filter((id) => seen.has(id)).length;
        row.extraCalls += calls - 1;
        row.characters += characters;
      }
      rows.push({ ...row, foundShare: row.found / row.earlier });
    }
  }
  for (const side of sides) await side.close();
  return { rows };
}

export async function oneSpelling() {
  const [sessions, ofTheFile] = [5_000, 2_000];
  const { root, sides } = await bothOn((work) => {
    for (let index = 0; index < sessions; index += 1)
      work([
        `src/part-${index % 40}/file-${index % 400}.ts`,
        ...((index * ofTheFile) % sessions < ofTheFile ? ["src/Busy.ts"] : []),
      ]);
  });
  const [old, now] = sides;
  const read = (side, path, more) => () => side.call(HISTORY, { projectRoot: root, paths: [path], ...more });
  const readings = {
    "1.7.36": read(old, "src/Busy.ts"),
    now: read(now, "src/Busy.ts"),
    "now, exact": read(now, "src/Busy.ts", { match: "exact" }),
    "1.7.36, another case": read(old, "SRC/BUSY.TS"),
    "now, another case": read(now, "SRC/BUSY.TS"),
  };
  const times = await interleaved(
    Object.fromEntries(Object.entries(readings).map(([name, run]) => [name, async () => (await run()).ms])),
  );
  const rows = [];
  for (const [reading, run] of Object.entries(readings)) {
    const { value, characters } = await run();
    const total = value.files[0].totals.sessions;
    if (total !== ofTheFile) throw new Error(`${reading}: ${total} Sessions, not ${ofTheFile}`);
    rows.push({ reading, characters, ...times[reading] });
  }
  for (const side of sides) await side.close();
  return { sessions, ofTheFile, rows };
}
