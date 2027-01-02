/*
 * Who takes an answer that no longer tells "nobody can read it" from "none", followed through the calls by their types:
 *
 *   closes(f)  f reads a stored text, or uses a function that tells three answers, and its own result does not tell
 *   open(f)    closes(f), or f takes from an open function, does not tell either, and its ruling leaves it to who asks
 *   taken(p)   the uses of open functions at place p: each such place decides, and takes a side, and so does each open
 *              function itself, if it takes none
 *
 * So a function that answers `[]`, `false` or `undefined` for a text nobody can read has every caller on the list, and
 * one that only hands such an answer on puts its own callers there. No name is listed by hand.
 */
import ts from "typescript";
import { walkTree } from "./stored-read-scan.js";

const SOURCE = "packages/storage/src/";
const UNREADABLE = /unreadable/iu;
const READS = /^(?:decode|withoutWord|readChangedFiles|parseStoredSections)$/u;
/** Of the same word, but about the rows of a projection or the file of a database, not about a stored text. */
const NOT_A_CELL = /^unreadableReason$/u;
const NOT_A_CELL_FILES = /\/(?:backup|restore-keys|database-maintenance)\.ts$/u;
/** How deep a mark may stand in a result and still be told by it. */
const DEPTH = 4;

interface Step {
  readonly place: string;
  readonly symbol: ts.Symbol;
  readonly result: ts.Type;
  readonly uses: Map<ts.Symbol, number>;
  reads: boolean;
}

export interface TakenPlace {
  readonly place: string;
  readonly taken: number;
  readonly from: readonly string[];
}

/** Whether a type has the three answers themselves: the word "unreadable", or an object whose `kind` may be it. */
function isThreeAnswers(checker: ts.TypeChecker, type: ts.Type): boolean {
  if (type.isStringLiteral()) return type.value === "unreadable";
  if (type.isUnion()) return type.types.some((part) => isThreeAnswers(checker, part));
  const kind = type.flags & ts.TypeFlags.Object ? type.getProperty("kind") : undefined;
  return kind !== undefined && isThreeAnswers(checker, checker.getTypeOfSymbol(kind));
}

/** Whether a result tells what nobody can read: the word or a mark in it, in the code of this repository. */
function teller(checker: ts.TypeChecker): (type: ts.Type) => boolean {
  const known = new Map<ts.Type, boolean>();
  const isOurs = ({ valueDeclaration }: ts.Symbol) =>
    valueDeclaration !== undefined && !valueDeclaration.getSourceFile().fileName.includes("/node_modules/");
  const look = (type: ts.Type, tells: (part: ts.Type, depth: number) => boolean, depth: number): boolean => {
    if (type.isStringLiteral()) return UNREADABLE.test(type.value);
    if (type.isUnionOrIntersection()) return type.types.some((part) => tells(part, depth));
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    const given = (type as ts.ObjectType).objectFlags & ts.ObjectFlags.Reference;
    const parts = [
      ...type.getCallSignatures().map((signature) => signature.getReturnType()),
      ...(type.aliasTypeArguments ?? []),
      ...(given ? checker.getTypeArguments(type as ts.TypeReference) : []),
    ];
    const own = type.getProperties().filter(isOurs);
    return (
      own.some(({ name }) => UNREADABLE.test(name)) ||
      [...parts, ...own.map((part) => checker.getTypeOfSymbol(part))].some((part) => tells(part, depth + 1))
    );
  };
  const tells = (type: ts.Type, depth = 0): boolean => {
    if (depth > DEPTH) return false;
    const found = known.get(type);
    if (found !== undefined) return found;
    known.set(type, false);
    const answer = look(type, tells, depth);
    known.set(type, answer);
    return answer;
  };
  return tells;
}

function symbolAt(checker: ts.TypeChecker, node: ts.Identifier): ts.Symbol | undefined {
  const symbol = ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

/** The name a function is declared under. */
function nameOf(node: ts.Node): ts.Identifier | undefined {
  const isDeclared =
    ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node);
  const name = isDeclared
    ? node.name
    : (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isVariableDeclaration(node.parent)
      ? node.parent.name
      : undefined;
  return name && ts.isIdentifier(name) ? name : undefined;
}

const isName = (node: ts.Identifier): boolean => {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) || ts.isShorthandPropertyAssignment(parent)) return false;
  return ts.getNameOfDeclaration(parent as ts.Declaration) === node || ts.isImportSpecifier(parent);
};

