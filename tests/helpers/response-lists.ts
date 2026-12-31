import { readdirSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

/** A list of records somewhere in an answer, named by where its type is declared (`KnowledgeForkResult.rules`). */
export interface ResponseLists {
  /** Every list, and whether each type that carries it says how many there are or how to read on. */
  lists: Map<string, boolean>;
  /** Every property met on the way, lists included: what a named list may point at as its count. */
  properties: Set<string>;
}

/** Said beside a list, these speak for the list alone only when it is `items` or the one list of records there. */
const SAYS_THE_REST = new Set(["total", "completeness", "pageInfo", "nextCursor"]);
const COUNT_SUFFIXES = ["Total", "Omitted", "OmittedCount"];

const partsOf = (type: ts.Type): readonly ts.Type[] => (type.isUnion() ? type.types : [type]);

/** Interface, alias and property names around a declaration, outermost first; nothing for a mapped type's property. */
function declaredName(property: ts.Symbol): string | undefined {
  const names = [property.name];
  for (let node = property.declarations?.[0]?.parent; node && !ts.isSourceFile(node); node = node.parent) {
    if (ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return [node.name.text, ...names].join(".");
    if (ts.isPropertySignature(node)) names.unshift(node.name.getText());
  }
  return undefined;
}

/**
 * The lists of records in the answers of `storeClass` (its public methods) and in the types `answers` names, read from
 * the types: each distinct type once, so O(types reached × properties).
 */
export function responseLists(program: ts.Program, storeFile: string, storeClass: string, answers: string[] = []) {
  const checker = program.getTypeChecker();
  const source = program.getSourceFile(storeFile);
  if (!source) throw new Error(`Not in the program: ${storeFile}`);
  const found: ResponseLists = { lists: new Map(), properties: new Set() };
  const seen = new Set<ts.Type>();
  const typeOf = (property: ts.Symbol) =>
    checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(property, source));
  const isRecord = (type: ts.Type): boolean =>
    partsOf(type).some((part) => (part.flags & (ts.TypeFlags.Object | ts.TypeFlags.Intersection)) !== 0);
  const listsRecords = (type: ts.Type): boolean =>
    partsOf(type).some(
      (part) => checker.isArrayType(part) && checker.getTypeArguments(part as ts.TypeReference).some(isRecord),
    );

  function readProperties(type: ts.Type, path: string): void {
    const properties = checker.getPropertiesOfType(type);
    const names = new Set(properties.map(({ name }) => name));
    const lists = properties.filter((property) => listsRecords(typeOf(property))).map(({ name }) => name);
    const saysTheRest = [...names].some((name) => SAYS_THE_REST.has(name));
    for (const property of properties) {
      const name = declaredName(property) ?? `${path}.${property.name}`;
      found.properties.add(name);
      if (lists.includes(property.name)) {
        const counted =
          (saysTheRest && (property.name === "items" || lists.length === 1)) ||
          COUNT_SUFFIXES.some((suffix) => names.has(property.name + suffix));
        found.lists.set(name, counted && (found.lists.get(name) ?? true));
      }
      visit(typeOf(property), name);
    }
  }
  function visit(type: ts.Type, path: string): void {
    if (seen.has(type)) return;
    seen.add(type);
    if (type.isUnion()) for (const part of type.types) visit(part, path);
    else if (checker.isArrayType(type) || checker.isTupleType(type))
      for (const item of checker.getTypeArguments(type as ts.TypeReference)) visit(item, `${path}[]`);
    else if (isRecord(type) && type.getCallSignatures().length === 0) readProperties(type, path);
  }

  const store = source.statements.find((node) => ts.isClassDeclaration(node) && node.name?.text === storeClass);
  if (!store) throw new Error(`No class ${storeClass} in ${storeFile}`);
  for (const method of checker.getPropertiesOfType(checker.getTypeAtLocation(store))) {
    const hidden = ts.ModifierFlags.Private | ts.ModifierFlags.Protected;
    if (method.declarations?.some((node) => ts.getCombinedModifierFlags(node) & hidden)) continue;
    for (const signature of checker.getTypeOfSymbolAtLocation(method, source).getCallSignatures()) {
      const answer = signature.getReturnType();
      if (listsRecords(answer)) found.lists.set(`${storeClass}.${method.name}`, false);
      visit(answer, `${storeClass}.${method.name}`);
    }
  }
  const exported = program.getSourceFiles().flatMap((file) => {
    const module = answers.length > 0 && !file.isDeclarationFile ? checker.getSymbolAtLocation(file) : undefined;
    return module ? checker.getExportsOfModule(module) : [];
  });
  for (const name of answers) {
    const answer = exported.find((symbol) => symbol.name === name);
    if (!answer) throw new Error(`No exported type ${name}`);
    const real = answer.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(answer) : answer;
    visit(checker.getDeclaredTypeOfSymbol(real), name);
  }
  return found;
}

/** The program of a package with its options, the workspace packages read from source, so no build has to come first. */
export function packageProgram(repositoryRoot: string, packageDirectory: string): ts.Program {
  const file = join(repositoryRoot, packageDirectory, "tsconfig.json");
  const config = ts.getParsedCommandLineOfConfigFile(
    file,
    { noEmit: true },
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: (problem) => {
        throw new Error(ts.flattenDiagnosticMessageText(problem.messageText, "\n"));
      },
    },
  );
  if (!config) throw new Error(`Cannot read ${file}`);
  const packages = join(repositoryRoot, "packages");
  const paths = Object.fromEntries(
    readdirSync(packages).flatMap((name) => [
      [`@work-intelligence/${name}`, [join(packages, name, "src/index.ts")]],
      [`@work-intelligence/${name}/*`, [join(packages, name, "src/*.ts")]],
    ]),
  );
  return ts.createProgram(config.fileNames, { ...config.options, rootDir: undefined, paths });
}
