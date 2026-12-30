---
name: worklog-web-code-style
description: Code conventions for the Work Intelligence web app (apps/web) — where files go, naming exceptions, SFC order, comment style, Pinia store and Pinia Colada query/mutation rules (query keys, invalidation), composable and component usage rules, TypeScript and CSS rules. Use together with worklog-ui when writing or reviewing .vue/.ts/.css under apps/web.
---

# Work Intelligence web — code style

Visual/UX rules (tokens, status colours, layout) live in the [`worklog-ui`](../worklog-ui/SKILL.md) skill; data semantics in its `references/domain-semantics.md`.

## 1. Where code goes

The folder layout is in the source (`ls apps/web/src`). `api/transport.ts` is the only place that calls `fetch()`, and `utils/status.ts` is the single source of truth for status tone, icon and label.

Decision rule for a new component:
- Knows nothing about Sessions/Reports/Projects → `components/ui/`.
- Renders or mutates domain data → `components/domain/`.
- Only used by one view and < ~40 template lines → keep it inline in the view.
- Anything that talks to the API → a store (server state) or a composable workflow, never a component.

## 2. Naming

Casing and file names follow the neighboring files. What the files do not show:

| Thing | Convention | Example |
|---|---|---|
| Generic primitive | `Ui` prefix, and only in `components/ui/` | `UiBoxRow`, `UiIconButton` |
| Accessible-name prop | `label`. Exception: `UiActionMenu` takes an optional `ariaLabel` that replaces the visible label as the trigger's accessible name when several menus share one label. | `<UiSelect label="選擇報表區間">` |
| data-testid | kebab-case, only when no role/label handle exists | `session-row`, `report-synthesis` |

## 3. SFC layout

Order: `<script setup lang="ts">` → `<template>` → `<style scoped>`.

Inside `<script setup>`, follow the section order in the [`worklog-code-layout`](../worklog-code-layout/SKILL.md) skill §2. `pnpm lint` checks it. Put one JSDoc sentence describing the component's purpose above `defineProps` when there are props.

Template rules:
- Use `v-if`/`v-else-if` chains for loading → empty → content; never render an empty list without `UiEmptyState`.
- No inline object literals longer than one line — move them to a `computed` or constant.
- No business logic in templates beyond simple ternaries.

## 4. Stores and composables

- Domain state belongs in a **Pinia setup store** under `stores/`, with one store per domain. Components and views use `useXxxStore()` and `storeToRefs()`; do not add new module-level reactive singletons.
- Server state uses `useQuery()` from `composables/useStoreQuery` (never the one from `@pinia/colada`, which stops observing when the component that created the store is unmounted) and `useMutation()` from Pinia Colada. Call `useQuery()` only in a store setup. A key has one definition, because a cache entry keeps only the last `enabled`: a second reader of the same data gets its own key under the same prefix. `enabled` is true only while a screen shows the data, so the page turns it off when it unmounts. `tests/web/stores/query-observers.test.ts` checks the first two rules. Key prefixes live in `stores/query-keys.ts`; never write key strings inline.
- **Every value a query reads belongs in its key.** Write the key as a function that appends the parameters to the prefix, e.g. `key: () => [...queryKeys.sessions.list, { q, projectId, page, pageSize }]`, so a parameter change refetches by itself and each parameter set gets its own cache entry. Do not read filter refs inside `query` behind a static key and then call `refetch()` by hand. Do not add new ones.
- Every mutation lists the key prefixes it affects and invalidates them after success (`invalidateQueries({ key: prefix })` matches all parameter sets under the prefix). Do not build a separate cache or copy query data into another mutable ref. When the next save is checked against a version, `onSuccess` first lays the answer over the cached readings with `placeAnswer` and `newest` (`stores/cached-records.ts`), then invalidates: the re-read can be late.
- Keep form drafts and temporary view state local to the component that owns the interaction. Use store state only when multiple parts of the app share it.
- API calls go through `useApi().client` from a store or composable.
- Components use stores directly (`useXxxStore()` + `storeToRefs`). Do not add `useXxx()` adapters that re-export a store.
- User feedback: `useToast().showToast(message, tone)`; destructive or scope-widening actions: `await confirmAction({...})` instead of `window.confirm`/`alert`.
- List pages wire `useRouteQuery` (URL ⇄ filter refs, the single source of filter state) → `useListReload` (filter change → page 1, page change → reload, debounced search). Loading on mount comes from the query being enabled; from `useAppRefresh`, the refresh button calls `invalidateActiveQueries()`, which cancels reads on their way, and an SSE `changed` event calls `refresh()`, which lets each finish and reads once more.
- A store or composable must not import a view or a component (the one exception is `router` for navigation actions).
- Keep API response shapes out of templates when they need interpretation — expose a `computed` instead.

## 5. Components

- Use the `ui/` primitive when one exists; do not hand-roll buttons, labels, lists, dialogs, menus or list feet. Raw `<button>` is allowed only inside `components/ui/` or for a bespoke control that no primitive covers (document why in a comment).
- Lists: `UiBox` + `UiBoxRow` (`clickable` + `@select` for row navigation). Status: `StatusLabel` + a map from `utils/status.ts`. Overlays: `UiSidePanel` (read) / `UiDialog` (forms, decisions). A long list: `useGrowingList` in the store, `GrowingListFoot` under the rows. Dates: `UiDateRangeMenu`.
- Icons: import individual `Ph*` components from `@phosphor-icons/vue` and pass them as `:icon`, or render `<PhX :size="18" aria-hidden="true" />`. Phosphor defaults to `1em`, so always give a size. Icon-only actions use `UiIconButton` with a `label`.
- Props: typed with `defineProps<{…}>()`; defaults via `withDefaults`. Two-way state uses `defineModel` (`v-model`, `v-model:open`, `v-model:page-size`).
- Emit domain intent, not DOM events: `@open`, `@action`, `@select` — not `@click-row`.
- A component that becomes a global overlay (SessionPanel, dialogs, CommandPalette) is mounted once in `App.vue` and controlled by its composable.

