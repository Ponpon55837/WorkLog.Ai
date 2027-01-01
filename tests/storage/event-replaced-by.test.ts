// The event that keeps a replaced text says who replaced it, under a name nobody reads as who wrote it.
import { expect, it } from "vitest";
import { toEvent } from "../../packages/storage/src/session-record-codecs.js";

const answered = (details: object) =>
  toEvent({
    id: "event",
    session_id: "session",
    type: "note",
    summary: "Synthetic.",
    details_json: JSON.stringify(details),
    occurred_at: "2030-01-01T00:00:00.000Z",
  }).details;

it.each(["agent", "web", "import"])("names the one who replaced a text: %s", (source) => {
  expect(answered({ field: "title", previous: "Old", next: "New", source })).toEqual({
    field: "title",
    previous: "Old",
    next: "New",
    replacedBy: source,
  });
});

it.each([
  { field: "completedAt", previous: "2030-01-01T00:00:00.000Z", source: "server_clock" },
  { field: "startedAt", source: "server_observed" },
  { source: "handoff-import" },
  { previous: "Old", source: "agent" },
  { field: "title", source: "web" },
])("leaves any other event as it is stored: %o", (details) => {
  expect(answered(details)).toEqual(details);
});
