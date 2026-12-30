// Which sites (call-sites.mjs) a bench's probed runs reach, and which reads one request asks twice
// (docs/testing.md, "每一句查詢都有情境"). It sits on top of the read probe: that counts the work, this says whose it is.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { SourceMap } from "node:module";
import { relative } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { getCallSites } from "node:util";
import { serialize } from "node:v8";

/**
 * @typedef {Record<string, Record<string, number>>} Repeats per entry and site, the most times one request asked it again
 * @typedef {{ reached: string[], stray: string[], repeats: Repeats, acrossSnapshots: number, sameSnapshot: number }} Observed
 * @typedef {{ prepare: Function, exec: Function }} Connection a connection, or the prototype of all of them
 * @typedef {{ entry: string, writes: number, asked: Map<string, number>, seen: Set<string>, again: Map<string, number> }} Request
 */

const repositoryRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const BUILT = /[\\/](?:packages|apps)[\\/][^\\/]+[\\/]dist[\\/]/;
const PROBE = /[\\/]read-probe\.js$/;
const FRAMES = 100;
const READ = /^\s*(?:SELECT|WITH|VALUES|PRAGMA|EXPLAIN)\b/i;
const TRANSACTION = /^\s*(?:BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/i;
const WRITE_IN_WITH =
  /\b(?:INSERT\s+(?:OR\s+\w+\s+)?INTO|REPLACE\s+INTO|DELETE\s+FROM|UPDATE\s+\w+\s+(?:AS\s+\w+\s+)?SET)\b/i;

/** Reads a counter of the connection and no table, to tell whether what is kept still stands: it is made to be asked again. */
const CHANGE_COUNT = "SELECT total_changes() AS changes";

/** The key the read probe counts a statement under. */
const textKey = (/** @type {string} */ sql) => sql.replace(/\s+/g, " ").trim();
const isRead = (/** @type {string} */ sql) => READ.test(sql) && !WRITE_IN_WITH.test(sql);

/** The source position of a frame of a built file, as the scan writes it. */
function sourcePositions(/** @type {string} */ root) {
  /** @type {Map<string, SourceMap | undefined>} */
  const maps = new Map();
  return (/** @type {import("node:util").CallSiteObject} */ frame) => {
    const file = frame.scriptName.startsWith("file:") ? fileURLToPath(frame.scriptName) : frame.scriptName;
    if (!maps.has(file))
      maps.set(
        file,
        existsSync(`${file}.map`) ? new SourceMap(JSON.parse(readFileSync(`${file}.map`, "utf8"))) : undefined,
      );
    const entry = maps.get(file)?.findEntry(frame.lineNumber - 1, frame.columnNumber - 1);
    const source = relative(root, file).replaceAll("\\", "/").replace("/dist/", "/src/").replace(/\.js$/, ".ts");
    return entry && "originalLine" in entry
      ? `${source}:${entry.originalLine + 1}:${entry.originalColumn + 1}`
      : `${source}:?`;
  };
}

/** `prototype` and those it inherits from: a store's methods are split over its classes. @param {object} prototype */
function classesOf(prototype) {
  const classes = /** @type {Array<Record<string, any>>} */ ([]);
  for (let each = prototype; each !== Object.prototype; each = Object.getPrototypeOf(each)) classes.push(each);
  return classes;
}

/**
 * Watches the runs between `attach` and its `detach`. A request is one outermost call of a method of `entries`, the
 * store's class, or of one it inherits. SQL run outside one belongs to the exported function the bench called, all calls of it in one run
 * together: nothing marks where such a call ends.
 * @param {{ scan: Pick<import("./call-sites.mjs").Scan, "sites" | "passages">, entries: { prototype: object }, root?: string }} options
 */
export function observeCallSites({ scan: { sites, passages }, entries, root = repositoryRoot }) {
  const siteAt = new Map(sites.map(({ file, line, column, key }) => [`${file}:${line}:${column}`, key]));
  const positionOf = sourcePositions(root);
  /** @type {Set<string>} */
  const reached = new Set();
  /** @type {Set<string>} */
  const stray = new Set();
  /** @type {Repeats} */
  const repeats = {};
  let [sameSnapshot, acrossSnapshots] = [0, 0];
  /** @type {Request | undefined} */
  let current;
  /** The requests of the functions called outside a store method in the attached run. @type {Map<string, Request>} */
  const loose = new Map();
  /** @param {string} entry @returns {Request} */
  const opened = (entry) => ({ entry, writes: 0, asked: new Map(), seen: new Set(), again: new Map() });

  /**
   * The site that asks for a statement: the first frame outside the probe, or, where that is inside a wrapper, the
   * first one further out that is a site. Undefined for a statement of the bench's own.
   * @param {string} sql
   * @returns {{ site: string, caller: string } | undefined} with the outermost built function that led there
   */
  const siteOf = (sql) => {
    const frames = getCallSites(FRAMES)
      .slice(1)
      .filter(({ scriptName }) => scriptName !== import.meta.url && !PROBE.test(scriptName));
    if (!frames[0] || !BUILT.test(frames[0].scriptName)) return undefined;
    const built = frames.filter(({ scriptName }) => BUILT.test(scriptName));
    const positions = built.map(positionOf);
    const first = /** @type {string} */ (positions[0]);
    const site = passages.has(first)
      ? positions.map((position) => siteAt.get(position)).find((key) => key !== undefined)
      : siteAt.get(first);
    if (site === undefined) {
      stray.add(`${first} ran ${textKey(sql).slice(0, 120)}`);
      return undefined;
    }
    reached.add(site);
    return { site, caller: `${/** @type {any} */ (built.at(-1)).functionName}()` };
  };

  /** @param {Request} request */
  const settle = ({ entry, again }) => {
    if (again.size === 0) return;
    const known = (repeats[entry] ??= {});
    for (const [site, times] of again) known[site] = Math.max(known[site] ?? 0, times);
  };
  /** @template T @param {string} entry @param {() => T} run @returns {T} */
  const asRequest = (entry, run) => {
    if (current) return run();
    const request = (current = opened(entry));
    try {
      return run();
    } finally {
      settle(request);
      current = undefined;
    }
  };

  /**
   * One execution: a write moves the request on, and a read asked before with the same text, values, snapshot and
   * writes behind it is asked again.
   * @param {{ site: string, caller: string }} from @param {string} sql @param {unknown[]} values @param {string} snapshot
   */
  const execute = ({ site, caller }, sql, values, snapshot) => {
    if (TRANSACTION.test(sql) || sql === CHANGE_COUNT) return;
    const request = current ?? loose.get(caller) ?? opened(caller);
    if (!current) loose.set(caller, request);
    if (!isRead(sql)) {
      request.writes += 1;
      return;
    }
    const question = createHash("sha256").update(textKey(sql)).update(serialize(values)).digest("hex");
    const asked = `${question} ${request.writes}`;
    const key = `${asked} ${snapshot}`;
    const times = request.asked.get(key) ?? 0;
    request.asked.set(key, times + 1);
    if (times > 0) {
      sameSnapshot += 1;
      request.again.set(site, (request.again.get(site) ?? 0) + 1);
    } else if (request.seen.has(asked)) acrossSnapshots += 1;
    request.seen.add(asked);
  };

  /** @param {Connection} target */
  const attach = (target) => {
    /** @type {Map<string, Set<string>>} */
    const sitesOfText = new Map();
    /** @type {WeakMap<object, { id: number, transactions: number }>} */
    const connections = new WeakMap();
    let known = 0;
    let attached = true;
    let alone = 0;
    const stateOf = (/** @type {object} */ db) => {
      let state = connections.get(db);
      if (!state) connections.set(db, (state = { id: (known += 1), transactions: 0 }));
      return state;
    };
    /** Inside a transaction every read sees the snapshot it opened; outside one each statement takes its own. */
    const snapshotOf = (/** @type {import("node:sqlite").DatabaseSync} */ db) => {
      const { id, transactions } = stateOf(db);
      return db.isTransaction ? `${id}.${transactions}` : `alone ${(alone += 1)}`;
    };
    const { prepare, exec } = target;
    /** @this {Connection} @param {string} sql */
    function observed(sql) {
      const statement = prepare.call(this, sql);
      const from = siteOf(sql);
      if (from === undefined) return statement;
      const text = textKey(sql);
      sitesOfText.set(text, (sitesOfText.get(text) ?? new Set()).add(from.site));
      return new Proxy(statement, {
        get: (_target, property) => {
          const value = Reflect.get(statement, property, statement);
          if (typeof value !== "function") return value;
          if (!["all", "get", "iterate", "run"].includes(String(property))) return value.bind(statement);
          return (/** @type {unknown[]} */ ...values) => {
            // A statement a cache kept is run after the watched run too.
            if (attached) execute(from, sql, values, snapshotOf(/** @type {any} */ (this)));
            return value.apply(statement, values);
          };
        },
      });
    }
    // Another function at each look, so the product's kept statements (prepared-statements.ts) start empty at each use:
    // a statement kept from one site would run for every other site of the same text.
    Object.defineProperty(target, "prepare", {
      configurable: true,
      enumerable: true,
      get: () =>
        /** @this {Connection} @param {string} sql */ function (sql) {
          return observed.call(this, sql);
        },
    });
    target.exec = function (/** @type {string} */ sql) {
      const from = siteOf(sql);
      if (from) execute(from, sql, [], snapshotOf(/** @type {any} */ (this)));
      const result = exec.call(this, sql);
      if (/^\s*BEGIN\b/i.test(sql)) stateOf(this).transactions += 1;
      return result;
    };
    const originals = classesOf(entries.prototype).flatMap((methods) =>
      Object.entries(Object.getOwnPropertyDescriptors(methods))
        .filter(([name, { value }]) => name !== "constructor" && typeof value === "function")
        .map(([name, { value }]) => ({ methods, name, value })),
    );
    for (const { methods, name, value } of originals)
      methods[name] = function (/** @type {unknown[]} */ ...values) {
        return asRequest(name, () => value.apply(this, values));
      };
    return {
      /** The sites that prepared a statement since `attach`, by its text as the read probe keys it. */
      sitesOf: (/** @type {string} */ text) => [...(sitesOfText.get(text) ?? [])],
      detach() {
        Object.defineProperty(target, "prepare", {
          configurable: true,
          enumerable: true,
          writable: true,
          value: prepare,
        });
        target.exec = exec;
        for (const { methods, name, value } of originals) methods[name] = value;
        attached = false;
        for (const request of loose.values()) settle(request);
        loose.clear();
      },
    };
  };

  return {
    attach,
    /** Runs `run`, awaited, with `target` attached. @template T @param {Connection} target @param {() => T | Promise<T>} run @returns {Promise<T>} */
    async watch(target, run) {
      const { detach } = attach(target);
      try {
        return await run();
      } finally {
        detach();
      }
    },
    /** `watch` for a run that ends when it returns. @template T @param {Connection} target @param {() => T} run @returns {T} */
    watchNow(target, run) {
      const { detach } = attach(target);
      try {
        return run();
      } finally {
        detach();
      }
    },
    /** @returns {Observed} */
    observed: () => ({
      reached: [...reached].sort(),
      stray: [...stray].sort(),
      repeats,
      sameSnapshot,
      acrossSnapshots,
    }),
  };
}