## 6. Comments

- Follow the comment rule in `worklog-code-layout` §7: no comment by default; keep a short English *why* only where removing it would likely get the code broken (a browser quirk, a data-contract rule).
- User-facing strings live in the JSON catalogs and are referenced by key through `t()` (§6a); they are not comments.
- A bespoke control that bypasses a `ui/` primitive is such a case: say why in one line.

## 6a. Interface language (i18n)

The UI ships in 繁體中文 and English. Every interface string lives in one JSON catalog per locale — `src/i18n/locales/zh-TW.json` and `src/i18n/locales/en-US.json` — nested by area and looked up by a semantic key such as `common.refresh` or `projects.deletedBackup`. Code never contains interface copy.

- **Wrap every user-visible string** — text, `label`, `aria-label`, `title`, `placeholder`, toast and error messages — in `t("area.key")` from `src/i18n`. In templates bind it: `:label="t('common.refresh')"`, `{{ t("dashboard.allSessions") }}`. `t()` only accepts `MessageKey` (every path in `zh-TW.json`).
- **Keys**: `<area>.<camelCaseMeaning>` — the area is the page or domain (`dashboard`, `sessions`, `session`, `reports`, `knowledge`, `graph`, `outstanding`, `projects`, `systemStatus`, `status`, `labels`, `format`, `layout`, `ui`, `nav`, `palette`, `app`, `api`, `showcase`), `common` for text several areas share. Name the meaning, not the wording (`projects.deleteBackupConfirm`, not `projects.text2`).
- **Add a string in both catalogs in the same change.** `tests/web/i18n/catalog.test.ts` checks it, and also that no Chinese string literal appears in `src/` (data markers such as `資料不足` are the only allowlisted exceptions).
- **Interpolate, never concatenate**: `t("projects.importedHandoffsSkippedFailed", { length, length2, length3 })`. Word order differs between languages, so one sentence is one key.
- **Counts**: write the English message as `one|other` (`"{count} file|{count} files"`); the first number placeholder picks the form.
- **Same text, different meaning** gets different keys (`common.week` is the "Week" tab, `reports.unit.weeks` the unit).
- **Module-level constants** (label maps, status visuals, option lists, route meta) hold keys and translate on read: `translatedRecord({...})`, `translatedOptions(list, "label")`, the `visual()` helper in `utils/status.ts`, or `t(route.meta.title)` where it is displayed. Never call `t()` in a module-level initializer or a `withDefaults` default — resolve defaults in a `computed`.
- **Technical terms and product names** that stay English in both languages (Session, Knowledge, Evidence, Git, VS Code) still go through a key when they are interface copy.
- **Loading**: until a query's first answer arrives, show `UiSkeleton` (it renders a visible "loading" caption; pass `label` to name what loads) and hide counts, totals and the list foot — expose a `xxxLoaded` computed (`query.data.value !== undefined`) from the store. Never render an empty state or a `0` count before the data is known.
- **Do not translate data**: Session text, report content, Agent output, API `reason` strings and data markers (`資料不足`, `KNOWLEDGE_PAGE_INSUFFICIENT`) are compared and shown as stored.
- **Dates and numbers** go through `utils/format.ts`, which uses `intlLocale()`; do not hard-code `"zh-TW"` in `Intl` calls. Locales are BCP 47 tags (`zh-TW`, `en-US`) used as-is for `Intl` and `<html lang>`.
- **Tests read copy from the catalogs too**: unit tests call `t("key", params)`; browser specs use `tt()`, `ttPattern()` and `textIn()` from `tests/e2e/helpers/i18n.ts`.
- The locale is a module-level ref in `src/i18n` (utils translate outside components); `stores/preferences.ts` persists it. `App.vue` keys the page and overlays by locale, so setup-time strings refresh on a language switch.

## 7. TypeScript

- `strict` stays on. Exported functions declare return types. Prefer `import type` for types.
- No `any` types. Use `unknown` + narrowing for external data.
- Non-null `!` only in templates right after a guarding `v-if`, never in scripts.
- Shared UI types live in `components/ui/types.ts` (`IconComponent`, `Tone`, `SelectOption`, `DateRange`).
- Enumerations come from `@work-intelligence/core` types; do not redefine them locally.

## 8. CSS

- `<style scoped>` only; global CSS is limited to `packages/ui-tokens/tokens.css` and `styles/base.css`.
- Only design tokens (`var(--…)`); raw hex/rgba are allowed only in `tokens.css`.
- Minimum font size 13px (`--text-sm`).
- Viewport breakpoints: `@media (max-width: 1279px)`, `(max-width: 959px)`, `(max-width: 639px)`; a component that adapts to its own width uses `@container`. Mobile rules go last.
- Style a child component's root through its class from the parent's scoped style; reach inside with `:deep()` only for icon SVGs or documented slots.
- Respect `prefers-reduced-motion` for any animation longer than 150 ms.

## 9. Before you finish

CI (`.github/workflows/ci.yml`) runs typecheck, lint, build and e2e on every PR; run locally only the checks that match your change. Package commands use pnpm, because the lockfile is pnpm's. E2E runs the production build on one port; if the default port is busy, set `WORK_INTELLIGENCE_E2E_WEB_PORT=5987`.
