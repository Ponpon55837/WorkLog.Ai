// The domain boundaries of packages/storage/src, measured from the source and a fresh database (#659, 模組邊界).
//
//   rank: base 0 | domains 1 (in the order of DOMAINS) | app 2, platform 2 | assembly 3
//   import f -> g is legal  <=>  same category, or rank(g) < rank(f) and (g is base or its domain's queries/commands);
//     app and platform never import each other; assembly (store.ts, index.ts) only assembles and may import anything
//   public(T, c)  <=>  not (c ends in _json or is a BLOB) and (primary key | foreign key | number | CHECK list | *_at
//     | id | *_id); a cross-domain read of any other column, of `*`, or of columns a hole hides is a ledger entry
//   uses(statement) = SQLite's authorizer, for a literal with no hole that the real schema compiles; otherwise a
//     superset: every table in a table position, and every column whose name stands in the text as a word.
//
// Cost: one TypeScript parse per file, one prepare per compilable statement, and per statement O(text x columns).
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, posix, relative } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync, constants } from "node:sqlite";
import { pathToFileURL } from "node:url";
import ts from "typescript";

// ---------------------------------------------------------------- the rules (the only place a name is written by hand)
const DOMAINS = ["work-record", "knowledge", "follow-up", "reporting", "insight"];
const RANK = {
  base: 0,
  ...Object.fromEntries(DOMAINS.map((name, i) => [name, 1 + i / 10])),
  app: 2,
  platform: 2,
  assembly: 3,
};
const ASSEMBLY = new Set(["store.ts", "index.ts"]);
/** A table's owner: the first match; a table no pattern reaches is "?" and its readers are not judged. */
const TABLE_RULES = [
  [
    "projection",
    /^(search_|related_work_|session_paths$|record_refs$|session_adjacency$|knowledge_applies$|knowledge_trust$|attention_items$|page_freshness$)/,
  ],
  [
    "platform",
    /^(schema_|database_|change_revisions$|project_data_|migration_|import_|page_anchors$|record_changes$|projection_state$|work_intelligence_)/,
  ],
  ["work-record", /^(sessions?($|_)|work_events$|raw_snapshots$|evidence$|void_audit$)/],
  ["knowledge", /^knowledge($|_)/],
  ["follow-up", /^(outstanding_|agent_review_|attention_)/],
  ["reporting", /^report_/],
];
/** A file's domain by name: the word that starts earliest in the base name, the longest one on a tie. */
const NAME_WORDS = {
  "work-record": ["session", "evidence", "diagram", "decision", "void"],
  knowledge: ["knowledge"],
  "follow-up": ["outstanding", "cleanup", "agent-review", "attention"],
  reporting: ["report"],
  insight: ["graph", "hotspot", "timeline", "file-history"],
  platform: [
    "schema",
    "migration",
    "backup",
    "project-data",
    "database",
    "search",
    "restore",
    "projector",
    "projection",
    "sqlite",
    "upgrade",
  ],
};
/** Older imports may hold a value outside the list a CHECK would name, so these are public by name, not by schema. */
const PUBLIC_BY_NAME = new Set(["sessions.status", "evidence.kind", "sessions.agent_client", "knowledge_pages.slug"]);

const tableDomain = (table) => TABLE_RULES.find(([, pattern]) => pattern.test(table))?.[0] ?? "?";