/** Each place of the storage with the functions it uses, and what is known of it where it is a function itself. */
function stepsOf(
  program: ts.Program,
  visit?: (node: ts.Node, place: string) => void,
): { steps: Map<ts.Symbol, Step>; uses: Map<string, Map<ts.Symbol, number>> } {
  const checker = program.getTypeChecker();
  const steps = new Map<ts.Symbol, Step>();
  const uses = new Map<string, Map<ts.Symbol, number>>();
  const reading = new Set<string>();
  for (const tree of program.getSourceFiles().filter(({ fileName }) => fileName.includes(SOURCE))) {
    const file = tree.fileName.slice(tree.fileName.indexOf(SOURCE) + SOURCE.length);
    walkTree(tree, (node, owner) => {
      const place = `${file} ${owner}`;
      const used = uses.get(place) ?? new Map<ts.Symbol, number>();
      uses.set(place, used);
      visit?.(node, place);
      const name = nameOf(node);
      const symbol = name && symbolAt(checker, name);
      const signature = symbol && checker.getSignatureFromDeclaration(node as ts.SignatureDeclaration);
      if (signature) steps.set(symbol, { place, symbol, result: signature.getReturnType(), uses: used, reads: false });
      if (ts.isStringLiteral(node) && node.text === "unreadable") reading.add(place);
      if (!ts.isIdentifier(node) || isName(node)) return;
      if (READS.test(node.text) || (UNREADABLE.test(node.text) && !NOT_A_CELL.test(node.text))) reading.add(place);
      const at = symbolAt(checker, node);
      if (at) used.set(at, (used.get(at) ?? 0) + 1);
    });
    if (NOT_A_CELL_FILES.test(tree.fileName))
      for (const place of uses.keys()) if (place.startsWith(file)) reading.delete(place);
  }
  for (const step of steps.values())
    step.reads =
      reading.has(step.place) ||
      [...step.uses.keys()].some((each) => isThreeAnswers(checker, steps.get(each)?.result ?? checker.getNeverType()));
  return { steps, uses };
}

/** The places that give or take such an answer. `leavesOpen` are those whose ruling says that whoever asks them decides. */
export function scanTaken(program: ts.Program, leavesOpen: ReadonlySet<string>): TakenPlace[] {
  const checker = program.getTypeChecker();
  const tells = teller(checker);
  const { steps, uses } = stepsOf(program);
  const isClosing = ({ place, result }: Step) =>
    !(result.flags & (ts.TypeFlags.Void | ts.TypeFlags.Never)) && !place.endsWith("Sql") && !tells(result);
  const open = new Map([...steps].filter(([, step]) => step.reads && isClosing(step)));
  const taken = (from: ReadonlyMap<ts.Symbol, number>, self?: ts.Symbol) =>
    [...from].filter(([used]) => used !== self && open.has(used));
  for (let before = -1; before !== open.size;) {
    before = open.size;
    for (const [symbol, step] of steps)
      if (leavesOpen.has(step.place) && isClosing(step) && taken(step.uses, symbol).length > 0) open.set(symbol, step);
  }
  const ownSymbol = new Map([...steps].map(([symbol, { place }]) => [place, symbol]));
  const opens = new Set([...open.values()].map(({ place }) => place));
  return [...uses].flatMap(([place, used]) => {
    const found = taken(used, ownSymbol.get(place));
    if (found.length === 0 && !opens.has(place)) return [];
    return {
      place,
      taken: found.reduce((sum, [, count]) => sum + count, 0),
      from: found.map(([each]) => open.get(each)!.place),
    };
  });
}

/** The places of the storage each place uses: functions, and constants such as a piece of SQL. */
export function scanUses(program: ts.Program): Map<string, Set<string>> {
  const checker = program.getTypeChecker();
  const named = new Map<ts.Symbol, string>();
  const { uses } = stepsOf(program, (node, place) => {
    const name = ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) ? node.name : nameOf(node);
    const symbol = name && place.endsWith(name.text) && symbolAt(checker, name);
    if (symbol) named.set(symbol, place);
  });
  return new Map(
    [...uses].map(([place, used]) => [
      place,
      new Set([...used.keys()].flatMap((each) => named.get(each) ?? []).filter((each) => each !== place)),
    ]),
  );
}
