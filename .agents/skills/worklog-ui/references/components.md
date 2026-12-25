# Component catalog

Location: `apps/web/src/components/ui/` (generic, `Ui*`), `components/layout/` (shell), `components/domain/` (Work Intelligence specific). Props, slots and emits are in the source (read the component's `defineProps`) and every component is browsable in the dev-only `/__ui` route (`views/UiShowcaseView.vue`). This file keeps only what the source does not say: which component to pick, and rules that span components.

**Prop naming:** the accessible name of a control is the `label` prop. The exceptions are `UiActionMenu`, which takes an optional `ariaLabel` (see `worklog-web-code-style` §2). Two-way state uses `v-model` (`defineModel`).

## Which component

- One component per concept: `UiDateRangeMenu` is the only date-range picker, `UiPagination` the only pagination, `UiFilterChips` the active-filter pills, `StatusLabel` plus `utils/status.ts` the only status label.
- Buttons: `UiButton` for text actions, `UiIconButton` for icon-only ones. `variant="link"` is the inline text link that runs a command; never hand-roll a link-styled `<button>`. A loading button keeps the focus (`aria-disabled`, presses refused), so never add `disabled` just because it is loading. `UiStepButtons` is the previous/next pair.
- `UiSelect` (native) for forms, toolbars and list filters (`ProjectFilterSelect` for projects); `UiActionMenu` for menus that run an action; `UiSegmentedControl` for a few exclusive options, and for tabs when given `idPrefix`.
- A page of columns is `Workbench` (list, reader, the reader's side). The reader's toolbar is `ReaderBar` for a list of chapters and `ReaderFrame` for one record of a list; both end in `ReaderFullButton` (F). A management section is `ManagePage`.
- `UiField` wraps one control. Pass `group` around a SegmentedControl or other button set: it renders a labelled `role="group"` instead of a `<label>`, which would name only the first button.
- `UiSelectionBar` is the select-all row for bulk actions. Pair it with `useRowSelection` (selection state) and `useFocusRestore` (focus after rows leave the list).
- Charts: use `UiStackedBarChart` instead of `UiBarChart` whenever series must share one scale. Meter and chart tones are the status tones plus `diagram-5` / `diagram-6`, which are categorical, never status.
- Layout: `UiStack` for vertical spacing between Boxes instead of a grid/flex container plus `.ui-box + .ui-box { margin-top: 0 }`; `UiSplitLayout` for a main column plus side column; `PageToolbar` is one per page.
- `UiHighlightedText` is for search results; do not highlight fields the server does not search.
- `UiCommandBlock` holds a copyable natural-language Agent instruction (never tool names, IDs or JSON).
- Tooltips are the native `title` attribute (icon buttons set it from `label`; timestamps carry the absolute time). There is no custom tooltip component.
- Toasts: `useToast().showToast(message, tone?, action?)`. An `action` (`{ label, run }`) keeps the toast longer; use it for 復原 after an immediate change instead of a confirmation dialog, and offer it only when the undo restores the exact previous state.
- Overlays: `UiSidePanel` to read, `UiDialog` for forms and decisions, `confirmAction` for confirmations. All of them use `useFocusTrap` (focus in, Tab trapped, Esc closes, scroll lock, focus restored); the trap focuses the first `[data-autofocus]` element (the `autofocus` prop of `UiTextInput` and `UiTextarea` sets it), so a dialog picks which field takes the cursor. `pnpm lint` refuses the native attribute, which the browser acts on by itself. A backdrop that contains its dialog closes through `useBackdropClose`, never `@click.self`. Popovers use `usePopover` (teleported, never clipped by a Box). Dialogs, panels and popovers share one stack of key layers: the top layer answers a key from inside it, otherwise the latest layer that takes keys from outside does. So a dialog needs no focus workaround for Esc or Tab when its focused control is disabled or removed, and a `modal=false` panel only takes keys from inside itself.
- `AgentHandoffNotice` is the handoff step for every flow that waits on the Agent; toasts only say the request was created.
- Several domain dialogs and panels are global and driven by a composable or store (`KnowledgeEditorDialog`, `SessionSummaryEditorDialog`, `SessionPanel`); mount them once, do not instantiate them per row.