// ---------------------------------------------------------------- the schema, from a fresh database
/** @param {string} repository a built checkout: its packages/storage/dist makes the database */
export async function openSchema(repository) {
  const entry = join(repository, "packages/storage/dist/index.js");
  const { WorkIntelligenceStore } = await import(pathToFileURL(entry).href);
  const directory = mkdtempSync(join(tmpdir(), "wi-boundaries-"));
  const path = join(directory, "schema.db");
  new WorkIntelligenceStore(path).close();
  // Foreign keys off: the checks and cascades SQLite adds to a write are not reads of the statement's author.
  const db = new DatabaseSync(path, { enableForeignKeyConstraints: false });
  const tables = new Map();
  const listed = db.prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'");
  for (const { name, sql } of listed.all()) {
    const foreign = new Set(
      db
        .prepare(`PRAGMA foreign_key_list("${name}")`)
        .all()
        .map((row) => row.from),
    );
    const columns = new Map();
    for (const column of db.prepare(`PRAGMA table_xinfo("${name}")`).all()) {
      const isPublic =
        !column.name.endsWith("_json") &&
        column.type.toUpperCase() !== "BLOB" &&
        (column.pk > 0 ||
          foreign.has(column.name) ||
          /^(INTEGER|REAL)$/i.test(column.type) ||
          new RegExp(`CHECK\\s*\\(\\s*(${column.name}\\s+IS\\s+NULL\\s+OR\\s+)?${column.name}\\s+IN\\s*\\(`, "i").test(
            sql ?? "",
          ) ||
          /_at$|(^|_)id$/.test(column.name) ||
          PUBLIC_BY_NAME.has(`${name}.${column.name}`));
      columns.set(column.name, isPublic);
    }
    tables.set(name, columns);
  }
  const indexes = new Map(
    db
      .prepare("SELECT name, tbl_name FROM sqlite_schema WHERE type = 'index'")
      .all()
      .map((row) => [row.name, row.tbl_name]),
  );
  return {
    db,
    tables,
    indexes,
    close: () => {
      db.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

// ---------------------------------------------------------------- the source
const walk = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return walk(path);
    return entry.name.endsWith(".ts") && !/\.(d|test)\.ts$/.test(entry.name) ? [path] : [];
  });
const each = (node, action) => {
  action(node);
  ts.forEachChild(node, (child) => each(child, action));
};
const isText = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
const target = (file, specifier) => posix.join(posix.dirname(file), specifier).replace(/\.js$/, ".ts");

function readSources(directory) {
  const files = new Map();
  for (const path of walk(directory).sort()) {
    const file = relative(directory, path).replaceAll("\\", "/");
    const tree = ts.createSourceFile(file, readFileSync(path, "utf8"), ts.ScriptTarget.ESNext, true);
    const declarations = new Map();
    const imports = new Map();
    const loads = new Map();
    for (const node of tree.statements) {
      if (ts.isVariableStatement(node))
        for (const d of node.declarationList.declarations) declarations.set(d.name.getText(tree), d);
      else if (ts.isFunctionDeclaration(node) && node.name) declarations.set(node.name.text, node);
      else if (ts.isImportDeclaration(node) && node.moduleSpecifier.text.startsWith(".")) {
        const named = node.importClause?.namedBindings;
        if (named && ts.isNamedImports(named))
          for (const e of named.elements)
            imports.set(e.name.text, [target(file, node.moduleSpecifier.text), (e.propertyName ?? e.name).text]);
      }
    }
    files.set(file, { tree, declarations, imports, loads });
  }
  for (const [file, { tree, loads }] of files) {
    const add = (specifier, typeOnly) => {
      const to = specifier.startsWith(".") ? target(file, specifier) : "";
      if (files.has(to)) loads.set(to, (loads.get(to) ?? true) && typeOnly);
    };
    each(tree, (node) => {
      if (ts.isImportDeclaration(node)) {
        const clause = node.importClause;
        const named = clause?.namedBindings;
        const allTypes =
          !clause?.name && named && ts.isNamedImports(named) && named.elements.length > 0
            ? named.elements.every((e) => e.isTypeOnly)
            : false;
        add(node.moduleSpecifier.text, Boolean(clause?.isTypeOnly) || allTypes);
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) add(node.moduleSpecifier.text, node.isTypeOnly);
      else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && isText(node.argument.literal))
        add(node.argument.literal.text, true);
      else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
        if (node.arguments[0] && isText(node.arguments[0])) add(node.arguments[0].text, false);
      } else if (ts.isNewExpression(node) && node.expression.getText(tree) === "URL") {
        if (node.arguments?.[0] && isText(node.arguments[0])) add(node.arguments[0].text, false);
      }
    });
  }
  return files;
}

