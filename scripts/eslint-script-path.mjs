/**
 * ESLint rule `worklog/script-path`: the path of the running script (`process.argv[1]`) is not read. Comparing it with
 * `import.meta.url` is false behind a symlink (macOS /var), and the script then does nothing and exits 0. Whether a
 * file was started is answered by `isMainModule(import.meta)` or by a thin entry; see scripts/main-module.mjs.
 *
 * The rule is a whitelist, so a new spelling is refused until someone reads it. Of everything that can be done with
 * `process.argv`, only these are allowed: `argv[n]` and `argv.slice(n)` for a literal integer n >= 2 (the script path is
 * argv[1], so nothing from it on is read); `argv.length`; `argv.includes("literal")` (a flag lookup); and writing
 * `process.argv = ...`. Nothing that walks argv with a callback (`find`, `some`, `indexOf`, `filter`, `map`,
 * `forEach`, ...) is allowed: such a callback sees the script path, and comparing it by value is the bug. A flag is read
 * from `argv.slice(2)`. Of the rest of `process`: a property other than `argv`; `typeof process`; destructuring of
 * properties other than `argv`. `process` itself may be passed on (to a function, as a default value, as a property
 * value), except to `Object.*`, `Reflect.*` and `structuredClone`, which can copy any key. Anything else (an alias in a
 * variable, `Reflect.get`, a computed key, a namespace import, `require("node:process")`, `import("node:process")`) is
 * refused.
 *
 * `globalThis` and `global` are another way to say `process`, so they are read in one shape only: `globalThis.name` for a
 * name that is not `process` (or another global object), `typeof globalThis`, a destructuring of plain names other than
 * `process`, and `Object.defineProperty(globalThis, "literal", ...)`. An alias, a call argument, `Reflect.get`, a
 * computed key (other than a `Symbol`) are refused. A file that must read all of argv (the desktop app passes it whole to its flag parsers) is
 * listed in the closed table in eslint.config.js, with the reason, where the rule is turned off for that file alone.
 *
 * It is a lint, so it is a help and not a proof. Known gaps, by design: `process` handed on whole reaches code the rule does
 * not follow, in this file too (`function f(p) { return p.argv[1]; } f(process)`, a default parameter, a property value,
 * `Array.of(process)`, `Promise.resolve(process)`, `f.call(process)`); a script path read through a helper in another
 * file; a `createRequire` that loads `node:process` from a string built at run time. What guarantees that an entry runs
 * behind a symlink is its structure (a thin entry or isMainModule) and tests/scripts/entry-through-symlink.test.ts,
 * which starts the entries through one.
 */

const PROCESS_MODULE = /^(node:)?process$/;
/** Node's names for the global object: `process` is a property of each, so each is a way to say `process`. */
const NODE_GLOBAL_OBJECTS = new Set(["globalThis", "global"]);
const GLOBAL_OBJECTS = new Set([...NODE_GLOBAL_OBJECTS, "self", "window"]);
const MESSAGE =
  "Do not read the script path (process.argv[1], process.mainModule, globalThis.process, an alias of process): comparing it with import.meta.url is false behind a symlink. Use isMainModule(import.meta) from scripts/main-module.mjs, or make the file a thin entry that calls its process function unconditionally. The allowed spellings are listed in scripts/eslint-script-path.mjs.";
const FORBIDDEN_PROPERTIES = new Set(["argv", "mainModule", "getBuiltinModule", "binding"]);

/** The property a MemberExpression names when that is known without running anything, else undefined. */
function propertyName(member) {
  const property = member.property;
  if (!member.computed) return property.type === "Identifier" ? property.name : undefined;
  if (property.type === "Literal") return String(property.value);
  if (property.type === "TemplateLiteral" && property.expressions.length === 0) return property.quasis[0].value.cooked;
  return undefined;
}

function isProcessModule(node) {
  return node?.type === "Literal" && typeof node.value === "string" && PROCESS_MODULE.test(node.value);
}

function isIntegerLiteralAtLeast(node, minimum) {
  return node?.type === "Literal" && Number.isInteger(node.value) && node.value >= minimum;
}

const TYPE_WRAPPERS = new Set(["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression", "TSTypeAssertion"]);

/** `(process as { noAsar?: boolean }).noAsar`: the cast changes the type, not the value. */
function withoutTypeWrappers(node) {
  let current = node;
  while (TYPE_WRAPPERS.has(current.parent.type)) current = current.parent;
  return current;
}

