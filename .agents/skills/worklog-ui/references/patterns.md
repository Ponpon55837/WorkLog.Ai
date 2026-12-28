# Layout & interaction patterns

## Shell and routes

The routes are in `apps/web/src/router.ts` and the sidebar entries in `components/layout/navigation.ts`.

Route meta: `{ title, navLabel, group, icon }`. The sidebar, breadcrumb and `PageHeader` read from it — never hard-code page titles in App.vue.

工作知識 tabs are the route param (`/knowledge/:tab?`), never a query. A bare `/knowledge` opens 待確認決策 while pending decisions exist and Knowledge otherwise, without rewriting the URL; choosing a tab writes it explicitly, so Knowledge is `/knowledge/list`. Links into the Knowledge list name that tab.

待確認決策 rows: 「確認」 is the only primary button, 「拒絕」 is default, and 「整理成 Knowledge」 sits in the row's 「更多」 menu. A human review cannot be reset to pending, so 「確認」 applies at once with no 「復原」, and every 「拒絕」 (single or 「拒絕所選」) asks first. The turn-into-Knowledge dialog starts with the content filled, the title and tags empty, and the cursor in the content.

## Page anatomy

All pages share the full available main width and responsive gutters. Graph and other routes must keep the same left and right content edges during navigation; the main scroll container reserves stable scrollbar space.

1. `PageHeader`: one compact row (about 32px) — title (16px) → description (13px, one line, ellipsis with the full text on hover); actions on the right. No bottom border, 12px gap below. The app bar breadcrumb already names the page, so never grow the header back into a stacked title block; below 640px the description moves to its own line, still one line, so its length never shifts the controls below.
2. Optional `UiUnderlineNav` directly under the header (full-bleed to the page gutter).
3. Content: `UiStatGrid` of `UiStatCard`s (4 columns ≥ 960, 2 below) and/or `UiBox` lists. Secondary info goes in the `UiSplitLayout` side column (280–380px) at ≥ 960.

Do not add hero banners, decorative illustrations or slogan-sized headings. The first screen belongs to data: keep page chrome (header + toolbar) under about 110px at 1440px.

## Scrolling

- `<main>` is the scroll container. Page-level controls that must stay reachable (search box, `UiUnderlineNav` tabs, a tab-specific search) go inside `PageToolbar`, which is sticky at the top of the content. The `PageHeader` above it scrolls away.
- Every list `UiBox` under a toolbar uses `sticky-header`, so its filters/count stay pinned directly below the toolbar (offset `--page-toolbar-height`).
- Path changes (new page or tab) reset scroll to the top (AppShell). Query-only changes (filters, pagination, `?session`) keep position; pagination scrolls the list top back into view.
- Never hand-roll a scrolling wrapper around a list. A list that can grow long without pagination (e.g. the backup list) scrolls inside its Box through `VirtualList` (`enabled` once it passes a handful of rows, a smaller `maxHeight`, a `label`), so the page does not stretch; paginated lists use `VirtualList` only in "All" mode. The Graph canvas is the other scroll area.
- When such a list is the last thing in its column (dashboard 最近完成的工作／專案狀態), add `grow-to-viewport` so it reaches the viewport bottom instead of stopping at a fixed `maxHeight` and leaving empty space; short lists still shrink to their content, and `maxHeight` remains the fallback when the list starts below the fold.

## Lists (the GitHub issue-list pattern)

- Wrap every list in `UiBox`.
- Box header: left = count + optional context ("128 Sessions · 顯示 1–20"); right = `UiActionMenu` / `UiDateRangeMenu` filters. Free-text search sits above the Box as `UiTextInput type="search"` + a "清除篩選" button when filters are applied.
- Only offer filters the API supports. Sessions: search, project, date range (no verification or sort filter). Knowledge: search, project, kind, status. Evidence: search, kind.
- Wire list pages with `useRouteQuery` → `useListReload`; the list itself is a Pinia Colada query keyed by its filters (see the code-style skill §4).
- Rows: leading status icon, title (600), one meta line. Trailing Labels ≤ 2 (hide the less important one below 640px).
- Group by date with `UiGroupLabel` where time ordering matters (Sessions).
- Footer: `UiPagination`. Use `VirtualList` only when page size is "all".
- `VirtualList` keeps the first row in view in place when a height or the items change, except at its top, where a new first row shows; do not correct its scroll position from outside. Pass `list-id` (the filters, page or record the items were asked for) wherever those can change while the list stays mounted: a new value starts at the top, a re-read stays where it is.
- Timestamps: relative in the list, absolute in tooltip and in panels.

