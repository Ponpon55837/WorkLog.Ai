/* The storage package's sources with their types. */
import { join } from "node:path";
import ts from "typescript";
import { productSources } from "../../../../packages/storage/bench/lib/call-sites.mjs";
import { ROOT } from "./shared.mjs";

const STORAGE = join(ROOT, "packages/storage/src");

let read;
export function readSources() {
  if (read) return read;
  const { config } = ts.readConfigFile(join(ROOT, "packages/storage/tsconfig.json"), ts.sys.readFile);
  const { options } = ts.parseJsonConfigFileContent(config, ts.sys, join(ROOT, "packages/storage"));
  const files = productSources().filter((file) => file.startsWith(STORAGE));
  const program = ts.createProgram(files, { ...options, noEmit: true });
  read = {
    checker: program.getTypeChecker(),
    sources: new Map(files.map((file) => [file, program.getSourceFile(file)])),
  };
  return read;
}

/** What a name stands for, through imports. */
export function declarationIn(checker, node) {
  let symbol = checker.getSymbolAtLocation(node);
  if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol);
  return symbol?.valueDeclaration;
}