// ---------------------------------------------------------------- holes
/** The declarations of `name` that enclose `node`: parameters, locals and what is later added to a local. */
function localValues(node, name) {
  for (let scope = node.parent; scope && !ts.isSourceFile(scope); scope = scope.parent) {
    if (!ts.isFunctionLike(scope)) continue;
    const values = [];
    let found = false;
    let parameter = false;
    let scalar = false;
    each(scope, (inner) => {
      if (ts.isParameter(inner) && inner.name.getText() === name) {
        parameter = found = true;
        scalar ||= /^(number|boolean)$/.test(inner.type?.getText() ?? "");
        scalar ||= /^(\d+|true|false)$/.test(inner.initializer?.getText() ?? "");
      } else if (ts.isVariableDeclaration(inner) && bindingNames(inner.name).includes(name)) {
        found = true;
        const loop = inner.parent.parent;
        if (inner.initializer) values.push(inner.initializer);
        else if (ts.isForOfStatement(loop) || ts.isForInStatement(loop)) values.push(loop.expression);
      } else if (ts.isBinaryExpression(inner) && inner.left.getText() === name) {
        if (inner.operatorToken.kind >= ts.SyntaxKind.FirstAssignment) values.push(inner.right);
      } else if (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression)) {
        const { expression, name: method } = inner.expression;
        if (expression.getText() === name && /^(push|unshift)$/.test(method.text)) values.push(...inner.arguments);
      }
    });
    if (found) return { values, parameter, scalar };
  }
  return undefined;
}
const bindingNames = (name) =>
  ts.isIdentifier(name) ? [name.text] : name.elements.flatMap((e) => (e.name ? bindingNames(e.name) : []));

/**
 * Every string a hole can put into the SQL, as far as the source says: literals, constants and locals it names, and what
 * the functions it calls return. `open` is set when a value comes from a parameter or cannot be followed.
 */
