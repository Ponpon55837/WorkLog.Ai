#!/usr/bin/env node
// Module boundaries of packages/storage/src and packages/core/src, computed from the source every time.
// Usage: node boundaries.mjs [--root <repository>] [--proposed] <section>   (`all` prints a summary; `self-test` checks the scanner)
// Node built-ins and the repository's own `typescript` only. Every section prints one record per line, tab-separated.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, relative, resolve } from "node:path";
import process from "node:process";

const argv = process.argv.slice(2);
const at = argv.indexOf("--root");
const root = resolve(at >= 0 ? argv.splice(at, 2)[1] : process.cwd());
const flag = argv.indexOf("--proposed");
const proposed = flag >= 0 && argv.splice(flag, 1).length > 0;
const section = argv[0] ?? "all";
const ts = createRequire(join(root, "package.json"))("typescript");

// ---------------------------------------------------------------- the rules (the only place a name is written by hand)
export const DOMAINS = ["work-record", "knowledge", "follow-up", "reporting", "insight", "platform"];
/** A table's domain: first match. The words are the ones in the plan (#659, 模組邊界); a table no word reaches is "?". */
const TABLE_RULES = [
  ["projection", /^(search_|related_work_|session_paths$|record_refs$|session_adjacency$|knowledge_applies$|knowledge_trust$|attention_items$|page_freshness$)/],
  ["platform", /^(schema_|database_|change_revisions$|project_data_|migration_|import_|page_anchors$|record_changes$|projection_state$|work_intelligence_)/],
  ["work-record", /^(sessions?($|_)|work_events$|raw_snapshots$|evidence$|void_audit$)/],
  ["knowledge", /^knowledge($|_)/],
  ["follow-up", /^(outstanding_|agent_review_|attention_)/],
  ["reporting", /^report_/],
];
/** A file's domain by name: the keyword that starts earliest in the base name, the longest one on a tie. */
const NAME_WORDS = {
  "work-record": ["session", "evidence", "diagram", "decision", "void"],
  knowledge: ["knowledge"],
  "follow-up": ["outstanding", "cleanup", "agent-review", "attention"],
  reporting: ["report"],
  insight: ["graph", "hotspot", "timeline", "file-history"],
  platform: ["schema", "migration", "backup", "project-data", "database", "search", "restore", "projector", "projection", "sqlite", "upgrade"],
};
/**
 * With --proposed: a home for the words the plan does not name (a proposal for the main session, never mixed into the
 * default output). First match on the base name; a file of the base layer goes to "base" before these are read.
 */
const PROPOSED = [
  ["base", /^(observation-stamp|project-repository|stored-times)$|^(single-candidate|validity|link-candidates|loose-index-scan|pending-decisions|session-parts|read-budget|read-probe|window-registry)$/],
  ["assembly", /^(context-recall-service|request-settlement)$/],
  ["insight", /^(activity|related-work|inferred-task-paths)/],
  ["platform", /^(project-|agent-read-audit|request-lists)/],
  ["work-record", /^(finalize-|handoff-|metadata-backfill|git-|checkout-|baseline-|changed-file|followed-checkout|segment-base|start-source|digest$)/],
];
/** Files that only assemble: they may import every domain, so their edges are listed apart. */
const ASSEMBLY = new Set(["store.ts", "index.ts"]);

// ---------------------------------------------------------------- reading the source
const walk = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? walk(join(directory, entry.name)) : /\.ts$/.test(entry.name) && !/\.(d|test)\.ts$/.test(entry.name) ? [join(directory, entry.name)] : []);
const each = (node, action) => { action(node); ts.forEachChild(node, (child) => each(child, action)); };
const isText = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);

/** Every relative load of a file: { to, type } where `type` says no value is imported. */
function loadsOf(file, tree, known) {
  const found = new Map();
  const add = (specifier, type) => {
    if (!specifier.startsWith(".")) return;
    const to = posix.join(posix.dirname(file), specifier).replace(/\.js$/, ".ts");
    if (!known.has(to)) { unresolved.push(`${file}\t${specifier}`); return; }
    found.set(to, (found.get(to) ?? true) && type);
  };
  each(tree, (node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const named = clause?.namedBindings;
      const type = clause !== undefined && (clause.isTypeOnly || (!clause.name && named !== undefined && ts.isNamedImports(named) && named.elements.length > 0 && named.elements.every((e) => e.isTypeOnly)));
      add(node.moduleSpecifier.text, type);
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const names = node.exportClause;
      add(node.moduleSpecifier.text, node.isTypeOnly || (names !== undefined && ts.isNamedExports(names) && names.elements.length > 0 && names.elements.every((e) => e.isTypeOnly)));
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && isText(node.argument.literal)) add(node.argument.literal.text, true);
    else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword && node.arguments[0] && isText(node.arguments[0])) add(node.arguments[0].text, false);
    else if (ts.isNewExpression(node) && node.expression.getText(tree) === "URL" && node.arguments?.[0] && isText(node.arguments[0]) && /\.(js|ts)$/.test(node.arguments[0].text)) add(node.arguments[0].text, false);
  });
  return found;
}
const unresolved = [];
function readPackage(directory, sources) {
  const files = sources ?? new Map(walk(join(root, directory)).sort().map((path) => [relative(join(root, directory), path).replaceAll("\\", "/"), readFileSync(path, "utf8")]));
  const trees = new Map([...files].map(([file, text]) => [file, ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true)]));
  const known = new Set(files.keys());
  return { files, trees, edges: new Map([...trees].map(([file, tree]) => [file, loadsOf(file, tree, known)])) };
}

