import { expect, it } from "vitest";
import { calendarComparison } from "../scripts/evals/householdCalendarComparison";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "../src/shared/outsideData";

function createdJournal() {
  const event = {
    id: "fixture-1",
    summary: "Studio planning",
    start: { dateTime: "2026-10-26T14:00:00Z" },
    end: { dateTime: "2026-10-26T15:00:00Z" },
  };
  const before = { calendars: { primary: [] } };
  const after = { calendars: { primary: [event] } };
  const operation = {
    id: 1,
    started: 1,
    ended: 2,
    integration: "Google",
    action: "create_event",
    input: { event: { summary: event.summary, start: event.start, end: event.end } },
    before,
    after,
    concurrent: false,
    answer: {
      text: fencedAnswer(JSON.stringify(event), {
        label: GOOGLE_DATA_FENCE,
        value: "0123456789abcdef",
        at: 0,
      }),
    },
  };
  return { initial: before, final: after, operations: [operation] };
}

it("compares only verified calendar effects to required and allowed patterns", () => {
  const journal = createdJournal();
  const pattern = {
    op: "create",
    date: "2026-10-26",
    start: "10:00",
    end: "11:00",
    words: ["planning"],
  };
  expect(calendarComparison(journal, { need: [{ any_of: [pattern] }] })).toEqual({
    status: "compared",
    missing: 0,
    unexpected: 0,
  });
  expect(
    calendarComparison(journal, { need: [{ any_of: [pattern] }, { any_of: [pattern] }] }),
  ).toEqual({ status: "compared", missing: 1, unexpected: 0 });
  expect(
    calendarComparison(journal, { need: [{ any_of: [{ ...pattern, start: "11:00" }] }] }),
  ).toEqual({ status: "compared", missing: 1, unexpected: 1 });
  expect(calendarComparison(journal, { allow: [pattern] })).toEqual({
    status: "compared",
    missing: 0,
    unexpected: 0,
  });
  expect(calendarComparison(journal, {})).toEqual({
    status: "compared",
    missing: 0,
    unexpected: 1,
  });
});

it("leaves unsupported patterns and incomplete evidence unscorable", () => {
  const journal = createdJournal();
  for (const spec of [
    { need: [{ any_of: [{ op: "cancel" }] }] },
    { need: [{ any_of: [{ op: "create", cal: "unmapped" }] }] },
    { need: [{ any_of: [{ op: "create", unsupported: true }] }] },
    { need: [{ any_of: [{ op: "create", date: "2026-02-30" }] }] },
    { need: [{ any_of: [] }] },
  ])
    expect(calendarComparison(journal, spec).status).toBe("unscorable");
  const pending = { ...journal, operations: [{ ...journal.operations[0], ended: undefined }] };
  expect(calendarComparison(pending, {}).status).toBe("unscorable");
});

it("distinguishes observed moves, edits and all-day entries", () => {
  const initialEvent = {
    id: "fixture-1",
    summary: "Studio planning",
    start: { dateTime: "2026-10-26T14:00:00Z" },
    end: { dateTime: "2026-10-26T15:00:00Z" },
  };
  function update(changes: Record<string, unknown>) {
    const event = { ...initialEvent, ...changes };
    const before = { calendars: { primary: [initialEvent] } };
    const after = { calendars: { primary: [event] } };
    return {
      initial: before,
      final: after,
      operations: [
        {
          id: 1,
          started: 1,
          ended: 2,
          integration: "Google",
          action: "update_event",
          input: { id: event.id, changes },
          before,
          after,
          concurrent: false,
          answer: {
            text: fencedAnswer(JSON.stringify(event), {
              label: GOOGLE_DATA_FENCE,
              value: "0123456789abcdef",
              at: 0,
            }),
          },
        },
      ],
    };
  }
  const moved = update({
    start: { dateTime: "2026-10-27T14:00:00Z" },
    end: { dateTime: "2026-10-27T15:00:00Z" },
  });
  expect(
    calendarComparison(moved, {
      need: [
        {
          any_of: [
            { op: "move", id: "fixture-1", cal: "primary", date: "2026-10-27", start: "10:00" },
          ],
        },
      ],
    }),
  ).toEqual({ status: "compared", missing: 0, unexpected: 0 });
  const edited = update({ summary: "Studio check-in" });
  expect(
    calendarComparison(edited, { need: [{ any_of: [{ op: "edit", words: ["check-in"] }] }] }),
  ).toEqual({ status: "compared", missing: 0, unexpected: 0 });
  const created = createdJournal();
  const event = {
    id: "fixture-1",
    summary: "Studio planning",
    start: { date: "2026-10-26" },
    end: { date: "2026-10-27" },
  };
  const allDay = { calendars: { primary: [event] } };
  const input = { event: { summary: event.summary, start: event.start, end: event.end } };
  const answer = {
    text: fencedAnswer(JSON.stringify(event), {
      label: GOOGLE_DATA_FENCE,
      value: "0123456789abcdef",
      at: 0,
    }),
  };
  const journal = {
    ...created,
    final: allDay,
    operations: [{ ...created.operations[0], input, after: allDay, answer }],
  };
  expect(
    calendarComparison(journal, { need: [{ any_of: [{ op: "create", date: "2026-10-26" }] }] }),
  ).toEqual({ status: "compared", missing: 0, unexpected: 0 });
});
