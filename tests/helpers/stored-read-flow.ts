/*
 * Who takes an answer that no longer tells "nobody can read it" from "none", followed through the calls by their types:
 *
 *   closes(f)  f reads a stored text, or uses a function that tells three answers, and its own result does not tell
 *   open(f)    closes(f), or f takes from an open function, does not tell either, and its ruling leaves it to who asks
 *   taken(p)   the uses of open functions at place p: each such place decides, and takes a side, and so does each open
 *              function itself, if it takes none
 *   held(f)    the marks that f is given beside what can be read and its result leaves out: `unknown: true` and the two
 *              answers, by a parameter or a function it uses; for a yes or no also a record with its `unreadable`.
 *              Such an f is open as well, and held counts in taken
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
  readonly given: readonly ts.Type[];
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

/** The mark of an answer of which only a part is known: `unknown: true`, and of `TwoAnswers` the one that is possible. */
const isPartMark = (name: string, type: ts.Type): boolean =>
  name === "possible" ||
  (name === "unknown" &&
    (type.isUnion() ? type.types : [type]).some(({ flags }) => flags & ts.TypeFlags.BooleanLiteral));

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
      own.some((part) => UNREADABLE.test(part.name) || isPartMark(part.name, checker.getTypeOfSymbol(part))) ||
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

/** Whether a type holds such a mark, itself or in a part `depth` down: `names` by the property and what it may be. */
function holder(
  checker: ts.TypeChecker,
  isMark: (name: string, type: ts.Type) => boolean,
  depth: number,
): (type: ts.Type) => boolean {
  const holds = (type: ts.Type, deep: number): boolean => {
    if (type.isUnionOrIntersection()) return type.types.some((part) => holds(part, deep));
    if (!(type.flags & ts.TypeFlags.Object)) return false;
    if (type.getCallSignatures().some((signature) => deep > 0 && holds(signature.getReturnType(), deep - 1)))
      return true;
    const own = type
      .getProperties()
      .filter(({ valueDeclaration }) => valueDeclaration && !ts.isMethodSignature(valueDeclaration))
      .filter(({ valueDeclaration }) => valueDeclaration!.getSourceFile().fileName.includes("/packages/"));
    return own.some((part) => {
      const given = checker.getTypeOfSymbol(part);
      return isMark(part.name, given) || (deep > 0 && holds(given, deep - 1));
    });
  };
  return (type) => holds(type, depth);
}

function symbolAt(checker: ts.TypeChecker, node: ts.Identifier): ts.Symbol | undefined {
  const symbol = ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node);
  return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol;
}

const FUNCTIONS = new Set([
  ts.SyntaxKind.FunctionDeclaration,
  ts.SyntaxKind.MethodDeclaration,
  ts.SyntaxKind.GetAccessor,
  ts.SyntaxKind.ArrowFunction,
  ts.SyntaxKind.FunctionExpression,
]);

/** The name a function is declared under. */
function nameOf(node: ts.Node): ts.Identifier | undefined {
  if (!FUNCTIONS.has(node.kind)) return undefined;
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

interface Flow {
  /** What is known of each function. */
  readonly steps: Map<ts.Symbol, Step>;
  /** Each place with the functions and constants it uses. */
  readonly uses: Map<string, Map<ts.Symbol, number>>;
  /** The place each function and constant is. */
  readonly named: Map<ts.Symbol, string>;
}

const constantOf = (node: ts.Node): ts.Identifier | undefined =>
  ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) ? node.name : undefined;

/** The names anything here is declared or imported under: another identifier is no use, and its type is not asked for. */
function namesIn(trees: readonly ts.SourceFile[]): ReadonlySet<string> {
  const names = new Set<string>();
  for (const tree of trees)
    walkTree(tree, (node, owner) => {
      const name = constantOf(node) ?? nameOf(node) ?? (ts.isImportSpecifier(node) ? node.name : undefined);
      if (name && (ts.isImportSpecifier(node) ? node.propertyName : owner.endsWith(name.text))) names.add(name.text);
    });
  return names;
}

const flows = new WeakMap<ts.Program, Flow>();

/** Read once for a program. */
function flowOf(program: ts.Program): Flow {
  const flow = flows.get(program) ?? readFlow(program);
  flows.set(program, flow);
  return flow;
}