// ---------------------------------------------------------------- domains
const tableDomain = (table) => TABLE_RULES.find(([, pattern]) => pattern.test(table))?.[0] ?? "?";
function nameDomain(file) {
  const base = posix.basename(file, ".ts");
  let best;
  for (const [domain, words] of Object.entries(NAME_WORDS)) for (const word of words) {
    const position = `-${base}`.search(new RegExp(`-${word}s?(ed)?(?=-|$)`));
    if (position >= 0 && (!best || position < best.position || (position === best.position && word.length > best.word.length))) best = { domain, position, word };
  }
  return best?.domain;
}
/**
 * domain(f) = folder ?? name ?? the one domain whose tables f writes ?? the one domain that uses f ?? "?".
 * The last step repeats to a fixpoint: O(rounds x E). Each result carries its rule, so a reader can object to it.
 */
function classify(graph, written) {
  const domain = new Map(), rule = new Map();
  const set = (file, value, why) => { domain.set(file, value); rule.set(file, why); };
  for (const file of graph.files.keys()) {
    const folder = file.split("/")[0];
    if (ASSEMBLY.has(file)) set(file, "assembly", "assembly");
    else if (DOMAINS.includes(folder)) set(file, folder, "folder");
    else if (folder === "query") continue;
    else if (nameDomain(file)) set(file, nameDomain(file), "name");
    else {
      const owners = new Set([...(written.get(file) ?? [])].map(tableDomain).filter((d) => d !== "projection"));
      if (owners.size === 1 && !owners.has("?")) set(file, [...owners][0], "writes");
    }
  }
  const users = new Map([...graph.files.keys()].map((file) => [file, []]));
  for (const [from, loads] of graph.edges) for (const to of loads.keys()) users.get(to).push(from);
  for (let changed = true; changed; ) {
    changed = false;
    for (const file of graph.files.keys()) {
      if (domain.has(file)) continue;
      const by = users.get(file).filter((user) => !ASSEMBLY.has(user));
      const domains = new Set(by.map((user) => domain.get(user) ?? "?"));
      if (by.length > 0 && domains.size === 1 && !domains.has("?")) { set(file, [...domains][0], "only-user"); changed = true; }
    }
  }
  for (const file of graph.files.keys()) if (!domain.has(file)) set(file, "?", "none");
  if (proposed) for (const [file, value] of domain) {
    const base = posix.basename(file, ".ts"), home = PROPOSED.find(([, pattern]) => pattern.test(base))?.[0];
    if (value === "?" && home) set(file, home, "proposed");
  }
  return { domain, rule, users };
}
/** The greatest set of files that no fact-table SQL touches and that import only each other: the layer below all domains. */
function baseLayer(graph, touched) {
  const base = new Set([...graph.files.keys()].filter((file) => !ASSEMBLY.has(file) && [...(touched.get(file) ?? [])].every((t) => ["platform"].includes(tableDomain(t)))));
  for (let changed = true; changed; ) {
    changed = false;
    for (const file of [...base]) if ([...graph.edges.get(file).keys()].some((to) => !base.has(to))) { base.delete(file); changed = true; }
  }
  return base;
}

// ---------------------------------------------------------------- strongly connected components (Tarjan, O(V + E))
export function components(nodes, next) {
  const index = new Map(), low = new Map(), stack = [], on = new Set(), out = [];
  const visit = (start) => {
    const calls = [[start, next(start)[Symbol.iterator]()]];
    index.set(start, index.size); low.set(start, index.get(start)); stack.push(start); on.add(start);
    while (calls.length > 0) {
      const [node, rest] = calls[calls.length - 1];
      const { value, done } = rest.next();
      if (done) {
        calls.pop();
        if (calls.length > 0) { const parent = calls[calls.length - 1][0]; low.set(parent, Math.min(low.get(parent), low.get(node))); }
        if (low.get(node) === index.get(node)) { const group = []; let item; do { item = stack.pop(); on.delete(item); group.push(item); } while (item !== node); out.push(group.sort()); }
      } else if (!index.has(value)) {
        index.set(value, index.size); low.set(value, index.get(value)); stack.push(value); on.add(value);
        calls.push([value, next(value)[Symbol.iterator]()]);
      } else if (on.has(value)) low.set(node, Math.min(low.get(node), index.get(value)));
    }
  };
  for (const node of nodes) if (!index.has(node)) visit(node);
  return out.filter((group) => group.length > 1).sort((a, b) => b.length - a.length || (a[0] < b[0] ? -1 : 1));
}

