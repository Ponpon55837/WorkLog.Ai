# Weekly report, 2026-09-07 to 2026-09-13 \(all tracked projects\)

2026-09-07 — 2026-09-13 · Days of UTC

Report version: 1abdb0e2-632a-46ae-86e3-348c1acdc0c3 · Presentation revision: 0

This week covers 3 projects and 27 Sessions. Tide CLI fixed tide times and added CSV export. Paper Boat Notes delivered local draft storage and import of old notes; the search index rebuild and draft conflict compare failed verification. Trail Map delivered tile caching and offline route downloads.

Some sources changed after the report was started, are voided or cannot be checked; see the list.

## Work themes

### Tide computation and export

Fixed the one-hour error caused by time zones and added CSV export.

Source Sessions: 7757c0a4-8e1f-4905-8c2c-e8e6727dbd3c, 2988ca8f-c9d6-450a-a2c0-7ed08769eb3d, 0d851145-5836-4d2f-8bb1-b4a9e37f6dc3, 838a3d28-329a-4b6c-8cd9-08ff5b17eb62, aab44c1e-6924-4bcb-99ba-2150d705bcf2

### Offline and search

Drafts are stored locally; the index rebuild became slow and moved to batches.

Source Sessions: 2465fa28-39f3-4962-81c4-d2908d0c2f82, 229e6fa4-1d53-4ee7-8ca7-3a967df85156, 4d3797f1-cf8a-4aba-bc2a-768eab3282b2, 948c1e6e-27da-4316-b29b-d97ab25fb6e9, 4d3028d6-1356-4399-969b-a6fa5b3939f0

### Offline maps

Tile cache, offline routes and the elevation profile.

Source Sessions: c4f58cc3-9b1d-4ad6-9b5f-4e9e01271b3f, 898e5e71-cfe2-4a30-b944-b7bb0fb0b098, 071c76b0-9c3e-4fd3-b411-22e5eae8d579, b92f7085-a699-4913-a0d9-98f1906b524d, 9c68518c-a54e-4ea7-aa97-a0a744b2b7a5

## Key outcomes

### Tide times fixed

Tides use zoned times; date line cases pass.

Source Sessions: 7757c0a4-8e1f-4905-8c2c-e8e6727dbd3c, 2988ca8f-c9d6-450a-a2c0-7ed08769eb3d, 0d851145-5836-4d2f-8bb1-b4a9e37f6dc3

### CSV export

The tide table exports with a unit row.

Source Sessions: 838a3d28-329a-4b6c-8cd9-08ff5b17eb62, aab44c1e-6924-4bcb-99ba-2150d705bcf2

### Import of old notes

Old notes import with their tags.

Source Sessions: 6376c81f-1f6d-4198-bfb0-b4ad2a667ed8, 2b3b4728-30ba-4dd7-a55a-3b78b9903561

### Tile cache

Tiles are cached locally with a cap.

Source Sessions: c4f58cc3-9b1d-4ad6-9b5f-4e9e01271b3f, 898e5e71-cfe2-4a30-b944-b7bb0fb0b098

### Offline routes

Routes can be downloaded for offline use.

Source Sessions: 071c76b0-9c3e-4fd3-b411-22e5eae8d579

### Other improvements

Moon phase, dependencies, command help, dark contrast, typos, zoom buttons, kilometres and licence text.

Source Sessions: ad20b8ee-a106-4c89-9ccc-91258838481c, 21d88c87-3b3a-4cf1-8846-510f66b7518c, f7893ba2-47da-4788-8617-2bad8a03cfee, 59a3f369-864c-4c84-962a-a6597de33870, 54f2dda5-9327-4172-8340-4f43c487811b, 053416a9-3daf-446b-b764-fa8ade0cfebc, a1524273-b10d-4afd-9926-54e01fe24b06, b37fcdb5-9b44-4b6b-807e-82a4bfb74fd4

## Verification

### Passed

Date line tides, moon phase, import, cache and the sampled profile.

Source Sessions: 0d851145-5836-4d2f-8bb1-b4a9e37f6dc3, ad20b8ee-a106-4c89-9ccc-91258838481c, 2b3b4728-30ba-4dd7-a55a-3b78b9903561, 898e5e71-cfe2-4a30-b944-b7bb0fb0b098, 9c68518c-a54e-4ea7-aa97-a0a744b2b7a5

### Partial

CSV not opened on Windows; offline routes not tested with a cut-off; print output not checked.

Source Sessions: aab44c1e-6924-4bcb-99ba-2150d705bcf2, 071c76b0-9c3e-4fd3-b411-22e5eae8d579, 59a3f369-864c-4c84-962a-a6597de33870

### Failed

Draft conflict compare, batched index rebuild, first elevation profile.

Source Sessions: 229e6fa4-1d53-4ee7-8ca7-3a967df85156, 4d3028d6-1356-4399-969b-a6fa5b3939f0, b92f7085-a699-4913-a0d9-98f1906b524d

### Not run or not supplied

Tide investigation, attachment preview and GPX data not run; command help not supplied.

Source Sessions: 7757c0a4-8e1f-4905-8c2c-e8e6727dbd3c, 1b532ada-8a0a-49cf-ac16-a848d0b9d92d, 49e91dc8-11b9-4fcf-9fd4-21d0382b811f, f7893ba2-47da-4788-8617-2bad8a03cfee

## Risks and limits

### Index rebuild

