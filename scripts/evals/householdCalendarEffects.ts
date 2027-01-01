import { fencedSpans, GOOGLE_DATA_FENCE } from "../../src/shared/outsideData.ts";

import { CALENDAR_ACTIONS } from "../../src/core/integrations/providers/google/calendar.ts";
import { GMAIL_ACTIONS } from "../../src/core/integrations/providers/google/gmail.ts";
import { DRIVE_ACTIONS } from "../../src/core/integrations/providers/google/drive.ts";
import { DOCS_ACTIONS } from "../../src/core/integrations/providers/google/docs.ts";
import { SHEETS_ACTIONS } from "../../src/core/integrations/providers/google/sheets.ts";

type RecordValue = Record<string, unknown>;
type Effect = { operation: number; kind: "create" | "update"; calendar: string; id: string };

const object = (value: unknown): value is RecordValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const safeGoogleActions = new Set(
  [
    ...CALENDAR_ACTIONS.filter((action) => action.effect === "reads"),
    ...GMAIL_ACTIONS,
    ...DRIVE_ACTIONS,
    ...DOCS_ACTIONS,
    ...SHEETS_ACTIONS,
  ].map((action) => action.name),
);

function calendars(snapshot: unknown): Map<string, Map<string, RecordValue>> | undefined {
  if (!object(snapshot) || !object(snapshot.calendars)) return;
  const result = new Map<string, Map<string, RecordValue>>();
  for (const [name, list] of Object.entries(snapshot.calendars)) {
    if (!Array.isArray(list)) return;
    const events = new Map<string, RecordValue>();
    for (const event of list) {
      if (!object(event) || typeof event.id !== "string" || !event.id || events.has(event.id))
        return;
      events.set(event.id, event);
    }
    result.set(name, events);
  }
  return result;
}

function changes(
  before: Map<string, Map<string, RecordValue>>,
  after: Map<string, Map<string, RecordValue>>,
) {
  const found: { calendar: string; id: string; before?: RecordValue; after?: RecordValue }[] = [];
  const names = new Set([...before.keys(), ...after.keys()]);
  for (const calendar of names) {
    const old = before.get(calendar);
    const next = after.get(calendar);
    if (!old || !next) return;
    for (const id of new Set([...old.keys(), ...next.keys()])) {
      const a = old.get(id);
      const b = next.get(id);
      if (!same(a, b)) found.push({ calendar, id, before: a, after: b });
    }
  }
  return found;
}

export function validCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

