// The readers: the k-way merge under test and the alternatives. `bug` selects a deliberately wrong version.
import { Buffer } from "node:buffer";
import { decodeCursor, encodeCursor, fingerprint, PROJECT } from "./lib.mjs";

const later = (a, b) => a.at > b.at || (a.at === b.at && a.seq > b.seq);

class Heap {
  items = [];
  constructor(before) {
    this.before = before;
  }
  push(item) {
    const items = this.items;
    let index = items.push(item) - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!this.before(item, items[parent])) break;
      items[index] = items[parent];
      index = parent;
    }
    items[index] = item;
  }
  pop() {
    const items = this.items;
    const top = items[0];
    const last = items.pop();
    if (items.length === 0) return top;
    let index = 0;
    for (;;) {
      let child = index * 2 + 1;
      if (child >= items.length) break;
      if (child + 1 < items.length && this.before(items[child + 1], items[child])) child += 1;
      if (!this.before(items[child], last)) break;
      items[index] = items[child];
      index = child;
    }
    items[index] = last;
    return top;
  }
}

/**
 * The files directly in `directory`, from path_stats. A path under a subdirectory is not listed and the scan seeks past
 * the whole subdirectory ('0' is the character after '/'), so the cost follows the direct children, not the subtree.
 */
export function directPaths(meter, directory, { bug, project = PROJECT } = {}) {
  const prefix = directory === "." ? "" : `${directory}/`;
  const end = directory === "." ? "\u{10FFFF}" : `${directory}0`;
  if (bug === "subtree") {
    return meter
      .all(
        "SELECT path_key FROM path_stats WHERE project_id = ? AND path_key >= ? AND path_key < ? AND changed > 0",
        project,
        prefix,
        end,
      )
      .map((row) => row.path_key);
  }
  const paths = [];
  let from = prefix;
  for (let scanning = true; scanning;) {
    scanning = false;
    const rows = meter.iterate(
      "SELECT path_key, changed FROM path_stats WHERE project_id = ? AND path_key >= ? AND path_key < ?",
      project,
      from,
      end,
    );
    for (const { path_key: path, changed } of rows) {
      const slash = path.indexOf("/", prefix.length);
      if (slash >= 0 && bug !== "noSkip") {
        from = path.slice(0, slash) + (bug === "skipSlash" ? "0~" : "0");
        scanning = true;
        break;
      }
      if (slash < 0 && changed > 0) paths.push(path);
    }
  }
  return paths;
}

const SELECT = "SELECT session_id AS id, completed_at AS at, walk_seq AS seq FROM session_paths";

/** One path's next Session after `after`, by one seek of (project_id, path_key, completed_at, walk_seq). */
function seek(meter, path, after, { bug, project }) {
  const role = bug === "noRole" ? "" : "AND role = 'changed'";
  const order = bug === "tieAscending" ? "completed_at DESC, walk_seq ASC" : "completed_at DESC, walk_seq DESC";
  const base = `${SELECT} WHERE project_id = ? AND path_key = ? ${role}`;
  if (!after) return meter.get(`${base} ORDER BY ${order} LIMIT 1`, project, path);
  if (bug === "timeOnly") {
    return meter.get(`${base} AND completed_at < ? ORDER BY ${order} LIMIT 1`, project, path, after.at);
  }
  if (bug === "orCursor") {
    return meter.get(
      `${base} AND (completed_at < ? OR (completed_at || '' = ? AND walk_seq < ?)) ORDER BY ${order} LIMIT 1`,
      project,
      path,
      after.at,
      after.at,
      after.seq,
    );
  }
  const compare = bug === "inclusive" ? "<=" : "<";
  return meter.get(
    `${base} AND (completed_at, walk_seq) ${compare} (?, ?) ORDER BY ${order} LIMIT 1`,
    project,
    path,
    after.at,
    after.seq,
  );
}

function finish(items, more, print) {
  return { items, nextCursor: more && items.length ? encodeCursor(items.at(-1), print) : undefined };
}

/**
 * One page by the k-way merge: a head per path, the newest one out, equal Sessions adjacent and dropped. Each pop costs
 * one seek and O(log |P|). `open` yields the streams to add before the next pop (alternative 甲 opens them lazily).
 */
function mergePage(meter, open, { limit, cursor, bug, print, project, maxSeeks = Infinity }) {
  const after = cursor;
  const heap = new Heap(later);
  let seeks = 0;
  const load = (path, from) => {
    seeks += 1;
    const head = seek(meter, path, from, { bug, project });
    if (head) heap.push({ ...head, path });
  };
  const items = [];
  for (;;) {
    // A version that does not advance its streams would loop for ever; report it instead.
    if (seeks > 100_000 && bug === "inclusive") throw new Error("no progress: the stream does not advance");
    open(heap, (path) => load(path, after));
    if (seeks > maxSeeks) return { items: [], incomplete: true };
    if (heap.items.length === 0) return finish(items, false, print);
    const last = items.at(-1);
    if (items.length >= limit) {
      // Every head left is at or after the last item; any other Session means the list goes on.
      if (heap.items.some((head) => head.seq !== last.seq)) return finish(items, true, print);
    }
    const head = heap.pop();
    if (bug === "noDedupe" || head.seq !== last?.seq) {
      if (items.length >= limit) return finish(items, true, print);
      items.push({ id: head.id, at: head.at, seq: head.seq });
    }
    load(head.path, head);
  }
}