## Detail views

| Situation | Use |
|---|---|
| Read a record (Session, Knowledge history) | `UiSidePanel` (modal overlay) |
| Graph node | `UiSidePanel` `modal=false`, docked 460px (resizable), overlaying the graph; graph stays interactive, dims unrelated nodes and scrolls the selected node clear of the panel |
| Create / edit (加入專案, Knowledge 編輯) | `UiDialog`; warn on close with unsaved changes |
| Import confirmation (Handoff 匯入) | `UiDialog size="lg"` listing items to import and excluded items with reasons |
| Destructive or scope-widening action (delete version, cancel request, enable tracking) | `await confirmAction({...})` — never act on first click |

Open records are addressable: `?session=<id>` (and equivalents) so a refresh or shared link reopens the panel.

## Dashboard priority

The section order of the dashboard is set in `views/DashboardView.vue`; change it there. Product decisions the code does not state:

- The Verification StatCard uses `VerificationBreakdown` ("21 / 24 通過" and a four-state meter), never a bare percentage, so missing verification is never folded into pass/fail. The completed-Sessions card carries the foot 不等同 Git commit.
- 需要處理 moves above the numbers when attention items exist, so it is seen first. Keep the healthy empty state (with a success check) and the all-suppressed reminder state distinct.
- The dashboard only reads existing request state; it must not trigger a metadata scan.
- 需要處理 never scrolls inside itself; it lists 50 rows at a time with 載入更多 and 已顯示 n 筆，共 N 筆, where a group row counts all its members. The server defines the rows (`AttentionEntry`: a reminder, or a group with its count and first 3); never fold, count or deduplicate them on the client. A page that lists nothing and has a next one is read on from by itself, never shown as an empty queue. The 待處理 StatCard is a button (`action-title` + `@select`) that scrolls to and focuses it.

## Filters and URL

- An applied filter shows its value on the trigger (accent color, truncated with a `title`; on a phone only the icon plus a small dot). Lists show every applied filter as a removable `UiFilterChips` row under the header; list pages keep 「清除篩選」. Use `ProjectFilterMenu` for every project filter. While a list is narrowed, its tab count reads "shown / total".

- All list filters, sort, page, page size and tabs sync via `useRouteQuery` (replace, not push, for typing; push for discrete choices).
- Applying a filter resets page to 1.
- Show applied state on the ActionMenu trigger and offer 清除篩選.

## Loading / empty / error

| State | Pattern |
|---|---|
| First page load | Skeleton rows / cards shaped like the content |
| Refetch with data present | Keep data, show small spinner in the triggering control (`loading` prop) |
| Empty | `UiEmptyState` with one next step (e.g. "前往專案加入記錄") |
| Error | `UiFlash tone="danger"` inside the affected region with 重試; toast only for action results |

## Keyboard

- Global: `Ctrl K`/`⌘K` palette, `/` focuses page search, and `g` + a letter page jumps (the letters are in `components/layout/navigation.ts`).
- SidePanel open: `J` / `K` next / previous, `Esc` close.
- Shortcuts are ignored while focus is in an input, textarea, select or contenteditable.

## Copy rules

- Copy lives in `src/i18n/locales/zh-TW.json` and `en-US.json` under semantic keys (write the 繁體中文 first, then the English); keep Session, Knowledge, verification, metadata, handoff, Agent, MCP in English in both. English copy: sentence case, plain verbs ("Back up now", "Copy Agent instruction"), singular Label names ("Reusable pattern"), and a `one|other` plural form for counts.
- No English uppercase eyebrows: page headers and Box titles show the title only.
- Buttons are verbs: 重試、複製 Agent 指令、前往回補、加入專案、匯出.
- Never ask the user for MCP tool names, request IDs or JSON; instructions shown for Agents are natural language inside a copyable mono block.

## Responsive

- ≥ 960: full sidebar, 4-column stats, right column visible.
- 640–959: 56px icon-rail sidebar with tooltips, 2-column stats, single content column.
- < 640: sidebar becomes a drawer behind a menu button, search trigger becomes an icon, 16px page gutter, filter menu triggers show icon + chevron only, SidePanel full screen.