function expand(files, file, node, state) {
  const { declarations, imports } = files.get(file);
  if (state.seen.has(node)) return;
  state.seen.add(node);
  const follow = (inFile, name) => {
    const source = files.get(inFile);
    if (!source) return false;
    const declared = source.declarations.get(name);
    if (!declared) return false;
    if (ts.isVariableDeclaration(declared) && declared.initializer && !ts.isFunctionLike(declared.initializer))
      expand(files, inFile, declared.initializer, state);
    else returns(files, inFile, ts.isVariableDeclaration(declared) ? declared.initializer : declared, state);
    return true;
  };
  const visit = (inner) => {
    if (ts.isTypeNode(inner)) return;
    // Only what can end up in the text: not the test of `a ? b : c` or `a && b`, not the list behind `.map(() => "?")`.
    if (ts.isConditionalExpression(inner)) return void [inner.whenTrue, inner.whenFalse].forEach(visit);
    if (ts.isBinaryExpression(inner) && inner.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
      return void visit(inner.right);
    if (ts.isCallExpression(inner) && ts.isPropertyAccessExpression(inner.expression)) {
      const [callback] = inner.arguments;
      if (
        inner.expression.name.text === "map" &&
        callback &&
        ts.isArrowFunction(callback) &&
        !callback.parameters.length
      )
        return void visit(callback);
    }
    // A lookup with a key the source does not show would bring in every entry of the map (NAMED_READ_INDEXES[index]).
    // In the statement's own hole every entry is possible; inside a helper the caller's arguments decide.
    if (ts.isElementAccessExpression(inner) && !isText(inner.argumentExpression) && state.depth > 0) return;
    if (isText(inner)) state.parts.push(inner.text);
    else if (ts.isTemplateExpression(inner)) {
      state.parts.push(inner.head.text);
      for (const span of inner.templateSpans) {
        visit(span.expression);
        state.parts.push(span.literal.text);
      }
    } else if (ts.isPropertyAccessExpression(inner)) {
      const method = inner.expression.kind === ts.SyntaxKind.ThisKeyword && findMethod(inner, inner.name.text);
      if (method) returns(files, file, method, state);
      else visit(inner.expression);
    } else if (ts.isCallExpression(inner)) {
      // Alias pairs: helper("index or table", "alias") names which table `alias.*` means.
      inner.arguments.forEach((argument, i) => {
        const next = inner.arguments[i + 1];
        if (isText(argument) && next && isText(next)) state.pairs.push([argument.text, next.text]);
      });
      visit(inner.expression);
      inner.arguments.forEach(visit);
    } else if (ts.isArrowFunction(inner) || ts.isFunctionExpression(inner)) returns(files, file, inner, state);
    else if (ts.isPropertyAssignment(inner)) visit(inner.initializer);
    else if (ts.isIdentifier(inner)) {
      const name = inner.text;
      const local = localValues(inner, name);
      if (local) {
        // A parameter of a helper is filled by the caller's arguments, which are expanded at the call.
        if (local.parameter && state.depth === 0 && !local.scalar) state.open.add(name);
        for (const value of local.values) expand(files, file, value, state);
      } else if (declarations.has(name)) follow(file, name);
      else if (imports.has(name)) {
        if (!follow(...imports.get(name)) && state.depth === 0) state.open.add(name);
      }
    } else ts.forEachChild(inner, visit);
  };
  visit(node);
}
function returns(files, file, fn, state) {
  if (!fn?.body || state.seen.has(fn)) return;
  state.seen.add(fn);
  state.depth += 1;
  if (!ts.isBlock(fn.body)) expand(files, file, fn.body, state);
  else
    each(fn.body, (node) => {
      if (ts.isReturnStatement(node) && node.expression) expand(files, file, node.expression, state);
    });
  state.depth -= 1;
}
function findMethod(node, name) {
  let scope = node;
  while (scope && !ts.isClassDeclaration(scope)) scope = scope.parent;
  return scope?.members.find((m) => ts.isMethodDeclaration(m) && m.name.getText() === name);
}
const newState = () => ({ parts: [], pairs: [], open: new Set(), seen: new Set(), depth: 0 });

// ---------------------------------------------------------------- statements
const HOLE = /\uE000(\d+)\uE000/;
const POSITION =
  /\b(FROM|JOIN|INTO|UPDATE(?:\s+OR\s+\w+)?)\b[ \t\r\n]*((?:(?:main|temp)\.)?"?\uE000\d+\uE000|\(|(?:(?:main|temp)\.)?[A-Za-z_]\w*\(?|$|.)/g;

/**
 * The table names a text puts in a table position, the holes there, and what neither is (a quoted name, a comma join, a
 * name joined on by `+`): those would hide a table, so they are refused rather than understood.
 */
function positions(text) {
  const names = [];
  const holes = [];
  const refused = [];
  for (const match of text.matchAll(POSITION)) {
    const [whole, keyword, token] = match;
    const before = text.slice(0, match.index);
    if (keyword === "FROM" && /\bDISTINCT\s+$/.test(before)) continue;
    // A backslash is a regular expression about SQL, not SQL.
    if (token === "(" || token === "\\") continue;
    // A word alone ("UPDATE") is not SQL; a literal that stops after the keyword is waiting for `+ name`.
    if (token === "" && !/\s$/.test(whole)) continue;
    const hole = HOLE.exec(token);
    if (hole) holes.push(Number(hole[1]));
    else if (/^[A-Za-z_]/.test(token)) {
      if (token.endsWith("(")) {
        if (keyword === "INTO") names.push(token.slice(0, -1));
        continue;
      }
      // `UPDATE t [AS a] [INDEXED BY i] SET`: without SET it is a trigger's event or a sentence.
      if (
        keyword.startsWith("UPDATE") &&
        !/^(\s+(AS\s+)?\w+)?(\s+INDEXED\s+BY\s+\w+)?\s+SET\b/.test(text.slice(match.index + whole.length))
      )
        continue;
      names.push(token.replace(/^(main|temp)\./, ""));
      const rest = text.slice(match.index + whole.length);
      if (keyword === "FROM" && /^(\s+(AS\s+)?(?!(WHERE|ORDER|GROUP|LIMIT|UNION)\b)[a-z_]\w*)?\s*,\s*[a-z_]/.test(rest))
        refused.push("comma join");
    } else refused.push(`${keyword} ${token || "<end of literal>"}`);
  }
  return { names, holes, refused };
}

/** What SQLite says a literal reads and writes, or undefined when it does not compile on the schema. */
function authorize(db, sql) {
  if (!/^\s*(SELECT|INSERT|UPDATE|DELETE|WITH|REPLACE)\b/.test(sql) || /;\s*\S/.test(sql)) return undefined;
  const uses = [];
  db.setAuthorizer((code, first, second, _database, trigger) => {
    if (trigger || !first || first.startsWith("sqlite_")) return constants.SQLITE_OK;
    if (code === constants.SQLITE_READ) uses.push(["read", first, second ?? ""]);
    else if (code === constants.SQLITE_INSERT || code === constants.SQLITE_DELETE) uses.push(["write", first, ""]);
    else if (code === constants.SQLITE_UPDATE) uses.push(["write", first, second ?? ""]);
    return constants.SQLITE_OK;
  });
  try {
    db.prepare(sql);
    return uses;
  } catch {
    return undefined;
  } finally {
    db.setAuthorizer(null);
  }
}

/** Every SQL literal of every file with its uses: { file, line, read: Map<table, Set<column>>, write, star, unknown }. */
function statementsOf(files, schema) {
  const { db, tables, indexes } = schema;
  const statements = [];
  const dynamic = new Set();
  const refused = [];
  const differences = [];
  const declaredElsewhere = new Set();
  for (const { tree } of files.values())
    for (const match of tree.text.matchAll(/CREATE\s+(?:\w+\s+)?TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:temp\.)?(\w+)/g))
      declaredElsewhere.add(match[1]);
  const tableOf = (name) => (tables.has(name) ? name : indexes.get(name));
  const tablesIn = (parts) => {
    const found = new Set();
    for (const part of parts) {
      const exact = tableOf(part);
      if (exact) found.add(exact);
      for (const name of positions(part).names) if (tables.has(name)) found.add(name);
      for (const match of part.matchAll(/INDEXED BY (\w+)/g))
        if (indexes.has(match[1])) found.add(indexes.get(match[1]));
    }
    return found;
  };

  for (const [file, { tree }] of files) {
    const visit = (node) => {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
      if (!isText(node) && !ts.isTemplateExpression(node)) return ts.forEachChild(node, visit);
      const spans = ts.isTemplateExpression(node) ? node.templateSpans : [];
      const raw = (
        isText(node) ? node.text : spans.reduce((t, s, i) => `${t}\uE000${i}\uE000${s.literal.text}`, node.head.text)
      ).replace(/--[^\n]*/g, " ");
      if (!/\b(SELECT|INSERT|UPDATE|DELETE|REPLACE|FROM|JOIN)\b/.test(raw)) {
        for (const span of spans) visit(span.expression);
        return;
      }
      for (const span of spans) visit(span.expression);
      const line = tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1;
      const at = `${file}:${line}`;
      const whole = newState();
      const holes = spans.map((span) => {
        const state = newState();
        expand(files, file, span.expression, state);
        whole.pairs.push(...state.pairs);
        for (const name of state.open) whole.open.add(`${name}`);
        return state.parts;
      });
      const text = raw.replace(new RegExp(HOLE, "g"), (_, i) => ` ${holes[Number(i)].join(" ")} `);
      const place = positions(raw);
      const commonTables = new Set(
        Array.from(text.matchAll(/\b(\w+)\s*(?:\([^()]*\))?\s+AS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?\(/g), (m) => m[1]),
      );
      const used = new Set();
      for (const name of positions(text).names) if (tables.has(name)) used.add(name);
      // Only the statement's own text can introduce an unknown name; and an English sentence also says "from".
      for (const name of place.names)
        if (
          /\b(SELECT|INSERT|UPDATE|DELETE)\b/.test(raw) &&
          !tables.has(name) &&
          !commonTables.has(name) &&
          !declaredElsewhere.has(name) &&
          !/^(sqlite_|json_|pragma_)|^dbstat$/.test(name)
        )
          dynamic.add(`dynamic ${posix.basename(file)} ${name}`);
      for (const table of tablesIn(holes.flat())) used.add(table);
      for (const index of place.holes) {
        const found = tablesIn(holes[index]);
        // A temp table, a table-valued function or a subquery is no table of the schema.
        const known = /^temp\.\w+$|\bjson_(each|tree)\b|^\s*\(?\s*SELECT\b/;
        if (found.size === 0 && !holes[index].some((part) => known.test(part)))
          dynamic.add(`dynamic ${posix.basename(file)} ${spans[index].expression.getText(tree).replace(/\s+/g, "")}`);
      }
      if (/\b(SELECT|INSERT|UPDATE|DELETE)\b/.test(raw)) refused.push(...place.refused.map((why) => `${at}: ${why}`));
      if (used.size === 0) return;

      // The superset reading.
      const read = new Map();
      const write = new Set();
      for (const match of text.matchAll(
        /\b(INSERT(?:\s+OR\s+\w+)?\s+INTO|REPLACE\s+INTO|DELETE\s+FROM|UPDATE(?:\s+OR\s+\w+)?)\s+(?:main\.)?(\w+)/g,
      ))
        if (tables.has(match[2])) write.add(match[2]);
      if (/\b(INSERT|UPDATE|DELETE|REPLACE)\b/.test(raw))
        for (const index of place.holes) {
          const lead = raw.slice(0, raw.indexOf(`\uE000${index}\uE000`));
          if (/\b(INTO|UPDATE|DELETE\s+FROM)\s*$/.test(lead)) for (const t of tablesIn(holes[index])) write.add(t);
        }
      const words = new Set(text.match(/[A-Za-z_]\w*/g));
      for (const table of used) read.set(table, new Set([...tables.get(table).keys()].filter((c) => words.has(c))));
      const star = new Set();
      // `SELECT *` out of a CTE or a subquery reads what that one selects, which is judged where it is written.
      for (const match of text.matchAll(/(?:\bSELECT(?:\s+DISTINCT)?|,)\s*\*(?!\s*[\d?(])/g)) {
        const [, from] = /\bFROM\s+(\(|\w+)/.exec(text.slice(match.index)) ?? [];
        if (from !== "(" && !commonTables.has(from)) for (const table of used) star.add(table);
      }
      for (const [, alias] of text.matchAll(/\b([A-Za-z_]\w*)\.\*/g)) {
        const named = new Set(whole.pairs.filter(([, a]) => a === alias).map(([name]) => tableOf(name)));
        for (const match of text.matchAll(new RegExp(`\\b(\\w+)\\s+(?:AS\\s+)?${alias}\\b`, "g")))
          if (tables.has(match[1])) named.add(match[1]);
        if (tables.has(alias)) named.add(alias);
        named.delete(undefined);
        for (const table of named.size > 0 ? named : used) star.add(table);
      }
      for (const table of star) read.set(table, new Set(tables.get(table).keys()));

      const truth = isText(node) ? authorize(db, node.text) : undefined;
      if (!truth) {
        statements.push({ file, line, compiled: false, read, write, star, open: [...whole.open] });
        return;
      }
      const real = { file, line, compiled: true, read: new Map(), write: new Set(), star: new Set(), open: [] };
      for (const [verb, table, column] of truth) {
        if (!tables.has(table)) continue;
        if (!used.has(table) || (verb === "read" && tables.get(table).has(column) && !read.get(table).has(column)))
          differences.push(`${at} ${verb} ${table}.${column}`);
        if (verb === "write") real.write.add(table);
        else {
          const columns = real.read.get(table) ?? new Set();
          if (column) columns.add(column);
          real.read.set(table, columns);
        }
      }
      for (const table of star) if (real.read.has(table)) real.star.add(table);
      statements.push(real);
    };
    visit(tree);
  }
  return { statements, dynamic, refused, differences: [...new Set(differences)] };
}

// ---------------------------------------------------------------- domains
function nameDomain(file) {
  const base = posix.basename(file, ".ts");
  let best;
  for (const [domain, words] of Object.entries(NAME_WORDS))
    for (const word of words) {
      const at = `-${base}`.search(new RegExp(`-${word}s?(ed)?(?=-|$)`));
      if (at >= 0 && (!best || at < best.at || (at === best.at && word.length > best.word.length)))
        best = { domain, at, word };
    }
  return best?.domain;
}
/**
 * category(f) = assembly ?? base ?? folder ?? name ?? the one domain whose tables f writes ?? the one category that
 * imports f (to a fixpoint) ?? "?". The base layer is the greatest set of files whose SQL names only platform tables
 * (and no dynamic one) and that import only each other.
 */
function classify(files, statements, dynamic) {
  const touched = new Map([...files.keys()].map((file) => [file, new Set()]));
  const written = new Map([...files.keys()].map((file) => [file, new Set()]));
  for (const statement of statements) {
    for (const table of [...statement.read.keys(), ...statement.write]) touched.get(statement.file).add(table);
    for (const table of statement.write) written.get(statement.file).add(table);
  }
  const hidden = new Set([...dynamic].map((key) => key.split(" ")[1]));
  const base = new Set(
    [...files.keys()].filter(
      (file) =>
        !ASSEMBLY.has(file) &&
        !hidden.has(posix.basename(file)) &&
        [...touched.get(file)].every((table) => tableDomain(table) === "platform"),
    ),
  );
  for (let changed = true; changed;) {
    changed = false;
    for (const file of base)
      if ([...files.get(file).loads.keys()].some((to) => !base.has(to))) changed = base.delete(file);
  }
  const category = new Map();
  const set = (file, value, rule) => category.set(file, { value, rule });
  for (const file of files.keys()) {
    const folder = file.split("/")[0];
    const owners = new Set([...written.get(file)].map(tableDomain).filter((d) => DOMAINS.includes(d)));
    if (ASSEMBLY.has(file)) set(file, "assembly", "assembly");
    else if (base.has(file)) set(file, "base", "base-layer");
    else if ([...DOMAINS, "app", "platform"].includes(folder)) set(file, folder, "folder");
    else if (nameDomain(file)) set(file, nameDomain(file), "name");
    else if (owners.size === 1) set(file, [...owners][0], "writes");
  }
  const users = new Map([...files.keys()].map((file) => [file, []]));
  for (const [from, { loads }] of files) for (const to of loads.keys()) users.get(to).push(from);
  for (let changed = true; changed;) {
    changed = false;
    for (const file of files.keys()) {
      if (category.has(file)) continue;
      const by = new Set(
        users
          .get(file)
          .filter((u) => !ASSEMBLY.has(u))
          .map((u) => category.get(u)?.value),
      );
      const [only] = by;
      if (by.size === 1 && only) {
        set(file, only, "only-user");
        changed = true;
      }
    }
  }
  for (const file of files.keys()) if (!category.has(file)) set(file, "?", "none");
  return { category, users };
}

const legal = (from, to, toFile) =>
  from === to ||
  from === "assembly" ||
  (RANK[to] < RANK[from] && (to === "base" || new RegExp(`^${to}/(queries|commands)\\b`).test(toFile)));

/** The services store.ts hands each other through callbacks: relations the import graph does not show. */
function wiring(files) {
  const store = files.get("store.ts");
  if (!store) return [];
  const { tree, imports } = store;
  const type = new Map();
  const methods = new Map();
  const builds = new Map();
  for (const node of tree.statements.filter(ts.isClassDeclaration))
    for (const member of node.members) {
      const name = member.name?.getText(tree);
      const imported = member.type && imports.get(member.type.getText(tree));
      if (ts.isPropertyDeclaration(member) && imported) type.set(name, imported[0]);
      if (ts.isMethodDeclaration(member) && member.body) methods.set(name, member);
      if (ts.isConstructorDeclaration(member))
        each(member.body, (inner) => {
          if (
            ts.isBinaryExpression(inner) &&
            ts.isPropertyAccessExpression(inner.left) &&
            inner.left.expression.kind === ts.SyntaxKind.ThisKeyword &&
            ts.isNewExpression(inner.right)
          )
            builds.set(inner.left.name.text, inner.right);
        });
    }
  const mine = (node) => {
    const names = [];
    each(node, (inner) => {
      if (ts.isPropertyAccessExpression(inner) && inner.expression.kind === ts.SyntaxKind.ThisKeyword)
        names.push(inner.name.text);
    });
    return names;
  };
  const links = [];
  for (const [field, node] of builds) {
    const queue = mine(node);
    const seen = new Set();
    while (queue.length > 0) {
      const name = queue.pop();
      if (seen.has(name)) continue;
      seen.add(name);
      if (!type.has(name)) queue.push(...(methods.has(name) ? mine(methods.get(name)) : []));
      else if (name !== field && type.has(field)) links.push([type.get(field), type.get(name)]);
    }
  }
  return links;
}

// ---------------------------------------------------------------- the measurement
/** @param {string} source the packages/storage/src to judge; `schema` from openSchema */
export function scan(source, schema) {
  const started = performance.now();
  const files = readSources(source);
  const names = new Map();
  for (const file of files.keys()) names.set(posix.basename(file), [...(names.get(posix.basename(file)) ?? []), file]);
  const duplicates = [...names.values()].filter((paths) => paths.length > 1);
  if (duplicates.length > 0)
    throw new Error(`Two files share a name, the ledger keys cannot tell them apart: ${duplicates}`);
  const { statements, dynamic, refused, differences } = statementsOf(files, schema);
  const { category, users } = classify(files, statements, dynamic);
  const of = (file) => category.get(file).value;
  const judged = (file) => of(file) !== "?";

  const keys = new Set(dynamic);
  const edges = [];
  for (const [from, { loads }] of files)
    for (const [to, typeOnly] of loads) {
      if (!judged(from) || !judged(to) || of(from) === of(to)) continue;
      const isLegal = legal(of(from), of(to), to);
      edges.push({ from, to, typeOnly, legal: isLegal, down: RANK[of(to)] < RANK[of(from)] });
      if (!isLegal) keys.add(`import ${posix.basename(from)} -> ${posix.basename(to)}`);
    }
  for (const [from, to] of wiring(files))
    if (judged(from) && judged(to) && !legal(of(from), of(to), to))
      keys.add(`wiring ${posix.basename(from)} -> ${posix.basename(to)}`);

  const reads = [];
  const exempt = new Map();
  const openReads = [];
  for (const statement of statements) {
    const reader = of(statement.file);
    const foreign = (table) => DOMAINS.includes(tableDomain(table)) && tableDomain(table) !== reader;
    if (!DOMAINS.includes(reader)) {
      const others = [...statement.read.keys(), ...statement.write].filter(foreign);
      if (others.length > 0) exempt.set(reader, (exempt.get(reader) ?? new Set()).add(posix.basename(statement.file)));
      continue;
    }
    const name = posix.basename(statement.file);
    const add = (table, column) => {
      keys.add(`sql ${name} read ${table}.${column}`);
      reads.push({ reader, owner: tableDomain(table), key: `sql ${name} read ${table}.${column}` });
    };
    for (const table of statement.write) if (foreign(table)) keys.add(`sql ${name} write ${table}`);
    for (const [table, columns] of statement.read) {
      if (!foreign(table)) continue;
      for (const column of columns) if (column !== "ROWID" && !schema.tables.get(table).get(column)) add(table, column);
      if (statement.star.has(table)) add(table, "*");
      // A hole the source cannot follow may name any column: the columns are not known.
      if (statement.open.length > 0) {
        add(table, "*");
        openReads.push(`${statement.file}:${statement.line} ${table} ${statement.open}`);
      }
    }
  }
  return {
    keys,
    files,
    category,
    users,
    edges,
    reads,
    exempt,
    openReads,
    statements,
    differences,
    refused,
    milliseconds: performance.now() - started,
  };
}