The batched rebuild still fails; why the second batch stalls is unknown.

Source Sessions: 4d3028d6-1356-4399-969b-a6fa5b3939f0

### Source coverage

27 saved, 27 available, all read.

Source Sessions: 7757c0a4-8e1f-4905-8c2c-e8e6727dbd3c, 2988ca8f-c9d6-450a-a2c0-7ed08769eb3d, 0d851145-5836-4d2f-8bb1-b4a9e37f6dc3, ad20b8ee-a106-4c89-9ccc-91258838481c, 838a3d28-329a-4b6c-8cd9-08ff5b17eb62, aab44c1e-6924-4bcb-99ba-2150d705bcf2, 21d88c87-3b3a-4cf1-8846-510f66b7518c, f7893ba2-47da-4788-8617-2bad8a03cfee, 2465fa28-39f3-4962-81c4-d2908d0c2f82, 229e6fa4-1d53-4ee7-8ca7-3a967df85156, 4d3797f1-cf8a-4aba-bc2a-768eab3282b2, 948c1e6e-27da-4316-b29b-d97ab25fb6e9, 4d3028d6-1356-4399-969b-a6fa5b3939f0, 59a3f369-864c-4c84-962a-a6597de33870, 6376c81f-1f6d-4198-bfb0-b4ad2a667ed8, 2b3b4728-30ba-4dd7-a55a-3b78b9903561, 54f2dda5-9327-4172-8340-4f43c487811b, 1b532ada-8a0a-49cf-ac16-a848d0b9d92d, c4f58cc3-9b1d-4ad6-9b5f-4e9e01271b3f, 898e5e71-cfe2-4a30-b944-b7bb0fb0b098, 071c76b0-9c3e-4fd3-b411-22e5eae8d579, b92f7085-a699-4913-a0d9-98f1906b524d, 9c68518c-a54e-4ea7-aa97-a0a744b2b7a5, 053416a9-3daf-446b-b764-fa8ade0cfebc, a1524273-b10d-4afd-9926-54e01fe24b06, 49e91dc8-11b9-4fcf-9fd4-21d0382b811f, b37fcdb5-9b44-4b6b-807e-82a4bfb74fd4

## Decisions

### Times are converted to UTC

Local time repeats or skips an hour across the date line.

Source Sessions: 0d851145-5836-4d2f-8bb1-b4a9e37f6dc3

### No automatic merge of drafts

A merge would drop one side.

Source Sessions: 229e6fa4-1d53-4ee7-8ca7-3a967df85156

### Batched index rebuild

Rebuilding at once stops search.

Source Sessions: 948c1e6e-27da-4316-b29b-d97ab25fb6e9, 4d3028d6-1356-4399-969b-a6fa5b3939f0

### Cache and drafts in a local folder

Both projects must work offline.

Source Sessions: 2465fa28-39f3-4962-81c4-d2908d0c2f82, c4f58cc3-9b1d-4ad6-9b5f-4e9e01271b3f

## Status / open items

### Open items

Open the export on Windows; resume offline routes; tall image preview; cause of the stalled batch.

Source Sessions: aab44c1e-6924-4bcb-99ba-2150d705bcf2, 071c76b0-9c3e-4fd3-b411-22e5eae8d579, 1b532ada-8a0a-49cf-ac16-a848d0b9d92d, 4d3028d6-1356-4399-969b-a6fa5b3939f0

## Original report sources (including hidden sections)
- b37fcdb5-9b44-4b6b-807e-82a4bfb74fd4
- 1b532ada-8a0a-49cf-ac16-a848d0b9d92d
- 49e91dc8-11b9-4fcf-9fd4-21d0382b811f
- f7893ba2-47da-4788-8617-2bad8a03cfee
- 9c68518c-a54e-4ea7-aa97-a0a744b2b7a5
- 4d3028d6-1356-4399-969b-a6fa5b3939f0
- 071c76b0-9c3e-4fd3-b411-22e5eae8d579
- 54f2dda5-9327-4172-8340-4f43c487811b
- 59a3f369-864c-4c84-962a-a6597de33870
- a1524273-b10d-4afd-9926-54e01fe24b06 — voided
- 053416a9-3daf-446b-b764-fa8ade0cfebc
- 948c1e6e-27da-4316-b29b-d97ab25fb6e9
- 21d88c87-3b3a-4cf1-8846-510f66b7518c
- 2b3b4728-30ba-4dd7-a55a-3b78b9903561
- aab44c1e-6924-4bcb-99ba-2150d705bcf2
- 229e6fa4-1d53-4ee7-8ca7-3a967df85156
- b92f7085-a699-4913-a0d9-98f1906b524d
- 838a3d28-329a-4b6c-8cd9-08ff5b17eb62
- ad20b8ee-a106-4c89-9ccc-91258838481c
- 898e5e71-cfe2-4a30-b944-b7bb0fb0b098
- 6376c81f-1f6d-4198-bfb0-b4ad2a667ed8
- 0d851145-5836-4d2f-8bb1-b4a9e37f6dc3
- 4d3797f1-cf8a-4aba-bc2a-768eab3282b2
- 2988ca8f-c9d6-450a-a2c0-7ed08769eb3d
- c4f58cc3-9b1d-4ad6-9b5f-4e9e01271b3f
- 2465fa28-39f3-4962-81c4-d2908d0c2f82
- 7757c0a4-8e1f-4905-8c2c-e8e6727dbd3c
