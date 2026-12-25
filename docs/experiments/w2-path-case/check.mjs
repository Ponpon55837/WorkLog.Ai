// One path in one mode, read to its end, against the truth; and what a cursor belongs to. Returns the first difference.
import { isDeepStrictEqual } from "node:util";
import { pathExact, pathKey } from "../p26-file-history/truth.mjs";
import { expected } from "./truth.mjs";

const budget = (paths) => 4_000 + 3_000 * (paths - 1);

export function checkList(reader, facts, project, path, mode, limit) {
  const want = expected(facts, { project: project.id, path, mode });
  // The product as built says no spelling in `exact`; everything else must already be the truth.
  const silent = mode === "exact" && reader.constructor.exactTells === false;
  const query = { projectRoot: project.root, paths: [path], limit, ...(mode === "exact" ? { match: "exact" } : {}) };
  const first = reader.get(query);
  const at = `${mode} ${JSON.stringify(path)} limit ${limit}`;
  if (first.outcome !== "file_history") return `${at}: ${first.outcome}`;
  const [file] = first.files;
  if (JSON.stringify(first).length > budget(1)) return `${at}: over the budget`;
  const listed = [...file.recent.items];
  const window = listed.length;
  let cursor = file.recent.completeness.nextCursor;
  while (cursor !== undefined) {
    const page = reader.get({ ...query, cursor });
    if (page.outcome !== "file_history_page") return `${at}: page ${page.outcome}`;
    if (listed.length > want.members.length) return `${at}: the walk does not end`;
    listed.push(...page.items);
    cursor = page.completeness.nextCursor;
  }
  const older = want.attention.filter((id) => !want.members.slice(0, window).includes(id));
  const got = {
    members: listed.map((item) => item.id),
    sessions: file.totals.sessions,
    verification: { ...file.totals.verification },
    pending: file.totals.pendingItems,
    itemPending: listed.reduce((sum, item) => sum + (item.pendingItems?.length ?? 0) + (item.pendingItemsOmitted ?? 0), 0),
    hints: Object.fromEntries(listed.filter((item) => item.renamedFrom).map((item) => [item.id, item.renamedFrom])),
    attention: first.budgetTrimmed ? undefined : file.attention.map((item) => item.id),
    attentionAll: file.attention.length + file.omitted.attention,
    spellings: (file.spellings ?? []).map((row) => ({ ...row })),
    moreSpellings: file.moreSpellings ?? false,
  };
  const should = {
    members: want.members,
    sessions: want.members.length,
    verification: want.verification,
    pending: want.pending,
    itemPending: want.pending,
    hints: want.hints,
    attention: first.budgetTrimmed ? undefined : older.slice(0, 3),
    attentionAll: older.length,
    spellings: silent ? [] : want.spellings,
    moreSpellings: silent ? false : want.moreSpellings,
  };
  for (const name of Object.keys(should))
    if (!isDeepStrictEqual(got[name], should[name]))
      return `${at}: ${name} ${JSON.stringify(got[name])} should be ${JSON.stringify(should[name])}`;
  // Every spelling told can be asked for, and its own answer counts what the list said.
  for (const row of file.spellings ?? []) {
    const own = reader.get({ projectRoot: project.root, paths: [row.path], match: "exact" }).files[0];
    if (own.totals.sessions !== row.sessions) return `${at}: spelling ${row.path} answers ${own.totals.sessions}`;
  }
  return undefined;
}

/** Two spellings in one call: one answer per distinct match, in the order asked. */
export function checkTogether(reader, facts, project, paths, mode) {
  const same = mode === "exact" ? pathExact : (path) => pathKey(pathExact(path));
  const asked = paths.filter((path, index) => paths.findIndex((other) => same(other) === same(path)) === index);
  const result = reader.get({ projectRoot: project.root, paths, match: mode, limit: 1 });
  const got = result.files.map((file) => [file.path, file.totals.sessions]);
  const should = asked.map((path) => [path, expected(facts, { project: project.id, path, mode }).members.length]);
  if (!isDeepStrictEqual(got, should)) return `${mode} together ${JSON.stringify([got, should])}`;
  if (JSON.stringify(result).length > budget(result.files.length)) return `${mode} together over the budget`;
  return undefined;
}

/** A cursor serves its own (project, mode, match) and is refused everywhere else. */
export function checkCursor(reader, project, other, paths) {
  for (const mode of ["key", "exact"]) {
    for (const path of paths) {
      const first = reader.get({ projectRoot: project.root, paths: [path], match: mode, limit: 1 });
      const cursor = first.files[0].recent.completeness.nextCursor;
      if (cursor === undefined) continue;
      for (const target of [project, other])
        for (const match of ["key", "exact"])
          for (const asked of paths) {
            const same = match === "exact" ? pathExact : (value) => pathKey(pathExact(value));
            const own = target === project && match === mode && same(asked) === same(path);
            const { outcome } = reader.get({ projectRoot: target.root, paths: [asked], match, limit: 1, cursor });
            if ((outcome === "file_history_page") !== own)
              return `cursor of ${mode} ${path} used as ${match} ${asked}: ${outcome}`;
          }
    }
  }
  return undefined;
}

/** Spellings too long for the answer leave it within its budget, and it says there are more. */
export function checkLongSpellings(reader, project, world) {
  const folders = ["d", "e", "f"].map((letter) => letter.repeat(480));
  for (const folder of folders)
    for (const name of ["aa.ts", "aA.ts", "Aa.ts", "AA.ts", "aa.Ts"])
      world.finalize(project, { files: [`${folder}/${name}`], status: "failed", pending: 2 });
  world.settle();
  for (const match of ["key", "exact"])
    for (const paths of [folders.slice(0, 1), folders].map((list) => list.map((folder) => `${folder}/aa.ts`))) {
      const result = reader.get({ projectRoot: project.root, paths, match });
      const size = JSON.stringify(result).length;
      if (size > budget(paths.length)) return `long spellings ${match} ${paths.length}: ${size}`;
      if (reader.constructor.exactTells !== false || match === "key")
        if (!result.files.every((file) => file.moreSpellings || file.spellings?.length === 5))
          return `long spellings ${match} ${paths.length}: some are dropped and not said`;
    }
  return undefined;
}
