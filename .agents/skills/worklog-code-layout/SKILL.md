---
name: worklog-code-layout
description: Fixed placement order for code in every Work Intelligence file type — Vue <script setup> sections (imports, types, macros, stores/composables, state, computed, functions, watchers, lifecycle, defineExpose), Pinia setup stores, composables, backend TypeScript modules and classes, and tests — plus the declare-before-use rule and the comment rule. Use when writing, moving, or reviewing code in apps/ or packages/ so every file reads in the same order. The Vue <script setup> order and declare-before-use are checked by pnpm lint; the other orders are conventions.
---

# Work Intelligence code layout

Every file of the same kind puts the same things in the same place, so a reader (human or Agent) knows where to look without reading the whole file. For anything not listed here, follow the neighboring files.

What is checked: `pnpm lint` runs ESLint `@typescript-eslint/no-use-before-define` and `vue/define-macros-order`, plus `scripts/sfc-layout.mjs` for the `<script setup>` section order. The orders in §3 to §6 (Pinia stores, composables, backend modules, tests) have no automatic check.

## 1. The two rules behind every layout

1. **Declare before use.** A `const`/`let` must be declared above every line that reads it, including lines inside callbacks, because using it earlier throws at runtime (temporal dead zone). The usual case is an `immediate: true` watcher that reads a `computed` declared below it. `function` declarations are hoisted, so they may sit below the code that calls them.
2. **Group by kind, in dependency order.** Things that others depend on come first: types before values, inputs (props, stores) before derived values, derived values before the functions that use them, and side-effect wiring (watchers, lifecycle) last.

## 2. Vue `<script setup>`

The single source of truth for the order is `SECTIONS` in `scripts/sfc-layout.mjs`: imports, types, macros (then module constants), stores and composables that only return values, state (then composables that take this component's state, right after the state they use), computed (in dependency order), functions, watchers, lifecycle (in the order Vue calls them), `defineExpose`. Then `<template>`, then `<style scoped>`.

`node scripts/sfc-layout.mjs --fix <files>` reorders a file that breaks the order. If a reorder would read a `const` before its declaration, `no-use-before-define` fails and you place that statement by hand.

## 3. Pinia setup stores (`apps/web/src/stores/*.ts`)

Inside `defineStore("name", () => { … })`: other stores and `useQueryCache()`, state, queries (keys from `query-keys.ts` that include every parameter the query reads), computed, mutations with their invalidations, actions, watchers, then `return { … }` as state, computed, actions. Module-level helpers go above `defineStore`.

## 4. Composables (`apps/web/src/composables/*.ts`)

Imports and types, module constants and pure helpers, then `useXxx(options)`: state, computed, functions, watchers, lifecycle cleanup, `return`.

Composables do not keep module-level reactive state. Dialog and form state that several components share (an open editor, its form, saving and error flags) lives in a Pinia setup store with a `$reset()` that returns it to closed and empty (`stores/knowledge-editor.ts`, `record-void.ts`, `confirm.ts`, `toasts.ts`, …); the composable reads it with `storeToRefs(useXxxStore())` and keeps the workflow functions. State used by one component stays in that component. Allowed module-level exceptions: a lazily created singleton with no reactivity (`useApi`), a non-reactive batching buffer (`useRouteQuery`), the API connection flag (`useApiConnection`), which the fetch transport updates from callbacks that may run without an active Pinia, and the interface locale (`src/i18n`), which pure utils and module-level label maps read outside any component.

## 5. Backend TypeScript modules (`packages/*`, `apps/server`, `apps/mcp`)

File order: imports (Node built-ins, third party, `@work-intelligence/*`, relative), exported types, internal types, constants, private helpers, exported functions, exported classes, entry point (`main()` and the `import.meta.url` guard) last.

Class order: static members, fields, `constructor`, public methods grouped by feature in the order callers use them (read, write, delete), then private methods.

Keep one exported concept per module; when a file mixes two services, split it (see `worklog-backend` §1).

## 6. Tests (`tests/<package>/*.test.ts`)

Imports, fixtures and constants (fictional data only), helper functions, `beforeEach`/`afterEach`, then one `describe` per behavior with `it` cases from the main path to edge cases and failures.

## 7. Comments

Every Agent that reads a file reads its comments too, so comments cost context. Background and design reasons belong in `docs/`, release notes and Knowledge pages, where `work_recall` finds them.

- Write no comment by default. Names, types and test names carry the meaning.
- Keep one only where removing it would likely make the next reader break the code: a platform or third-party quirk, an external contract value, an ordering, security or concurrency invariant, or a deliberate trade-off that looks like a bug. One or two lines, in English, saying why.
- Public MCP, REST, IPC and persisted types get a short doc comment only for what the type cannot say: units, ranges, who writes it, stability.
- Always keep functional markers: shebangs, `/// <reference>`, `eslint-disable*`, `@ts-expect-error` and `@internal` tags, and the reason beside an `as unknown as`.
- Delete comments that restate the code, section banners, change history, commented-out code, step-by-step narration in tests and long design notes.
- Agent contract text, tool descriptions and user-visible strings are strings, not comments; this rule does not touch them. Neither does it touch the version comment after a pinned action SHA in `.github` workflows.