/**
 * `process` handed on whole: an argument, a default value or a property value. The callee decides what it does with it,
 * and a lint cannot follow it, so the exceptions are the calls that copy or read any key: `Object.*` and `Reflect.*`
 * (except `defineProperty` and `getOwnPropertyDescriptor` of a literal key that is not forbidden) and `structuredClone`.
 */
function isPassedOn(node) {
  const parent = node.parent;
  if (parent.type === "AssignmentPattern" && parent.right === node) return true;
  if (parent.type === "Property" && parent.value === node) return parent.parent.type === "ObjectExpression";
  if (parent.type !== "CallExpression" || !parent.arguments.includes(node)) return false;
  const callee = parent.callee;
  if (callee.type === "Identifier") return callee.name !== "structuredClone";
  const owner = callee.type === "MemberExpression" ? callee.object : undefined;
  if (owner?.type !== "Identifier" || (owner.name !== "Object" && owner.name !== "Reflect")) return true;
  return isKeyedHelperCall(parent, node, (key) => !FORBIDDEN_PROPERTIES.has(key));
}

/**
 * `Object.defineProperty(target, "key", ...)` and `Object.getOwnPropertyDescriptor(target, "key")` (also on `Reflect`)
 * with `node` as the target and a literal key that `allowedKey` accepts: the call touches that one key and nothing else.
 */
function isKeyedHelperCall(call, node, allowedKey) {
  const key = call.arguments[1];
  const owner = call.callee.type === "MemberExpression" ? call.callee.object : undefined;
  return (
    owner?.type === "Identifier" &&
    (owner.name === "Object" || owner.name === "Reflect") &&
    ["defineProperty", "getOwnPropertyDescriptor"].includes(propertyName(call.callee) ?? "") &&
    call.arguments[0] === node &&
    key?.type === "Literal" &&
    allowedKey(String(key.value))
  );
}

/** `const { platform, env } = process`: plain property names, none of them forbidden, no rest element. */
function isPlainAllowedProperty(property) {
  return (
    property.type === "Property" &&
    !property.computed &&
    property.key.type === "Identifier" &&
    !FORBIDDEN_PROPERTIES.has(property.key.name)
  );
}

/** A name of the global object that is neither `process` nor another way to reach the global object. */
function isOrdinaryGlobalName(name) {
  return name !== "process" && !GLOBAL_OBJECTS.has(name);
}

/** `const { setTimeout } = globalThis`: plain names, none of them `process`, no rest element. */
function isPlainGlobalProperty(property) {
  return (
    property.type === "Property" &&
    !property.computed &&
    property.key.type === "Identifier" &&
    isOrdinaryGlobalName(property.key.name)
  );
}

/** `process.argv` used in one of the whitelisted shapes. */
function isAllowedArgvUse(argv) {
  const parent = argv.parent;
  if (parent.type === "AssignmentExpression" && parent.left === argv && parent.operator === "=") return true;
  if (parent.type !== "MemberExpression" || parent.object !== argv) return false;
  if (parent.computed) return isIntegerLiteralAtLeast(parent.property, 2);
  const name = parent.property.type === "Identifier" ? parent.property.name : undefined;
  if (name === "length") return true;
  const call = parent.parent;
  if (call.type !== "CallExpression" || call.callee !== parent) return false;
  const [first] = call.arguments;
  if (name === "slice") return isIntegerLiteralAtLeast(first, 2);
  if (name === "includes")
    return call.arguments.length === 1 && first.type === "Literal" && typeof first.value === "string";
  return false;
}