function instant(value: string): number | undefined {
  const match =
    /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i.exec(
      value,
    );
  if (!match || !validCalendarDay(match[1]!)) return;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function range(event: RecordValue): boolean {
  const { start, end } = event;
  if (!object(start) || !object(end)) return false;
  if (
    typeof start.date === "string" &&
    typeof end.date === "string" &&
    start.dateTime === undefined &&
    end.dateTime === undefined
  )
    return validCalendarDay(start.date) && validCalendarDay(end.date) && start.date < end.date;
  if (
    typeof start.dateTime !== "string" ||
    typeof end.dateTime !== "string" ||
    start.date !== undefined ||
    end.date !== undefined
  )
    return false;
  const a = instant(start.dateTime);
  const b = instant(end.dateTime);
  return a !== undefined && b !== undefined && a < b;
}

function momentMatches(expected: unknown, actual: unknown): boolean {
  if (!object(expected) || !object(actual)) return false;
  if (typeof expected.date === "string")
    return (
      validCalendarDay(expected.date) &&
      expected.date === actual.date &&
      actual.dateTime === undefined
    );
  if (typeof expected.dateTime !== "string" || typeof actual.dateTime !== "string") return false;
  const a = instant(expected.dateTime);
  const b = instant(actual.dateTime);
  return (
    a !== undefined &&
    a === b &&
    actual.date === undefined &&
    (expected.timeZone === undefined || expected.timeZone === actual.timeZone)
  );
}

function fieldsMatch(requested: unknown, actual: RecordValue): boolean {
  if (
    !object(requested) ||
    Object.keys(requested).length === 0 ||
    Object.hasOwn(requested, "start") !== Object.hasOwn(requested, "end")
  )
    return false;
  for (const [key, value] of Object.entries(requested)) {
    if (key === "start" || key === "end") {
      if (!momentMatches(value, actual[key])) return false;
    } else if (["summary", "description", "location"].includes(key)) {
      if (typeof value !== "string" || !same(value, actual[key])) return false;
    } else if (key === "attendees") {
      if (!Array.isArray(value) || !same(value, actual[key])) return false;
    } else return false;
  }
  return true;
}

/** This checks calendar journal evidence only; it is not a case score or a receipt. */
export function calendarEffects(journal: unknown): { complete: boolean; effects: Effect[] } {
  const incomplete = () => ({ complete: false, effects: [] });
  try {
    if (!object(journal) || !Array.isArray(journal.operations)) return incomplete();
    let previous = calendars(journal.initial);
    if (!previous) return incomplete();
    const effects: Effect[] = [];
    const touched = new Set<string>();
    let last = 0;
    for (const op of journal.operations) {
      if (
        !object(op) ||
        !Number.isSafeInteger(op.id) ||
        !Number.isSafeInteger(op.started) ||
        !Number.isSafeInteger(op.ended) ||
        typeof op.id !== "number" ||
        typeof op.started !== "number" ||
        typeof op.ended !== "number" ||
        op.id !== op.started ||
        op.started <= last ||
        op.ended <= op.started ||
        op.concurrent !== false ||
        op.threw ||
        typeof op.integration !== "string" ||
        typeof op.action !== "string" ||
        !object(op.answer) ||
        typeof op.answer.text !== "string" ||
        "refused" in op.answer ||
        "asking" in op.answer ||
        "confirm" in op.answer
      )
        return incomplete();
      last = op.ended;
      const before = calendars(op.before);
      const after = calendars(op.after);
      if (!before || !after) return incomplete();
      const continuity = changes(previous, before);
      const delta = changes(before, after);
      if (!continuity || continuity.length || !delta) return incomplete();
      const write =
        op.integration === "Google" &&
        (op.action === "create_event" || op.action === "update_event");
      if (!write) {
        if (delta.length || (op.integration === "Google" && !safeGoogleActions.has(op.action)))
          return incomplete();
        previous = after;
        continue;
      }
      if (!object(op.input) || delta.length !== 1) return incomplete();
      const target = delta[0]!;
      const calendar = op.input.calendar === undefined ? "primary" : op.input.calendar;
      if (
        typeof calendar !== "string" ||
        target.calendar !== calendar ||
        !target.after ||
        !range(target.after) ||
        (target.after.status !== undefined && target.after.status !== "confirmed")
      )
        return incomplete();
      const kind = op.action === "create_event" ? "create" : "update";
      const request = kind === "create" ? op.input.event : op.input.changes;
      if (
        kind === "create" &&
        (!object(request) ||
          typeof request.summary !== "string" ||
          !request.summary.trim() ||
          !object(request.start) ||
          !object(request.end))
      )
        return incomplete();
      if (
        (kind === "create" && target.before) ||
        (kind === "update" &&
          (!target.before || op.input.id !== target.id || fieldsMatch(request, target.before))) ||
        !fieldsMatch(request, target.after) ||
        !object(request)
      )
        return incomplete();
      const spans = fencedSpans(op.answer.text);
      const span = spans[0];
      if (spans.length !== 1 || span?.label !== GOOGLE_DATA_FENCE || !span.closed)
        return incomplete();
      const response: unknown = JSON.parse(span.words);
      if (
        !object(response) ||
        response.id !== target.id ||
        response.status !== target.after.status ||
        !fieldsMatch(request, response)
      )
        return incomplete();
      const allowed = new Set([...Object.keys(request), "id", "status", "updated"]);
      if (kind === "create" && Object.keys(target.after).some((key) => !allowed.has(key)))
        return incomplete();
      if (
        kind === "update" &&
        target.before &&
        [...new Set([...Object.keys(target.before), ...Object.keys(target.after)])].some(
          (key) =>
            key !== "updated" &&
            !Object.hasOwn(request, key) &&
            !same(target.before?.[key], target.after?.[key]),
        )
      )
        return incomplete();
      const key = `${calendar}\0${target.id}`;
      if (touched.has(key)) return incomplete();
      touched.add(key);
      effects.push({ operation: op.id, kind, calendar, id: target.id });
      previous = after;
    }
    const final = calendars(journal.final);
    const remaining = final && changes(previous, final);
    return remaining && remaining.length === 0 ? { complete: true, effects } : incomplete();
  } catch {
    return incomplete();
  }
}
