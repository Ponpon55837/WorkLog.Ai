// Formula two, one pure function that the model and the product both call.
//   g          the rows joined by `supersedes_id` inside one project (its weakly connected component: the rows under one
//              root, or around one cycle, so a cycle needs no case of its own)
//   listed(g)  active(here, g) and active(file, g) and not active(after, g)
/**
 * The root of every row: the last ID its links lead to, or the least ID of the cycle they run into. A root that is no
 * longer there still joins the rows that name it. Path walk with the answers kept: every link is followed once, O(rows).
 */
export function rootsOf(earlier) {
  const roots = new Map();
  for (const start of earlier.keys()) {
    const path = new Set();
    let at = start;
    while (!roots.has(at) && !path.has(at)) {
      path.add(at);
      const next = earlier.get(at) ?? null;
      if (next === null) break;
      at = next;
    }
    const all = [...path];
    // Back on this path and not at its end: a cycle. At its end: a root, or a row that names itself.
    const root = roots.get(at) ?? all.slice(all.indexOf(at)).reduce((x, y) => (x < y ? x : y));
    for (const each of all) roots.set(each, root);
  }
  return roots;
}

/**
 * `earlier`: row -> the ID it replaces, for the rows of one project after the import. An ID that is no row of that project
 * (gone, or another project's: an import of one project cannot tell which) still joins the rows that name it. `here`,
 * `sent`, `after`: the rows whose own state is active before the import, in the file, and after it. Returns the rows of each g listed.
 * Reading `own` is enough: the last active row of a g is not held, so some row is shown exactly when some own is active.
 */
export function emptied({ earlier, here, sent, after }, wrong) {
  const groups = new Map();
  if (wrong === "a straight line") {
    // Every last version with what it replaced, not the versions beside it.
    const replaced = new Set(earlier.values());
    for (const last of earlier.keys())
      if (!replaced.has(last)) for (let at = last, line = []; ; at = earlier.get(at)) {
        if (at === undefined || at === null || !earlier.has(at) || line.includes(at)) { groups.set(last, line); break; }
        line.push(at);
      }
  } else {
    const roots = rootsOf(earlier);
    for (const row of earlier.keys()) groups.has(roots.get(row)) ? groups.get(roots.get(row)).push(row) : groups.set(roots.get(row), [row]);
  }
  return [...groups.values()].filter((g) => {
    const some = (rows) => g.some((row) => rows.has(row));
    if (some(after)) return false;
    if (wrong === "only here") return some(here);
    if (wrong === "only the file") return some(sent);
    if (wrong === "not compared with before") return true;
    return some(here) && some(sent);
  });
}