export const scriptPathRule = {
  meta: { type: "problem", schema: [], messages: { read: MESSAGE } },
  create(context) {
    const report = (node) => context.report({ node, messageId: "read" });

    /** One reference to a value that is `process`: the global, or the default export of node:process. */
    function checkProcessReference(reference) {
      const identifier = withoutTypeWrappers(reference);
      const parent = identifier.parent;
      if (parent.type === "MemberExpression" && parent.object === identifier) {
        const name = propertyName(parent);
        if (name === undefined || (FORBIDDEN_PROPERTIES.has(name) && !(name === "argv" && isAllowedArgvUse(parent))))
          report(parent);
        return;
      }
      if (parent.type === "UnaryExpression" && parent.operator === "typeof") return;
      if (parent.type === "TSTypeQuery") return;
      if (parent.type === "VariableDeclarator" && parent.init === identifier && parent.id.type === "ObjectPattern") {
        if (!parent.id.properties.every(isPlainAllowedProperty)) report(identifier);
        return;
      }
      if (isPassedOn(identifier)) return;
      report(identifier);
    }

    /** A reference to the namespace of node:process: every member of it, `default` included, is `process`. */
    function checkNamespaceReference(identifier) {
      const parent = identifier.parent;
      if (parent.type !== "MemberExpression" || parent.object !== identifier) return report(identifier);
      const name = propertyName(parent);
      if (name === undefined || name === "default" || FORBIDDEN_PROPERTIES.has(name)) report(parent);
    }

    /** `Symbol.for("x")` or `Symbol("x")`. */
    function isSymbolCall(node) {
      if (node?.type !== "CallExpression") return false;
      const { callee } = node;
      return (
        (callee.type === "Identifier" && callee.name === "Symbol") ||
        (callee.type === "MemberExpression" && callee.object.type === "Identifier" && callee.object.name === "Symbol")
      );
    }

    /** A computed key that is a Symbol call, or an identifier that is a `const` initialised with one. */
    function isSymbolKey(node) {
      if (isSymbolCall(node)) return true;
      if (node.type !== "Identifier") return false;
      for (let scope = context.sourceCode.getScope(node); scope; scope = scope.upper) {
        const definition = scope.set.get(node.name)?.defs[0];
        if (definition)
          return (
            definition.type === "Variable" && definition.parent.kind === "const" && isSymbolCall(definition.node.init)
          );
      }
      return false;
    }

    /**
     * `globalThis.process`, `global["process"]`, `globalThis[name]`, an alias, an argument: the global object is another
     * way to say `process`. A Node global object is read in the few shapes of the header; `window` and `self` only
     * through `.process` and a computed key (a browser has no process, and they are passed on everywhere).
     */
    function checkGlobalObject(reference, globalName) {
      const identifier = withoutTypeWrappers(reference);
      const parent = identifier.parent;
      if (parent.type === "MemberExpression" && parent.object === identifier) {
        const name = propertyName(parent);
        if (name === undefined) {
          // A Symbol is no string, so it is never `process`: `globalThis[STATE]` for `const STATE = Symbol.for("...")`.
          if (!isSymbolKey(parent.property)) report(parent);
        } else if (name === "process") report(parent);
        else if (GLOBAL_OBJECTS.has(name)) checkGlobalObject(parent, name);
        return;
      }
      if (!NODE_GLOBAL_OBJECTS.has(globalName)) return;
      if (parent.type === "UnaryExpression" && parent.operator === "typeof") return;
      if (parent.type === "TSTypeQuery") return;
      if (parent.type === "VariableDeclarator" && parent.init === identifier && parent.id.type === "ObjectPattern") {
        if (!parent.id.properties.every(isPlainGlobalProperty)) report(identifier);
        return;
      }
      if (parent.type === "CallExpression" && isKeyedHelperCall(parent, identifier, isOrdinaryGlobalName)) return;
      report(identifier);
    }

    function checkReference(reference) {
      const { identifier, resolved } = reference;
      if (resolved === null || resolved.defs.length === 0) {
        if (identifier.name === "process") checkProcessReference(identifier);
        else if (GLOBAL_OBJECTS.has(identifier.name)) checkGlobalObject(identifier, identifier.name);
        return;
      }
      const definition = resolved.defs[0];
      if (definition.type !== "ImportBinding" || !PROCESS_MODULE.test(definition.parent.source.value)) return;
      if (definition.node.type === "ImportNamespaceSpecifier") checkNamespaceReference(identifier);
      else if (definition.node.type === "ImportDefaultSpecifier") checkProcessReference(identifier);
    }

    return {
      "Program:exit"() {
        for (const scope of context.sourceCode.scopeManager.scopes) scope.references.forEach(checkReference);
      },
      ImportSpecifier(node) {
        const source = node.parent.source.value;
        const imported = node.imported.name ?? node.imported.value;
        if (PROCESS_MODULE.test(source) && (FORBIDDEN_PROPERTIES.has(imported) || imported === "default")) report(node);
      },
      ImportExpression(node) {
        if (isProcessModule(node.source)) report(node);
      },
      CallExpression(node) {
        // require("node:process"), and createRequire(import.meta.url)("process") through the call that is the callee.
        if (isProcessModule(node.arguments[0])) report(node);
      },
    };
  },
};

export default { rules: { "script-path": scriptPathRule } };