// ---------------------------------------------------------------- SQL
/** All tables: every CREATE TABLE in a literal, with the columns of its body and of ALTER TABLE ... ADD COLUMN. */
function schemaOf(graph) {
  const tables = new Map();
  for (const tree of graph.trees.values()) each(tree, (node) => {
    if (!isText(node) && !ts.isTemplateExpression(node)) return;
    const text = node.getText(tree);
    for (const match of text.matchAll(/CREATE\s+(?:VIRTUAL\s+|TEMP(?:ORARY)?\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:temp\.)?([a-z_0-9]+)\s*(?:USING\s+\w+\s*)?\(([\s\S]*?)(?:\n\s*\)|\)\s*(?:;|`|"|STRICT|WITHOUT))/g)) {
      const columns = tables.get(match[1]) ?? new Set();
      for (const line of match[2].split(/,\s*\n|\n/)) { const name = /^\s*([a-z_][a-z_0-9]*)\s+(?:TEXT|INTEGER|REAL|BLOB|ANY)\b/.exec(line)?.[1]; if (name) columns.add(name); }
      tables.set(match[1], columns);
    }
    for (const match of text.matchAll(/ALTER\s+TABLE\s+([a-z_0-9]+)\s+ADD\s+COLUMN\s+([a-z_0-9]+)/g)) (tables.get(match[1]) ?? tables.set(match[1], new Set()).get(match[1])).add(match[2]);
  });
  for (const name of [...tables.keys()]) if (/_next$|_v$|_backfill$|^migration_|rowid_reset$/.test(name)) tables.delete(name);
  return tables;
}
/** index name -> table, from the `{ table: "..." }` entries of NAMED_READ_INDEXES. */
function indexTables(graph) {
  const found = new Map();
  for (const tree of graph.trees.values()) each(tree, (node) => {
    if (!ts.isPropertyAssignment(node) || !ts.isObjectLiteralExpression(node.initializer)) return;
    const table = node.initializer.properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText(tree) === "table");
    if (table && isText(table.initializer) && /^(idx_|sqlite_autoindex_)/.test(node.name.getText(tree))) found.set(node.name.getText(tree), table.initializer.text);
  });
  return found;
}
/** Holds every index name as data (NAMED_READ_INDEXES), so a name in it is not a read. */
const NAME_TABLE_FILES = new Set(["database-schema.ts", "platform/database-schema.ts"]);
const TABLE_USE = /\b(FROM|JOIN|INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|UPDATE(?:\s+OR\s+\w+)?|DELETE\s+FROM)\s+(?:main\.|temp\.)?([a-z_][a-z_0-9]*)(?:\s+(?:AS\s+)?(?!(?:SET|WHERE|ON|JOIN|LEFT|INNER|CROSS|ORDER|GROUP|LIMIT|VALUES|SELECT|NOT|INDEXED|UNION|USING|DEFAULT|HAVING|NATURAL|AS)\b)([a-z_][a-z_0-9]*))?/gi;

/** The SQL of one literal as text: `helper("index or table", "alias")` in a hole becomes ` JOIN table alias `, any other hole a space. */
function sqlText(node, tree, indexes, tables, constants) {
  if (isText(node)) return node.text;
  let text = node.head.text;
  for (const span of node.templateSpans) {
    let hole = " ";
    each(span.expression, (inner) => {
      if (!ts.isCallExpression(inner)) return;
      const args = inner.arguments.map((argument) => (isText(argument) ? argument.text : ts.isIdentifier(argument) ? constants.get(argument.text) : undefined));
      const position = args.findIndex((value) => value !== undefined && (indexes.has(value) || tables.has(value)));
      if (position >= 0) hole += ` JOIN ${indexes.get(args[position]) ?? args[position]} ${args[position + 1] ?? ""} `;
    });
    // `FROM ${throughIndex(...)}`: the keyword before the hole and the JOIN in it name one table, not two.
    if (hole.trim()) text = text.replace(/\b(FROM|JOIN)\s*$/i, "");
    text += hole + span.literal.text;
  }
  return text;
}
/** Every SQL literal of a graph: { file, line, place, uses: [{ verb, table, columns, star }], json }. */
function statementsOf(graph, tables, indexes) {
  const out = [], dynamic = [];
  for (const [file, tree] of graph.trees) {
    const constants = new Map(), literals = [];
    each(tree, (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && isText(node.initializer)) constants.set(node.name.text, node.initializer.text);
      if (isText(node) && !ts.isImportDeclaration(node.parent)) literals.push(node);
    });
    const from = out.length;
    const visit = (node, place) => {
      let inside = place;
      if (node.parent === tree) inside = declarationName(node, tree);
      if (isText(node) || ts.isTemplateExpression(node)) {
        const text = sqlText(node, tree, indexes, tables, constants);
        const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
        const uses = [];
        const sql = text.replace(/--[^\n]*/g, "");
        for (const [, keyword, table, alias] of sql.matchAll(TABLE_USE)) {
          if (!tables.has(table) || (/^[A-Z]/.test(sql.trim()) === false && !/[\s(]/.test(sql.trim()))) continue;
          const verb = /^(FROM|JOIN)$/i.test(keyword) ? "read" : "write";
          uses.push({ verb, table, alias });
        }
        const only = new Set(uses.map((use) => use.table)).size === 1;
        for (const use of uses) {
          const own = tables.get(use.table);
          const columns = new Set();
          for (const name of [use.alias, use.table]) if (name) for (const [, column] of sql.matchAll(new RegExp(`\\b${name}\\.([a-z_][a-z_0-9]*|\\*)`, "g"))) if (column !== "*") columns.add(column);
          if (only) for (const column of own) if (new RegExp(`(?<![.\\w])${column}\\b`).test(sql)) columns.add(column);
          use.columns = [...columns].sort();
          use.star = new RegExp(`\\b${use.alias ?? use.table}\\.\\*`).test(sql) || (only && /SELECT\s+(DISTINCT\s+)?\*/i.test(sql));
        }
        if (uses.length > 0) out.push({ file, line, place: inside, uses, holes: ts.isTemplateExpression(node) });
        if (ts.isTemplateExpression(node)) {
          const raw = node.getText(tree);
          const hit = /\b(FROM|JOIN|INTO|UPDATE)\s+\$\{\s*([\w.[\]!]+)\s*\}/.exec(raw);
          if (hit) dynamic.push({ file, line, place: inside, hole: hit[2] });
          for (const span of node.templateSpans) ts.forEachChild(span, (child) => visit(child, inside));
        }
        return;
      }
      ts.forEachChild(node, (child) => visit(child, inside));
    };
    visit(tree, "(top level)");
    // An index name can only mean its table, and a table name listed in a file that runs `... ${table}` is read through
    // the list: both are uses no literal statement shows ("listed").
    const seen = new Set(out.slice(from).flatMap((s) => s.uses.map((use) => use.table)));
    const byName = dynamic.some((d) => d.file === file && /(^|\.)(table|source|from)$/.test(d.hole));
    for (const node of literals) {
      const table = indexes.get(node.text) ?? (byName && tables.has(node.text) ? node.text : undefined);
      if (table === undefined || seen.has(table) || NAME_TABLE_FILES.has(file)) continue;
      seen.add(table);
      out.push({ file, line: tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1, place: "(listed)", listed: true, uses: [{ verb: "read", table, columns: [], star: false }], holes: true });
    }
  }
  return { statements: out, dynamic };
}
function declarationName(node, tree) {
  if ((ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) && node.name) return node.name.text;
  if (ts.isVariableStatement(node)) return node.declarationList.declarations[0].name.getText(tree);
  return "(top level)";
}
/**
 * SQL that a file runs through a fragment another file builds: a declaration that names tables and never calls
 * prepare/exec returns SQL text, so every file that imports the name touches those tables. Fragments that use other
 * fragments are followed to a fixpoint.
 */
function fragmentsOf(graph, statements) {
  const declared = new Map(); // file#name -> { uses, refs }
  for (const [file, tree] of graph.trees) for (const node of tree.statements) {
    const name = declarationName(node, tree);
    if (name === "(top level)" || ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) continue;
    if (/\.(prepare|exec)\(/.test(node.getText(tree))) continue;
    const refs = new Set();
    each(node, (inner) => { if (ts.isIdentifier(inner)) refs.add(inner.text); });
    declared.set(`${file}#${name}`, { uses: new Set(statements.filter((s) => s.file === file && s.place === name).flatMap((s) => s.uses.filter((u) => u.verb === "read").map((u) => u.table))), refs });
  }
  const imported = new Map([...graph.trees].map(([file, tree]) => {
    const names = new Map();
    for (const node of tree.statements) if (ts.isImportDeclaration(node) && node.moduleSpecifier.text.startsWith(".") && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings))
      for (const element of node.importClause.namedBindings.elements) names.set(element.name.text, `${posix.join(posix.dirname(file), node.moduleSpecifier.text).replace(/\.js$/, ".ts")}#${(element.propertyName ?? element.name).text}`);
    return [file, names];
  }));
  const target = (file, name) => (declared.has(`${file}#${name}`) ? `${file}#${name}` : imported.get(file)?.get(name));
  for (let changed = true; changed; ) {
    changed = false;
    for (const [key, entry] of declared) for (const name of entry.refs) {
      const other = declared.get(target(key.split("#")[0], name) ?? "");
      if (other && other !== entry) for (const table of other.uses) if (!entry.uses.has(table)) { entry.uses.add(table); changed = true; }
    }
  }
  const out = [];
  for (const [file, names] of imported) for (const [, key] of names) for (const table of declared.get(key)?.uses ?? []) out.push({ file, table, by: key });
  return out;
}

// ---------------------------------------------------------------- what a move removes
/** cost(domain) = import edges between two different domains, neither of them "?" nor assembly. */
const crossEdges = (graph, domain) => [...graph.edges].flatMap(([from, loads]) => [...loads].filter(([to]) => differs(domain.get(from), domain.get(to))).map(([to, type]) => ({ from, to, type })));
const named = (value) => value !== "?" && value !== "assembly" && value !== "base";
const differs = (a, b) => named(a) && named(b) && a !== b;
/**
 * Greedy: repeat { over every file f and domain d take the largest fall of cost } until no move lowers it.
 * One round is O(E + V x D) from per-file neighbour counts; every move lowers an integer cost, so at most |cross| rounds.
 * A partition into 3 or more given sides with the fewest cut edges is multiway cut (NP-hard), so this is a local minimum.
 */
function moves(graph, start, locked) {
  const domain = new Map(start), out = [];
  const near = new Map([...graph.files.keys()].map((file) => [file, []]));
  for (const [from, loads] of graph.edges) for (const to of loads.keys()) { near.get(from).push(to); near.get(to).push(from); }
  for (;;) {
    let best;
    for (const file of graph.files.keys()) {
      const current = domain.get(file);
      if (!named(current) || locked(file)) continue;
      const count = new Map();
      for (const other of near.get(file)) if (named(domain.get(other))) count.set(domain.get(other), (count.get(domain.get(other)) ?? 0) + 1);
      for (const [to, inside] of count) { const gain = inside - (count.get(current) ?? 0); if (to !== current && gain > 0 && (!best || gain > best.gain)) best = { file, from: current, to, gain }; }
    }
    if (!best) return { out, domain };
    domain.set(best.file, best.to);
    out.push({ ...best, left: crossEdges(graph, domain).length });
  }
}

// ---------------------------------------------------------------- store.ts: the calls the import graph does not show
/** For each `this.x = new Service(...)` in store.ts: the other services its callbacks reach, methods of the store followed. */
function wiring(graph, domain) {
  const tree = graph.trees.get("store.ts");
  const from = new Map(), type = new Map(), methods = new Map(), builds = new Map();
  if (!tree) return { links: [], methods: [] };
  for (const node of tree.statements) if (ts.isImportDeclaration(node) && node.moduleSpecifier.text.startsWith(".") && node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings))
    for (const element of node.importClause.namedBindings.elements) from.set(element.name.text, node.moduleSpecifier.text.slice(2).replace(/\.js$/, ".ts"));
  const store = tree.statements.find((node) => ts.isClassDeclaration(node) && node.name?.text === "WorkIntelligenceStore");
  for (const member of store.members) {
    if (ts.isPropertyDeclaration(member) && member.type && from.has(member.type.getText(tree))) type.set(member.name.getText(tree), from.get(member.type.getText(tree)));
    if (ts.isMethodDeclaration(member) && member.body) methods.set(member.name.getText(tree), member);
    if (ts.isConstructorDeclaration(member)) each(member.body, (node) => {
      if (ts.isBinaryExpression(node) && ts.isPropertyAccessExpression(node.left) && node.left.expression.kind === ts.SyntaxKind.ThisKeyword && ts.isNewExpression(node.right)) builds.set(node.left.name.text, node.right);
    });
  }
  const direct = (node) => { const names = new Set(); each(node, (inner) => { if (ts.isPropertyAccessExpression(inner) && inner.expression.kind === ts.SyntaxKind.ThisKeyword) names.add(inner.name.text); }); return names; };
  const reach = (node) => {
    const seen = new Set(), services = new Set(), queue = [...direct(node)];
    while (queue.length > 0) { const name = queue.pop(); if (seen.has(name)) continue; seen.add(name); if (type.has(name)) services.add(name); else if (methods.has(name)) queue.push(...direct(methods.get(name))); }
    return services;
  };
  const links = [...builds].filter(([field]) => type.has(field)).flatMap(([field, node]) => [...reach(node)].filter((other) => other !== field).map((other) => ({ from: type.get(field), to: type.get(other) })));
  const rows = [...methods].map(([name, node]) => {
    const services = [...reach(node)], lines = tree.getLineAndCharacterOfPosition(node.end).line - tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
    const own = [...direct(node)].filter((field) => type.has(field));
    const isPublic = !node.modifiers?.some((m) => m.kind === ts.SyntaxKind.PrivateKeyword);
    const sql = /this\.db\b/.test(node.getText(tree));
    return { name, lines, isPublic, sql, delegates: node.body.statements.length === 1 && own.length === 1 && !sql, domains: [...new Set(services.map((field) => domain.get(type.get(field))))].sort() };
  });
  return { links, methods: rows };
}

// ---------------------------------------------------------------- core/index.ts: which declarations go together
/** Declarations of core/index.ts, their domain (name words; else the one domain that refers to it) and references. */
function coreDeclarations(core) {
  const tree = core.trees.get("index.ts");
  const declared = new Map();
  for (const node of tree.statements) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) continue;
    const name = declarationName(node, tree);
    const entry = declared.get(name) ?? { name, node, exported: false, lines: 0, refs: new Set(), values: new Set() };
    entry.exported ||= node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
    entry.lines += tree.getLineAndCharacterOfPosition(node.end).line - tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
    declared.set(name, entry);
  }
  for (const entry of declared.values()) {
    const visit = (node, type) => {
      const inType = type || ts.isTypeNode(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node);
      if (ts.isIdentifier(node) && declared.has(node.text) && node.text !== entry.name) { entry.refs.add(node.text); if (!inType) entry.values.add(node.text); }
      ts.forEachChild(node, (child) => visit(child, inType));
    };
    visit(entry.node, false);
  }
  const kebab = (name) => (/^[A-Z0-9_]+$/.test(name) ? name.toLowerCase().replaceAll("_", "-") : name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase());
  const domain = new Map([...declared.keys()].map((name) => [name, nameDomain(`${kebab(name)}.ts`)]));
  const users = new Map([...declared.keys()].map((name) => [name, []]));
  for (const entry of declared.values()) for (const ref of entry.refs) users.get(ref).push(entry.name);
  for (let changed = true; changed; ) {
    changed = false;
    for (const name of declared.keys()) {
      if (domain.get(name)) continue;
      const by = new Set(users.get(name).map((user) => domain.get(user) ?? "?"));
      if (by.size === 1 && !by.has("?")) { domain.set(name, [...by][0]); changed = true; }
    }
  }
  return { declared, domain };
}

