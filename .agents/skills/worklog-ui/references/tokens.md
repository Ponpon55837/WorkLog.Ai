# Design tokens

All values live in `packages/ui-tokens/tokens.css`. Components reference tokens only.

## Color

Two sets share the same token names: GitHub dark on `:root` (the default) and a softened light set on `:root[data-theme="light"]`. The page stays cool grey (~87% luminance, never paper white); cards, popovers and dialogs sit on a near-white `--bg-surface` one step above it; text colours are darkened so 12px Label text on its 10% tint still reaches 4.5:1 on every light surface.

| Token | Use |
|---|---|
| `--bg-canvas` | Page background, AppHeader, sidebar, SidePanel, UiGroupLabel |
| `--bg-surface` | Box (header, body, footer), StatCard, inputs, default buttons, popovers, Dialog, toast, keycap |
| `--bg-inset` | Command blocks, code and diagram wells |
| `--bg-subtle` | Recessed fills inside a card (disclosure headers, quiet panels) |
| `--bg-hover` | Row / nav hover (rows mix it 55% into the surface) |
| `--bg-muted` | Active nav item, selected segment, count pill, neutral Label, meter track, button hover |
| `--border` / `--border-muted` | Box, input and button borders and shell edges / row dividers and Box header and footer rules |
| `--fg` / `--fg-muted` / `--fg-subtle` | Primary text / meta text and secondary icons / placeholders, sidebar group labels and counts, empty dashes |
| `--fg-on-accent` | Text on a solid `--accent` fill (primary button) |
| `--accent` / `--accent-emphasis` | Links, focus ring, selected state, primary data series / input focus border |
| `--success` / `--success-emphasis` | Passed, tracked, positive delta / solid success fills |
| `--attention` | Missing, pending, paused |
| `--danger` | Failed, errors, negative delta, destructive actions |
| `--done` | AI synthesis, completed synthesis, Knowledge accents |

The values are in `packages/ui-tokens/tokens.css`; do not copy them here.

Diagram tones `--diagram-tone-1` … `--diagram-tone-6` are categorical colors for architecture-diagram groups only, never status. Each must reach 4.5:1 as 12px text on its own 8% tint over `--bg-inset`; tint surfaces with `color-mix(in srgb, var(--diagram-tone-N) 6–8%, <surface>)`.

Label recipe: text = color token, background = the `-soft` token (color at 10% alpha), transparent border (the 20px pill keeps its box). Neutral Label: `--fg-muted` text on `--bg-muted`. The selected UnderlineNav tab bar and the primary button use `--accent`.

A new color must reach 4.5:1 for 12px text, including Label text on its 10% tint over every surface, in both themes. Compute the ratio from the values in `tokens.css`.

## Status mapping

Tone, icon and text for every status live in `apps/web/src/utils/status.ts` (with `StatusLabel`); read the source instead of a copy here. Tones mean: success = passed or tracked, danger = failed, attention = missing, pending or paused, accent = in progress, done = synthesis, neutral = explicitly nothing to report.

Keep "metadata 缺漏", "verification 尚未回報" and "verification 明確 not_run" visually distinct (attention vs neutral), per README requirement 8.

## Typography, spacing, radius, elevation

Font stacks, the size scale, spacing and radius values are in `packages/ui-tokens/tokens.css`. Weights: 400 body, 500 buttons, labels, row titles and active nav, 600 titles. `--fg-muted` is for meta text and secondary icons. Shadow only on floating layers (popovers, SidePanel); cards and Boxes are flat (border, no shadow). Mono is for paths, IDs, commands and event types.

## Motion

Motion is short and purposeful: quick feedback on hover and press, gentle entrances, fast exits.
Tokens (`--ease-out`, `--ease-standard`, `--duration-instant|fast|base|slow`) are in `tokens.css`, keyframes in `base.css`. Use `--ease-out` for entrances and anything that settles, `--ease-standard` for exits, `--duration-instant` for hover and press color changes.

Page sections already enter once through the shared page fade and the stat cards' `wi-fade-up` (6px, at most 8px). Keyframes: `wi-fade-in`, `wi-fade-up` (6px), `wi-pop-in` (scale 0.96), `wi-drop-in` (menus). Rules:

- Entrances animate opacity and at most a few pixels of transform; never animate width, height, top, or left of layout boxes. Anything inside a panel that measures its size on mount (`VirtualList` fit-viewport, tab panels) only fades, so its measurements stay right.
- Exits are faster than entrances; the page transition leaves in 80ms so navigation never feels delayed.
- `prefers-reduced-motion: reduce` turns every animation and transition off globally (`base.css`); do not add motion that bypasses it. Playwright runs with `reducedMotion: "reduce"`.
- Stagger only small, fixed sets (dashboard stat cards, at most 5 steps of 40ms). Do not animate rows of virtualized lists: they remount while scrolling.
- More keyframes in `base.css`: `wi-pop` (UiCounter when its value changes), `wi-progress` (the shell's indeterminate loading bar, shown 150ms late so fast loads never flash it). Shared `<Transition name="fade">` classes are for banners and notices that come and go.
- A theme switch cross-fades colours for one `--duration-base` (`.is-theme-switching` on `<html>`, added by useAppearance); nothing else animates colour globally.

## Breakpoints

Viewport breakpoints are 1279, 959 and 639 px (`@media (max-width: …)`, with `min-width: 640px` as the complement); do not add other viewport breakpoints, so every page changes layout at the same widths. A component that adapts to its own width uses `@container` with its own thresholds. All routes use the full available main width with the same responsive gutters; do not add route-specific width limits. Reserve stable scrollbar space on the main scroll container.

## Keycap

One global `kbd` rule in `base.css` (12px mono, `--bg-surface`, 1px border with a 2px bottom, `--radius-sm`). Never restyle `kbd` in a component; put one `<kbd>` per key.
