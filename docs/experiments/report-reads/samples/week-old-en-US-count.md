# Weekly report, 2026-09-07 to 2026-09-13 \(all tracked projects\)

2026-09-07 — 2026-09-13 · Days of UTC

Report version: 1abdb0e2-632a-46ae-86e3-348c1acdc0c3 · Presentation revision: 0 · Based on 27 work records

This week covers 3 projects and 27 Sessions. Tide CLI fixed tide times and added CSV export. Paper Boat Notes delivered local draft storage and import of old notes; the search index rebuild and draft conflict compare failed verification. Trail Map delivered tile caching and offline route downloads.

Some sources changed after the report was started, are voided or cannot be checked: voided 1

## Work themes

### Tide computation and export

Fixed the one-hour error caused by time zones and added CSV export.

### Offline and search

Drafts are stored locally; the index rebuild became slow and moved to batches.

### Offline maps

Tile cache, offline routes and the elevation profile.

## Key outcomes

### Tide times fixed

Tides use zoned times; date line cases pass.

### CSV export

The tide table exports with a unit row.

### Import of old notes

Old notes import with their tags.

### Tile cache

Tiles are cached locally with a cap.

### Offline routes

Routes can be downloaded for offline use.

### Other improvements

Moon phase, dependencies, command help, dark contrast, typos, zoom buttons, kilometres and licence text.

## Verification

### Passed

Date line tides, moon phase, import, cache and the sampled profile.

### Partial

CSV not opened on Windows; offline routes not tested with a cut-off; print output not checked.

### Failed

Draft conflict compare, batched index rebuild, first elevation profile.

### Not run or not supplied

Tide investigation, attachment preview and GPX data not run; command help not supplied.

## Risks and limits

### Index rebuild

The batched rebuild still fails; why the second batch stalls is unknown.

### Source coverage

27 saved, 27 available, all read.

## Decisions

### Times are converted to UTC

Local time repeats or skips an hour across the date line.

### No automatic merge of drafts

A merge would drop one side.

### Batched index rebuild

Rebuilding at once stops search.

### Cache and drafts in a local folder

Both projects must work offline.

## Status / open items

### Open items

Open the export on Windows; resume offline routes; tall image preview; cause of the stalled batch.
