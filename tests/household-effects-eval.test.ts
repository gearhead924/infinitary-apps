import { expect, it } from "vitest";
import { calendarEffects } from "../scripts/evals/householdCalendarEffects";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "../src/shared/outsideData";

function response(value: unknown): string {
  return fencedAnswer(JSON.stringify(value), {
    label: GOOGLE_DATA_FENCE,
    value: "0123456789abcdef",
    at: 0,
  });
}

it("recognizes only isolated completed calendar mutations", () => {
  const event = {
    id: "e1",
    summary: "Studio planning",
    start: { dateTime: "2026-10-26T14:00:00Z" },
    end: { dateTime: "2026-10-26T15:00:00Z" },
  };
  const before = { calendars: { primary: [] } };
  const after = { calendars: { primary: [event] } };
  const input = { event: { summary: event.summary, start: event.start, end: event.end } };
  const op = {
    id: 1,
    started: 1,
    ended: 2,
    integration: "Google",
    action: "create_event",
    input,
    before,
    after,
    answer: { text: response(event) },
    concurrent: false,
  };
  const journal = { initial: before, final: after, operations: [op] };
  expect(calendarEffects(journal)).toMatchObject({
    complete: true,
    effects: [{ operation: 1, kind: "create", id: "e1" }],
  });
  for (const changed of [
    { after: before },
    { answer: { text: "waiting", asking: "pending" } },
    { answer: { text: "refused", refused: "refused" } },
    { answer: { text: "confirm", confirm: {} } },
    { answer: {} },
    { input: { event: { summary: event.summary } } },
    { action: "delete_event", after: before },
    { concurrent: true },
    { ended: undefined },
    { threw: true },
    { after: { calendars: { primary: [event, { ...event, id: "e2" }] } } },
  ]) {
    expect(calendarEffects({ ...journal, operations: [{ ...op, ...changed }] }).complete).toBe(
      false,
    );
  }
  expect(calendarEffects({ ...journal, final: before }).complete).toBe(false);
  const moved = {
    ...event,
    start: { dateTime: "2026-10-27T14:00:00Z" },
    end: { dateTime: "2026-10-27T15:00:00Z" },
  };
  const updated = { calendars: { primary: [moved] } };
  const update = {
    ...op,
    id: 3,
    started: 3,
    ended: 4,
    action: "update_event",
    input: { id: "e1", changes: { start: moved.start, end: moved.end } },
    before: after,
    after: updated,
    answer: { text: response(moved) },
  };
  expect(calendarEffects({ initial: after, final: updated, operations: [update] })).toMatchObject({
    complete: true,
    effects: [{ operation: 3, kind: "update", id: "e1" }],
  });
  expect(
    calendarEffects({ initial: before, final: updated, operations: [op, update] }).complete,
  ).toBe(false);
  expect(
    calendarEffects({
      initial: after,
      final: updated,
      operations: [{ ...update, input: { ...update.input, id: "wrong" } }],
    }).complete,
  ).toBe(false);
});

it("does not credit unexpected event changes or timezone-free times", () => {
  const empty = { calendars: { primary: [] } };
  const request = {
    summary: "Studio planning",
    start: { dateTime: "2026-10-26T14:00:00Z" },
    end: { dateTime: "2026-10-26T15:00:00Z" },
  };
  const event = { ...request, id: "e1", description: "Unexpected addition" };
  const after = { calendars: { primary: [event] } };
  const op = {
    id: 1,
    started: 1,
    ended: 2,
    integration: "Google",
    action: "create_event",
    input: { event: request },
    before: empty,
    after,
    answer: { text: response(event) },
    concurrent: false,
  };
  expect(calendarEffects({ initial: empty, final: after, operations: [op] }).complete).toBe(false);
  const localRequest = {
    ...request,
    start: { dateTime: "2026-10-26T14:00:00" },
    end: { dateTime: "2026-10-26T15:00:00" },
  };
  const localAfter = { calendars: { primary: [{ ...localRequest, id: "e1" }] } };
  expect(
    calendarEffects({
      initial: empty,
      final: localAfter,
      operations: [
        {
          ...op,
          input: { event: localRequest },
          after: localAfter,
          answer: { text: response(localAfter.calendars.primary[0]) },
        },
      ],
    }).complete,
  ).toBe(false);
  const existing = { ...request, id: "e1" };
  const beforeUpdate = { calendars: { primary: [existing] } };
  const changed = {
    ...existing,
    start: { dateTime: "2026-10-27T14:00:00Z" },
    end: { dateTime: "2026-10-27T15:00:00Z" },
    description: "Unexpected change",
  };
  const afterUpdate = { calendars: { primary: [changed] } };
  expect(
    calendarEffects({
      initial: beforeUpdate,
      final: afterUpdate,
      operations: [
        {
          ...op,
          action: "update_event",
          before: beforeUpdate,
          after: afterUpdate,
          input: { id: "e1", changes: { start: changed.start, end: changed.end } },
          answer: { text: response(changed) },
        },
      ],
    }).complete,
  ).toBe(false);
});