export function readMerge(
  meter,
  directory,
  { limit = 20, cursor, bug, databaseId = "db", project = PROJECT, maxSeeks } = {},
) {
  const print = fingerprint(databaseId, directory, project);
  const after = decodeCursor(
    cursor,
    bug === "noFingerprint" && cursor ? JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"))[2] : print,
  );
  const paths = directPaths(meter, directory, { bug, project });
  let opened = false;
  const open = (_heap, load) => {
    if (opened) return;
    opened = true;
    for (const path of paths) load(path);
  };
  return mergePage(meter, open, { limit, cursor: after, bug, print, project, maxSeeks });
}

/**
 * The same merge through the product's own lazy merge (`mergedInKeyOrder`, packages/storage/src/query/keyset.ts) with
 * one statement and iterator per path, as `runKeysetMerged` builds its partitions. It does not drop equal keys itself.
 */
export function readProductMerge(db, mergedInKeyOrder, paths, limit = 20) {
  const sources = paths.map((path) =>
    db
      .prepare(
        `${SELECT} WHERE project_id = ? AND path_key = ? AND role = 'changed'
        ORDER BY completed_at DESC, walk_seq DESC`,
      )
      .iterate(PROJECT, path),
  );
  const items = [];
  for (const row of mergedInKeyOrder(sources, (a, b) => (later(a, b) ? -1 : later(b, a) ? 1 : 0))) {
    if (items.at(-1)?.seq === row.seq) continue;
    items.push(row);
    if (items.length > limit) break;
  }
  return items.slice(0, limit).map((row) => row.id);
}

/** 甲: path_stats carries the directory and the path's newest key; a stream is opened only once it can be the newest. */
export function readDirStats(meter, directory, { limit = 20, cursor, bug, databaseId = "db" } = {}) {
  const print = fingerprint(databaseId, directory);
  const after = decodeCursor(cursor, print);
  const paths = meter.iterate(
    `SELECT path_key AS path, last_at AS at, last_seq AS seq FROM path_stats
      WHERE project_id = ? AND dir_key = ? AND changed > 0 ORDER BY last_at DESC, last_seq DESC`,
    PROJECT,
    directory,
  );
  let next = paths.next();
  // A stream's head is at most its newest key, and after a cursor at most the cursor.
  const bound = (path) => (after && !later(after, path) ? after : path);
  const open = (heap, load) => {
    while (!next.done && (heap.items.length === 0 || bug === "openOne" || !later(heap.items[0], bound(next.value)))) {
      load(next.value.path);
      next = paths.next();
      if (bug === "openOne") return;
    }
  };
  const page = mergePage(meter, open, { limit, cursor: after, print, project: PROJECT });
  paths.return?.();
  return page;
}

/** 乙: the directory is a column of the path rows. `skip` seeks once per Session instead of reading its duplicates. */
export function readDirRows(meter, directory, { limit = 20, cursor, bug, skip = false, databaseId = "db" } = {}) {
  const print = fingerprint(databaseId, directory);
  let after = decodeCursor(cursor, print);
  const items = [];
  const base = `${SELECT} WHERE project_id = ? AND dir_key = ? AND role = 'changed'`;
  const order = "ORDER BY completed_at DESC, walk_seq DESC";
  const keyed = "AND (completed_at, walk_seq) < (?, ?)";
  if (skip) {
    while (items.length <= limit) {
      const row = after
        ? meter.get(`${base} ${keyed} ${order} LIMIT 1`, PROJECT, directory, after.at, after.seq)
        : meter.get(`${base} ${order} LIMIT 1`, PROJECT, directory);
      if (!row) break;
      items.push(row);
      after = row;
    }
  } else {
    const rows = after
      ? meter.iterate(`${base} ${keyed} ${order}`, PROJECT, directory, after.at, after.seq)
      : meter.iterate(`${base} ${order}`, PROJECT, directory);
    for (const row of rows) {
      if (bug !== "noDedupe" && items.at(-1)?.seq === row.seq) continue;
      items.push({ id: row.id, at: row.at, seq: row.seq });
      if (items.length > limit) break;
    }
  }
  return finish(items.slice(0, limit), items.length > limit, print);
}

/** The exact total the list header needs: every row of the directory, whichever way the page is read. */
export function totalByPaths(meter, directory) {
  const paths = directPaths(meter, directory);
  return meter.get(
    `SELECT COUNT(DISTINCT sp.walk_seq) AS total FROM json_each(?) p CROSS JOIN session_paths sp
      ON sp.project_id = ? AND sp.path_key = p.value AND sp.role = 'changed'`,
    JSON.stringify(paths),
    PROJECT,
  ).total;
}
