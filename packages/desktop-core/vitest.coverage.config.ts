import { fileURLToPath } from "node:url";
import { defineConfig, mergeConfig } from "vitest/config";
import base from "./vitest.config.ts";
// The tests, setup files and limits are those of vitest.config.ts; this file only adds coverage (#702).

const sharedSource = (file: string): string => fileURLToPath(new URL(`../shared/src/${file}.ts`, import.meta.url));

export default mergeConfig(
  base,
  defineConfig({
    resolve: {
      alias: {
        "@work-intelligence/shared/database-location": sharedSource("database-location"),
        "@work-intelligence/shared/database-path": sharedSource("database-path"),
        "@work-intelligence/shared/sqlite-side-files": sharedSource("sqlite-side-files"),
        "@work-intelligence/shared/file-identity": sharedSource("file-identity"),
        "@work-intelligence/shared/language-error": sharedSource("language-error"),
        "@work-intelligence/shared/backup-name": sharedSource("backup-name"),
        "@work-intelligence/shared/instance-proof": sharedSource("instance-proof"),
        "@work-intelligence/shared/loopback-port": sharedSource("loopback-port"),
        "@work-intelligence/shared/mcp-contract-fingerprint": sharedSource("mcp-contract-fingerprint"),
        "@work-intelligence/shared/port-failure": sharedSource("port-failure"),
        "@work-intelligence/shared/windows-system-tool": sharedSource("windows-system-tool"),
        "@work-intelligence/schema/git-facts": fileURLToPath(new URL("../schema/src/git-facts.ts", import.meta.url)),
        "@work-intelligence/schema": fileURLToPath(new URL("../schema/src/index.ts", import.meta.url)),
      },
    },
    test: {
      env: { TZ: "UTC" },
      coverage: {
        enabled: true,
        reportOnFailure: true,
        provider: "v8",
        reporter: ["text", "json-summary"],
        include: ["packages/desktop-core/src/**/*.ts"],
        // launcher-entry.ts only wires process globals into runLauncher and is bundled as launcher.mjs;
        // the behavior it calls is covered through runLauncher with an injected host.
        exclude: ["tests/desktop-core/**/*.test.ts", "packages/desktop-core/src/runtime/launcher-entry.ts"],
        thresholds: {
          statements: 90,
          branches: 80,
          functions: 100,
          lines: 90,
        },
      },
    },
  }),
);
