---
name: worklog-ui
description: Use for changes to the Work Intelligence web UI (apps/web): pages, components, styles, layouts, lists, filters, dialogs and side panels, icons, copy and translations, color tokens, motion. Defines the design tokens, the ui/ component catalog, layout and detail-view rules, status-to-color mapping, and the data semantics the UI must show. Load it before editing a .vue or .css file under apps/web.
---

# Work Intelligence UI

The web UI (`apps/web`, Vue 3 + vue-router + Vite) is a **GitHub (Primer-like)**, data-first tool UI with a dark-only ink-blue theme and a 繁體中文 / English interface. This skill is the single source of truth for how UI code must look and be built. The approved visual reference is [`assets/preview.html`](assets/preview.html) — open it in a browser when in doubt about look and feel. Every implemented component is live in the dev-only `/__ui` route. File placement, naming, comments and composable rules are in the companion [`worklog-web-code-style`](../worklog-web-code-style/SKILL.md) skill.

## Fixed decisions (do not re-ask the user)

- One dark theme on an ink-blue neutral ramp, whatever the system asks for. The tokens live in `packages/ui-tokens/tokens.css` (`:root`); components never use `prefers-color-scheme`.
- GitHub/Primer visual language: Box lists, Label pills, Counter, SegmentedControl, ActionMenu.
- Icons: `@phosphor-icons/vue` only, named imports, bold weight (provided once in `main.ts`), 18px in lists and buttons. Filled variants only through `components/ui/filledIcons.ts`. The same meaning uses the same icon everywhere. No Unicode glyph icons (⌂ ◈ ▥ ✦ ◎ ≡ ⌕ ↻).
- No English uppercase eyebrow beside titles: `PageHeader` and `UiBoxTitle` show the title only. Page headers are one compact row; data, not the title block, fills the first screen.
- A page with a list reads the chosen record beside it (`Workbench`); a record opened from elsewhere docks a **SidePanel** there or covers the page. forms and confirmations → centered **Dialog**.
- Backend, MCP and HTTP API contracts are out of scope. Never add an endpoint to make a UI work; hide the block instead.
- UI text lives in the JSON catalogs `src/i18n/locales/zh-TW.json` and `en-US.json` and is referenced by semantic key through `t("area.key")`; no interface copy is written in code. Technical terms (Session, Knowledge, verification, metadata, handoff) stay in English in both languages. Data (Session text, reports, Agent output, data markers such as `資料不足`) is never translated. See [`worklog-web-code-style`](../worklog-web-code-style/SKILL.md) §6a for the mechanics.

## Workflow

1. Before writing UI, check `apps/web/src/components/ui/` and `components/layout/` for an existing component. Reuse it. If it does not exist yet, build it to the spec in [references/components.md](references/components.md) — never hand-roll a one-off.
2. Use only tokens from [references/tokens.md](references/tokens.md). No raw hex / rgba in component CSS except inside `packages/ui-tokens/tokens.css`.
3. Follow page and interaction patterns in [references/patterns.md](references/patterns.md).
4. Whenever a view displays Sessions, verification, changed files, reports/synthesis, metadata backfill or project status, apply [references/domain-semantics.md](references/domain-semantics.md). It is derived from `docs/work-record-and-report-format.md` and the [`work-intelligence` skill](../work-intelligence/SKILL.md); those sources win on conflict.
5. Run the checks below and report results honestly.

## Rules

- **URL is the state for filters.** Filters, the length of a list, report tabs and the open Session (`?session=<id>`) are synced through `useRouteQuery`.
- **Long data tables own their scrolling.** When rows exceed the available height, put bounded vertical scrolling on the list/table body (reuse `VirtualList` with a finite `maxHeight` where appropriate); keep the box header, filters, and list foot outside that scroller. Do not make the whole page the only scroll surface for long rows. Verify that wheel/keyboard scrolling moves the list while its page remains in place.
  - Intentional exception: below 640px the Open items list does not scroll inside its own box (`VirtualList` is disabled there) and scrolls with the page, because a fixed-height box on a phone leaves too little room to read. Any other list keeps the rule.
- **Navigation uses `RouterLink`**, page title comes from route `meta`.
- **One component per concept**: one date-range picker, one filter pattern, one way to load more rows, one status Label mapping.
- **Accessibility**: every icon-only button has `aria-label`; focus is always visible (`:focus-visible` accent outline); Dialog/SidePanel trap focus, close on Esc, restore focus to the trigger, lock background scroll.
- **Data semantics are not styling choices.** Labels, status tones and which actions appear follow [references/domain-semantics.md](references/domain-semantics.md), not taste.
- **Motion** uses the tokens and keyframes in tokens.md → Motion: entrances fade (and move a few pixels at most), exits are faster, and reduced motion turns it all off.
- **Both languages**: a new color is a token and reaches WCAG AA (4.5:1 for 12–14px text, including Label text on its 8–10% tinted background). English copy runs about 1.5× longer than Chinese, so controls must wrap, truncate with a `title`, or scroll inside their own track — never widen the page.
- **Test hooks**: prefer role, label or `data-testid` in e2e specs (`tests/e2e/`). Some locators in them still use styling classes (`git grep -nE "locator\(['\"]\.[a-z]" -- tests/e2e`), so before renaming or removing a class, search `tests/e2e/` for it.

## Verification

CI (`.github/workflows/ci.yml`) runs typecheck, lint, build and e2e on every PR; run locally only the checks that match your change.

In a browser, check at **1440 / 960 / 375** px widths:

- [ ] No horizontal page scroll; no overlapping or clipped text.
- [ ] Long lists and tables scroll inside a bounded body; headers, filters, and the list foot stay in place while wheel and keyboard scrolling move the list.
- [ ] Navigation: 72px rail at ≥ 1280, a row on top at 768–1279, a bottom bar below 768.
- [ ] Loading shows Skeleton with its caption (no `0` counts or empty states before the first answer), empty state has a next-step action, errors show a Flash with retry.
- [ ] All interactive elements reachable by keyboard with visible focus.
- [ ] Status colors follow the mapping in [references/tokens.md](references/tokens.md#status-mapping).
- [ ] Domain distinctions in [references/domain-semantics.md](references/domain-semantics.md) are visible (狀態／未結項 label, five verification states, Git separate from changed files, synthesis blocks cite sources).
- [ ] Checked in both languages (header language menu).