// ---------------------------------------------------------------- what the planned projections cover
/**
 * coverage(projection, table) = the columns of the fact table the planned projection holds (#659, 新增的投影). For one cross-domain
 * read R of a table: gone when columns(R) is inside one coverage; partly when it needs the projection's key column and more;
 * else it stays: "eligibility" when columns(R) is inside ELIGIBILITY, "content" otherwise.
 */
const COVERAGE = [
  { by: "P2 session_paths", table: "sessions", key: /^changed_files_json$/, columns: ["id", "project_id", "changed_files_json", "changed_files_confirmed", "completed_at", "walk_seq", "voided_at", "execution_status", "verification_json"] },
  { by: "P2 session_adjacency", table: "session_links", key: /_session_id$|^session_id$/, columns: ["id", "session_id", "related_session_id", "relation", "removed_at", "walk_seq"] },
  { by: "P2 record_refs", table: "knowledge", key: /^session_id$|^supersedes_id$/, columns: ["id", "project_id", "session_id", "supersedes_id"] },
  { by: "P3 knowledge_applies", table: "knowledge", key: /^applies_to_json$/, columns: ["id", "project_id", "applies_to_json"] },
];
const ELIGIBILITY = new Set(["id", "project_id", "session_id", "status", "voided_at", "execution_status", "started_at", "completed_at", "created_at", "updated_at", "walk_seq", "removed_at"]);
/** Readers the plan replaces whole in phase 3 (page_freshness, attention_items); only their non-content reads go. */
const PHASE3_READERS = [["P3 page_freshness", /^knowledge-page-(progress|service)$/, ["changed_files_json", "changed_files_confirmed", "receipt_revision"]], ["P3 attention_items", /^attention-service$/, ["verification_json", "content_updated_at"]]];
function fateOf(file, use) {
  const columns = use.columns;
  if (columns.length === 0 && !use.star) return ["unknown", "columns hidden in a hole"];
  const whole = PHASE3_READERS.find(([, reader, extra]) => reader.test(posix.basename(file, ".ts")) && !use.star && columns.some((c) => extra.includes(c)) && columns.every((c) => extra.includes(c) || ELIGIBILITY.has(c)));
  if (whole) return ["gone", whole[0]];
  const cover = COVERAGE.find((c) => c.table === use.table && columns.some((name) => c.key.test(name)));
  if (cover) return [!use.star && columns.every((name) => cover.columns.includes(name)) ? "gone" : "partly", cover.by];
  return [!use.star && columns.every((name) => ELIGIBILITY.has(name)) ? "stays-eligibility" : "stays-content", "-"];
}