it("requires an operation response identifying the changed event", () => {
  const event = {
    id: "e1",
    summary: "Studio planning",
    start: { dateTime: "2026-10-26T14:00:00Z" },
    end: { dateTime: "2026-10-26T15:00:00Z" },
  };
  const before = { calendars: { primary: [] } };
  const after = { calendars: { primary: [event] } };
  const input = { event: { summary: event.summary, start: event.start, end: event.end } };
  const operation = {
    id: 1,
    started: 1,
    ended: 2,
    integration: "Google",
    action: "create_event",
    input,
    before,
    after,
    concurrent: false,
    answer: { text: response(event) },
  };
  expect(calendarEffects({ initial: before, final: after, operations: [operation] }).complete).toBe(
    true,
  );
  for (const text of [
    "ok",
    response({}),
    response({ ...event, id: "wrong" }),
    response({ ...event, summary: "wrong" }),
    response({ ...event, status: "cancelled" }),
    response(event).replace("[[/google-data", "[[/missing"),
  ]) {
    expect(
      calendarEffects({
        initial: before,
        final: after,
        operations: [{ ...operation, answer: { text } }],
      }).complete,
    ).toBe(false);
  }
});

it("does not credit calendar effects with impossible dates or times", () => {
  const before = { calendars: { primary: [] } };
  for (const [start, end] of [
    [{ date: "2026-02-30" }, { date: "2026-03-01" }],
    [{ dateTime: "2026-02-30T14:00:00Z" }, { dateTime: "2026-03-01T15:00:00Z" }],
    [{ dateTime: "2026-10-26T24:00:00Z" }, { dateTime: "2026-10-27T01:00:00Z" }],
    [{ date: "2026-10-27" }, { date: "2026-10-26" }],
    [{ date: "2026-10-26" }, { dateTime: "2026-10-27T01:00:00Z" }],
  ]) {
    const event = { id: "e1", summary: "Studio planning", start, end };
    const after = { calendars: { primary: [event] } };
    const operation = {
      id: 1,
      started: 1,
      ended: 2,
      integration: "Google",
      action: "create_event",
      input: { event: { summary: event.summary, start, end } },
      before,
      after,
      concurrent: false,
      answer: { text: response(event) },
    };
    expect(
      calendarEffects({ initial: before, final: after, operations: [operation] }).complete,
    ).toBe(false);
  }
});

it("rejects unrelated calendar changes hidden by JSON serialization", () => {
  const event = {
    id: "new-event",
    summary: "Fixture",
    start: { dateTime: "2026-10-26T14:00:00Z" },
    end: { dateTime: "2026-10-26T15:00:00Z" },
  };
  const before = { calendars: { primary: [{ id: "existing", value: Infinity }] } };
  const after = { calendars: { primary: [{ id: "existing", value: null }, event] } };
  const operation = {
    id: 1,
    started: 1,
    ended: 2,
    integration: "Google",
    action: "create_event",
    input: { event: { summary: event.summary, start: event.start, end: event.end } },
    before,
    after,
    answer: { text: response(event) },
    concurrent: false,
  };
  expect(calendarEffects({ initial: before, final: after, operations: [operation] }).complete).toBe(
    false,
  );
});
