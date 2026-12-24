export interface BootstrapDependencies {
  nodeVersion: string;
  /** engines.node from package.json. */
  requiredNode: string;
  pnpmVersion: () => string | undefined;
  requiredPnpm: string | undefined;
  interactive: boolean;
  /** The login service state (`UserServiceState`), or "not_installed" when it cannot be read. */
  serviceState: () => Promise<string>;
  log: (message: string) => void;
  error: (message: string) => void;
  ask: (question: string) => Promise<string>;
  runStep: (args: string[]) => number;
  language: "zh-TW" | "en-US";
}
export interface BootstrapOptions {
  unknown: string[];
  yes: boolean;
  skipAgents: boolean;
  service: boolean;
  help: boolean;
}
export declare function parseBootstrapArguments(argv: string[]): BootstrapOptions;
export declare function defaultBootstrapDependencies(): BootstrapDependencies;
export declare function runBootstrap(argv: string[], dependencies?: BootstrapDependencies): Promise<number>;
export declare const BOOTSTRAP_TEXT: Record<"zh-TW" | "en-US", Record<string, (...params: never[]) => string>>;