// ---------------------------------------------------------------- the report
function analyse(storage) {
  const tables = schemaOf(storage), indexes = indexTables(storage);
  const { statements, dynamic } = statementsOf(storage, tables, indexes);
  const fragments = fragmentsOf(storage, statements);
  const collect = (verb) => { const map = new Map(); for (const s of statements) for (const use of s.uses) if (!verb || use.verb === verb) (map.get(s.file) ?? map.set(s.file, new Set()).get(s.file)).add(use.table); return map; };
  const written = collect("write"), touched = collect();
  const { domain, rule, users } = classify(storage, written);
  const base = baseLayer(storage, touched);
  return { tables, statements, dynamic, fragments, written, touched, domain, rule, users, base };
}
const print = (rows) => { for (const row of rows) console.log(Array.isArray(row) ? row.join("\t") : row); };
/** (reader, table) pairs where the table belongs to another named domain; "?" readers and tables are not judged here. */
const crossTables = (facts) => {
  const found = new Map();
  const add = (file, table, verb, how, extra = {}) => {
    if (!named(facts.domain.get(file)) || !differs(facts.domain.get(file), tableDomain(table)) || tableDomain(table) === "projection" || tableDomain(table) === "platform") return;
    const key = `${file}\t${table}\t${verb}`;
    const entry = found.get(key) ?? { file, table, verb, how: new Set(), count: 0, columns: new Set(), star: false };
    entry.how.add(how); entry.count += 1; entry.star ||= extra.star ?? false;
    for (const column of extra.columns ?? []) entry.columns.add(column);
    found.set(key, entry);
  };
  for (const s of facts.statements) for (const use of s.uses) add(s.file, use.table, use.verb, s.listed ? "listed" : "direct", use);
  for (const f of facts.fragments) add(f.file, f.table, "read", "fragment");
  return [...found.values()].sort((a, b) => (a.file + a.table < b.file + b.table ? -1 : 1));
};
const quotient = (graph, domain) => {
  const next = new Map();
  for (const [from, loads] of graph.edges) for (const to of loads.keys()) { const a = domain.get(from), b = domain.get(to); if (a !== b && a !== "assembly" && b !== "assembly") { const row = next.get(a) ?? next.set(a, new Map()).get(a); row.set(b, (row.get(b) ?? 0) + 1); } }
  return next;
};
/** The identity of an edge does not name a folder, so moving a file does not change it: base names, which must be unique. */
const edgeKey = ({ from, to }) => `${posix.basename(from, ".ts")} -> ${posix.basename(to, ".ts")}`;