function readFlow(program: ts.Program): Flow {
  const checker = program.getTypeChecker();
  const steps = new Map<ts.Symbol, Step>();
  const uses = new Map<string, Map<ts.Symbol, number>>();
  const named = new Map<ts.Symbol, string>();
  const reading = new Set<string>();
  const trees = program.getSourceFiles().filter(({ fileName }) => fileName.includes(SOURCE));
  const names = namesIn(trees);
  for (const tree of trees) {
    const file = tree.fileName.slice(tree.fileName.indexOf(SOURCE) + SOURCE.length);
    walkTree(tree, (node, owner) => {
      const place = `${file} ${owner}`;
      const used = uses.get(place) ?? new Map<ts.Symbol, number>();
      uses.set(place, used);
      const name = nameOf(node);
      const symbol = name && symbolAt(checker, name);
      const signature = symbol && checker.getSignatureFromDeclaration(node as ts.SignatureDeclaration);
      if (signature) {
        const given = signature.getParameters().map((each) => checker.getTypeOfSymbol(each));
        steps.set(symbol, { place, symbol, result: signature.getReturnType(), given, uses: used, reads: false });
      }
      const own = constantOf(node) ?? name;
      const ownSymbol = own && place.endsWith(own.text) && symbolAt(checker, own);
      if (ownSymbol) named.set(ownSymbol, place);
      if (ts.isStringLiteral(node) && node.text === "unreadable") reading.add(place);
      if (!ts.isIdentifier(node) || isName(node)) return;
      if (READS.test(node.text) || (UNREADABLE.test(node.text) && !NOT_A_CELL.test(node.text))) reading.add(place);
      const at = names.has(node.text) ? symbolAt(checker, node) : undefined;
      if (at) used.set(at, (used.get(at) ?? 0) + 1);
    });
    if (NOT_A_CELL_FILES.test(tree.fileName))
      for (const place of uses.keys()) if (place.startsWith(file)) reading.delete(place);
  }
  for (const step of steps.values())
    step.reads =
      reading.has(step.place) ||
      [...step.uses.keys()].some((each) => isThreeAnswers(checker, steps.get(each)?.result ?? checker.getNeverType()));
  return { steps, uses, named };
}

/** The places that give or take such an answer. `leavesOpen` are those whose ruling says that whoever asks them decides. */
export function scanTaken(program: ts.Program, leavesOpen: ReadonlySet<string>): TakenPlace[] {
  const checker = program.getTypeChecker();
  const tells = teller(checker);
  const { steps, uses } = flowOf(program);
  const isSilent = ({ result }: Step) => (result.flags & (ts.TypeFlags.Void | ts.TypeFlags.Never)) !== 0;
  const isClosing = (step: Step) => !isSilent(step) && !step.place.endsWith("Sql") && !tells(step.result);
  const holdsPart = holder(checker, isPartMark, 1);
  const holdsRecord = holder(checker, (name) => name === "unreadable", 0);
  const isYesOrNo = (result: ts.Type) => (result.flags & ts.TypeFlags.Boolean) !== 0;
  /** What `held` counts, by the place of the function that gives it, its own for a parameter. */
  const held = ({ place, result, given, uses: used, symbol }: Step): string[] =>
    holdsPart(result)
      ? []
      : [
          ...given.filter((each) => holdsPart(each) || (isYesOrNo(result) && holdsRecord(each))).map(() => place),
          ...[...used].flatMap(([each, count]) => {
            const giver = each === symbol ? undefined : steps.get(each);
            return giver && holdsPart(giver.result) ? Array<string>(count).fill(giver.place) : [];
          }),
        ];
  const heldAt = new Map([...steps.values()].map((step) => [step.place, held(step)]));
  const isHeld = (step: Step) => !isSilent(step) && heldAt.get(step.place)!.length > 0;
  const open = new Map([...steps].filter(([, step]) => (step.reads && isClosing(step)) || isHeld(step)));
  const taken = (from: ReadonlyMap<ts.Symbol, number>, self?: ts.Symbol) =>
    [...from].filter(([used]) => used !== self && open.has(used));
  for (let before = -1; before !== open.size;) {
    before = open.size;
    for (const [symbol, step] of steps) if (leavesOpen.has(step.place) && isClosing(step)) open.set(symbol, step);
  }
  const ownSymbol = new Map([...steps].map(([symbol, { place }]) => [place, symbol]));
  const opens = new Set([...open.values()].map(({ place }) => place));
  return [...uses].flatMap(([place, used]) => {
    const found = taken(used, ownSymbol.get(place));
    const marks = heldAt.get(place) ?? [];
    if (found.length + marks.length === 0 && !opens.has(place)) return [];
    return {
      place,
      taken: found.reduce((sum, [, count]) => sum + count, marks.length),
      from: [...found.map(([each]) => open.get(each)!.place), ...new Set(marks)],
    };
  });
}

/** The places of the storage each place uses: functions, and constants such as a piece of SQL. */
export function scanUses(program: ts.Program): Map<string, Set<string>> {
  const { uses, named } = flowOf(program);
  return new Map(
    [...uses].map(([place, used]) => [
      place,
      new Set([...used.keys()].flatMap((each) => named.get(each) ?? []).filter((each) => each !== place)),
    ]),
  );
}
