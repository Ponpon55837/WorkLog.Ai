export interface Control {
  id: string;
  line: number;
  keys: string[];
  testIds: string[];
}
export interface Written {
  strings: string[];
  patterns: RegExp[];
}
export declare function controlsOf(path: string, source: string, isKey: (text: string) => boolean): Control[];
export declare function writtenIn(source: string): Written;
export declare function testedBy(
  written: readonly Written[],
  catalogs: readonly Record<string, string>[],
): (control: Pick<Control, "keys" | "testIds">) => boolean;
export declare function against(
  known: ReadonlySet<string>,
  untested: readonly Control[],
): { fresh: Control[]; gone: string[] };