function main() {
  const storage = readPackage("packages/storage/src");
  const facts = analyse(storage);
  const { domain, rule, base } = facts;
  // The layered reading: a file of the base layer is below every domain, whatever word its name holds.
  const layered = new Map([...domain].map(([file, value]) => [file, base.has(file) && (value === "?" || value === "platform") ? "base" : value]));
  const sections = {
    files: () => [...domain].map(([file, value]) => [file, value, rule.get(file), base.has(file) ? "base-able" : "-"]),
    unassigned: () => [...domain].filter(([, value]) => value === "?").map(([file]) => [file, base.has(file) ? "base-able" : "touches-facts-or-domains", [...new Set(facts.users.get(file).map((user) => domain.get(user)))].sort().join(",")]),
    base: () => [...base].sort(),
    disagree: () => [...domain].flatMap(([file, value]) => { const owners = [...new Set([...(facts.written.get(file) ?? [])].map(tableDomain))].filter((d) => named(d) && d !== "projection" && d !== "platform" && d !== value); return named(value) && value !== "platform" && owners.length > 0 ? [[file, value, `writes ${owners.join(",")}`]] : []; }),
    domains: () => { const cross = crossEdges(storage, domain); return [...DOMAINS, "?", "assembly"].map((name) => { const files = [...domain].filter(([, value]) => value === name).map(([file]) => file); return [name, files.length, files.reduce((sum, file) => sum + storage.files.get(file).split("\n").length - 1, 0), cross.filter((e) => domain.get(e.from) === name).length, cross.filter((e) => domain.get(e.to) === name).length]; }); },
    cross: () => crossEdges(storage, domain).map((e) => [e.from, e.to, `${domain.get(e.from)}->${domain.get(e.to)}`, e.type ? "type" : "value"]),
    "cross-layered": () => crossEdges(storage, layered).map((e) => [e.from, e.to, `${layered.get(e.from)}->${layered.get(e.to)}`, e.type ? "type" : "value"]),
    quotient: () => [...quotient(storage, layered)].flatMap(([from, row]) => [...row].map(([to, count]) => [from, to, count])).sort(),
    cycles: () => components(storage.files.keys(), (file) => storage.edges.get(file).keys()).map((group) => [group.length, [...new Set(group.map((file) => domain.get(file)))].sort().join(","), group.join(" ")]),
    "cycles-value": () => components(storage.files.keys(), (file) => [...storage.edges.get(file)].filter(([, type]) => !type).map(([to]) => to)).map((group) => [group.length, [...new Set(group.map((file) => domain.get(file)))].sort().join(","), group.join(" ")]),
    "cycles-domain": () => { const next = quotient(storage, layered); return components(new Set(layered.values()), (name) => next.get(name)?.keys() ?? []).map((group) => [group.length, group.join(" ")]); },
    moves: () => moves(storage, domain, () => false).out.map((m) => [m.file, `${m.from}->${m.to}`, `-${m.gain}`, `left ${m.left}`]),
    "moves-layered": () => moves(storage, layered, () => false).out.map((m) => [m.file, `${m.from}->${m.to}`, `-${m.gain}`, `left ${m.left}`]),
    tables: () => [...facts.tables.keys()].sort().map((table) => [table, tableDomain(table)]),
    sql: () => crossTables(facts).map((e) => [e.file, e.table, `${domain.get(e.file)}->${tableDomain(e.table)}`, e.verb, e.count, [...e.how].sort().join("+"), e.star ? "SELECT-STAR" : "-", [...e.columns].filter((c) => c.endsWith("_json")).sort().join(",") || "-"]),
    "sql-json": () => crossTables(facts).filter((e) => [...e.columns].some((c) => c.endsWith("_json")) || e.star).map((e) => [e.file, e.table, e.verb, e.star ? "SELECT-STAR" : "-", [...e.columns].filter((c) => c.endsWith("_json")).sort().join(",") || "-"]),
    "sql-projects": () => [...new Set([...facts.statements.filter((s) => s.uses.some((u) => u.table === "projects")).map((s) => s.file), ...facts.fragments.filter((f) => f.table === "projects").map((f) => f.file)])].sort().map((file) => [file, domain.get(file)]),
    fate: () => { const seen = new Map(); for (const s of facts.statements) for (const u of s.uses) if (u.verb === "read" && !s.listed && named(domain.get(s.file)) && domain.get(s.file) !== "platform" && differs(domain.get(s.file), tableDomain(u.table)) && !["platform", "projection"].includes(tableDomain(u.table))) seen.set(`${s.file}:${s.line}\t${u.table}`, [...fateOf(s.file, u), u.columns.join(",")]); return [...seen].map(([key, value]) => [key, ...value]); },
    touched: () => [...facts.touched].flatMap(([file, all]) => [...all].sort().map((table) => [file, table])),
    "sql-star": () => facts.statements.flatMap((s) => s.uses.filter((u) => u.star).map((u) => [`${s.file}:${s.line}`, u.table, differs(domain.get(s.file), tableDomain(u.table)) ? "cross" : "own"])),
    "sql-dynamic": () => facts.dynamic.map((d) => [`${d.file}:${d.line}`, d.place, d.hole]),
    "sql-statements": () => facts.statements.flatMap((s) => s.uses.filter((u) => u.verb === "read" && named(domain.get(s.file)) && domain.get(s.file) !== "platform" && differs(domain.get(s.file), tableDomain(u.table)) && !["platform", "projection"].includes(tableDomain(u.table))).map((u) => [`${s.file}:${s.line}`, u.table, s.holes ? "holes" : "plain", u.star ? "*" : "-", u.columns.join(",")])),
    wiring: () => { const seen = new Map(); for (const link of wiring(storage, domain).links) if (differs(domain.get(link.from), domain.get(link.to))) seen.set(`${link.from}\t${link.to}`, `${domain.get(link.from)}->${domain.get(link.to)}`); return [...seen].map(([key, value]) => `${key}\t${value}`).sort(); },
    store: () => wiring(storage, domain).methods.map((m) => [m.name, m.lines, m.isPublic ? "public" : "private", m.delegates ? "delegates" : "logic", m.sql ? "sql" : "-", m.domains.join(",") || "-"]),
    core: () => { const { declared, domain: of } = coreDeclarations(readPackage("packages/core/src")); return [...declared.values()].map((d) => [d.name, of.get(d.name) ?? "?", d.exported ? "exported" : "local", d.lines]); },
    "core-cross": () => { const { declared, domain: of } = coreDeclarations(readPackage("packages/core/src")); return [...declared.values()].flatMap((d) => [...d.refs].filter((ref) => (of.get(ref) ?? "?") !== (of.get(d.name) ?? "?")).map((ref) => [d.name, ref, `${of.get(d.name) ?? "?"}->${of.get(ref) ?? "?"}`, d.values.has(ref) ? "value" : "type"])); },
    "core-files": () => { const core = readPackage("packages/core/src"); return components(core.files.keys(), (file) => core.edges.get(file).keys()).map((group) => [group.length, group.join(" ")]); },
    allow: () => [...crossEdges(storage, layered).map((e) => `import ${edgeKey(e)}`), ...crossTables(facts).filter((e) => domain.get(e.file) !== "platform").map((e) => `sql ${posix.basename(e.file, ".ts")} ${e.verb} ${e.table}`)].sort(),
    names: () => { const seen = new Map(); for (const file of storage.files.keys()) seen.set(posix.basename(file), [...(seen.get(posix.basename(file)) ?? []), file]); return [...seen].filter(([, files]) => files.length > 1).map(([name, files]) => [name, ...files]); },
    unresolved: () => unresolved,
    all: () => Object.keys(sections).filter((name) => name !== "all").map((name) => [name, sections[name]().length]),
  };
  if (!sections[section]) { console.error(`Unknown section ${section}: ${Object.keys(sections).join(", ")}, self-test`); process.exit(2); }
  print(sections[section]());
}

