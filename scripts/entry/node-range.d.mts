import type { DisplayLanguage } from "./display-language.mjs";

export { processLanguage, type DisplayLanguage } from "./display-language.mjs";

export declare const UNSUPPORTED_NODE_EXIT_CODE: 78;
export declare function satisfiesNodeRange(range: string, version: string): boolean;
export declare function unsupportedNodeMessage(
  range: string | undefined,
  version: string,
  language: DisplayLanguage,
): string | undefined;
interface GateOptions {
  version?: string;
  write?: (text: string) => void;
  exit?: (code: number) => void;
}
export declare function exitUnlessSupportedNode(range: string | undefined, options?: GateOptions): void;
export declare function readEnginesNode(packageUrl: URL | string): string | undefined;
export declare function gateEntry(entryUrl: string | URL, options?: GateOptions): void;
export declare function gateScriptEntry(
  scriptUrl: string | URL,
  packageJsonRelativePath?: string,
  options?: GateOptions,
): void;
export declare function hookResponseForUnsupportedNode(
  range: string | undefined,
  raw: string,
  version: string,
  language: DisplayLanguage,
): { supported: true } | { supported: false; response: string | null };
export declare function gateHookEntry(
  entryUrl: string | URL,
  options?: {
    version?: string;
    readInput?: () => string;
    write?: (text: string) => void;
    exit?: (code: number) => void;
  },
): void;
