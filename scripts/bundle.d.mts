import type { BuildOptions } from "esbuild";

/** The esbuild options the standalone package is built with. */
export declare const bundleOptions: BuildOptions;
export declare function bundleGroups(entries: readonly string[]): string[][];
export declare const AGENT_RESOURCES: readonly string[];