// ---------------------------------------------------------------- self-test: answers worked out by hand
function selfTest() {
  const sources = new Map(Object.entries({
    "store.ts": 'import { S } from "./session-service.js";\nimport { K } from "./knowledge-service.js";\nexport class WorkIntelligenceStore { private readonly s: S; private readonly k: K; constructor() { this.s = new S({ f: () => this.help() }); this.k = new K({}); } private help() { return this.k.go(); } }',
    "database-schema.ts": 'export const T = `CREATE TABLE IF NOT EXISTS sessions (\n  id TEXT,\n  files_json TEXT\n);\nCREATE TABLE knowledge (\n  id TEXT\n);`;\nexport const I = { idx_a: { table: "sessions", sql: "x" } };\nexport function through(i: string, a: string) { return i + a; }',
    "session-service.ts": 'import type { K } from "./knowledge-service.js";\nimport { helper } from "./helper.js";\nexport class S { k?: K; h = helper; go(db: any) { db.prepare("UPDATE sessions SET files_json = ?"); } }',
    "knowledge-service.ts": 'import { S } from "./session-service.js";\nimport { through } from "./database-schema.js";\nimport { LIVE } from "./fragment.js";\n// FROM sessions in a comment is not a read\nexport class K { s = S; go(db: any) { db.prepare(`SELECT s.files_json FROM ${through("idx_a", "s")} WHERE ${LIVE}`); const t = "x"; db.prepare(`SELECT * FROM ${t}`); } }',
    "helper.ts": "export const helper = 1;",
    "fragment.ts": 'export const LIVE = "EXISTS (SELECT 1 FROM sessions WHERE id = 1)";',
    "loner.ts": 'export type Q = import("./helper.js").helper;',
  }));
  const graph = readPackage("", sources), facts = analyse(graph), problems = [];
  const expect = (name, actual, wanted) => { if (JSON.stringify(actual) !== JSON.stringify(wanted)) problems.push(`${name}: ${JSON.stringify(actual)} is not ${JSON.stringify(wanted)}`); };
  expect("domains", Object.fromEntries(facts.domain), { "store.ts": "assembly", "database-schema.ts": "platform", "session-service.ts": "work-record", "knowledge-service.ts": "knowledge", "fragment.ts": "knowledge", "helper.ts": "?", "loner.ts": "?" });
  expect("cross", crossEdges(graph, facts.domain).map((e) => `${edgeKey(e)} ${e.type}`), ["session-service -> knowledge-service true", "knowledge-service -> session-service false", "knowledge-service -> database-schema false"]);
  expect("cycle", components(graph.files.keys(), (f) => graph.edges.get(f).keys()), [["knowledge-service.ts", "session-service.ts"]]);
  expect("value cycle", components(graph.files.keys(), (f) => [...graph.edges.get(f)].filter(([, t]) => !t).map(([to]) => to)), []);
  expect("sql", crossTables(facts).map((e) => [e.file, e.table, e.verb, e.count, [...e.how].sort().join("+"), [...e.columns].join(",")]), [["fragment.ts", "sessions", "read", 1, "direct", "id"], ["knowledge-service.ts", "sessions", "read", 2, "direct+fragment", "files_json"]]);
  expect("dynamic", facts.dynamic.map((d) => d.hole), ["t"]);
  expect("base", [...facts.base].sort(), ["database-schema.ts", "helper.ts", "loner.ts"]);
  expect("wiring", wiring(graph, facts.domain).links, [{ from: "session-service.ts", to: "knowledge-service.ts" }]);
  expect("long cycle", components(["a", "b", "c", "d"], (n) => ({ a: ["b"], b: ["c"], c: ["a", "d"], d: [] })[n]), [["a", "b", "c"]]);
  print(problems.length > 0 ? problems : ["self-test ok"]);
  process.exitCode = problems.length > 0 ? 1 : 0;
}
if (!existsSync(join(root, "packages/storage/src")) && section !== "self-test") throw new Error(`No packages/storage/src under ${root}`);
if (section === "self-test") selfTest(); else main();
void dirname;
