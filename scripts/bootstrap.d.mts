export interface BootstrapDependencies {
  nodeVersion: string;
  pnpmVersion: () => string | undefined;
  requiredPnpm: string | undefined;
  interactive: boolean;
  /** The login service state (`UserServiceState`), or "not_installed" when it cannot be read. */
  serviceState: () => Promise<string>;
  log: (message: string) => void;
  error: (message: string) => void;
  ask: (question: string) => Promise<string>;
  runStep: (args: string[]) => number;
}
export interface BootstrapOptions {
  unknown: string[];
  yes: boolean;
  skipAgents: boolean;
  service: boolean;
  help: boolean;
}
export declare const MINIMUM_NODE: string;
export declare function isSupportedNode(version: string): boolean;
export declare function parseBootstrapArguments(argv: string[]): BootstrapOptions;
export declare function defaultBootstrapDependencies(): BootstrapDependencies;
export declare function runBootstrap(argv: string[], dependencies?: BootstrapDependencies): Promise<number>;
