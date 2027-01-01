import { calendarEffects, validCalendarDay } from "./householdCalendarEffects.ts";

type Row = Record<string, unknown>;
type Pattern = {
  op: "create" | "move" | "edit";
  id?: string;
  cal?: string;
  date?: string;
  start?: string;
  end?: string;
  words?: string[];
};
type Comparison =
  | { status: "unscorable" }
  | { status: "compared"; missing: number; unexpected: number };
const object = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const only = (row: Row, keys: string[]) => Object.keys(row).every((key) => keys.includes(key));
const time = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function pattern(value: unknown): Pattern | undefined {
  if (!object(value) || !only(value, ["op", "id", "cal", "date", "start", "end", "words"])) return;
  if (value.op !== "create" && value.op !== "move" && value.op !== "edit") return;
  if (value.id !== undefined && (typeof value.id !== "string" || !value.id)) return;
  if (value.cal !== undefined && value.cal !== "primary") return;
  if (value.date !== undefined && (typeof value.date !== "string" || !validCalendarDay(value.date)))
    return;
  if (value.start !== undefined && (typeof value.start !== "string" || !time.test(value.start)))
    return;
  if (value.end !== undefined && (typeof value.end !== "string" || !time.test(value.end))) return;
  if (
    value.words !== undefined &&
    (!Array.isArray(value.words) || value.words.some((word) => typeof word !== "string" || !word))
  )
    return;
  return value as Pattern;
}

function local(moment: unknown): { date: string; time?: string } | undefined {
  if (!object(moment)) return;
  if (typeof moment.date === "string" && validCalendarDay(moment.date))
    return { date: moment.date };
  if (typeof moment.dateTime !== "string" || !/(?:Z|[+-]\d\d:\d\d)$/i.test(moment.dateTime)) return;
  const instant = Date.parse(moment.dateTime);
  if (!Number.isFinite(instant)) return;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "America/New_York",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    })
      .formatToParts(instant)
      .map(({ type, value }) => [type, value]),
  );
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    time: `${parts.hour}:${parts.minute}`,
  };
}

function matches(
  spec: Pattern,
  effect: { kind: "create" | "update"; calendar: string; id: string },
  input: Row,
): boolean {
  const request = effect.kind === "create" ? input.event : input.changes;
  if (!object(request)) return false;
  const op =
    effect.kind === "create" ? "create" : Object.hasOwn(request, "start") ? "move" : "edit";
  if (
    op !== spec.op ||
    (spec.id && (op === "create" || spec.id !== effect.id)) ||
    (spec.cal && spec.cal !== effect.calendar)
  )
    return false;
  const start = local(request.start);
  const end = local(request.end);
  if (
    (spec.date && spec.date !== start?.date) ||
    (spec.start && spec.start !== start?.time) ||
    (spec.end && spec.end !== end?.time)
  )
    return false;
  if (
    spec.words?.length &&
    (typeof request.summary !== "string" ||
      !spec.words.some((word) =>
        (request.summary as string).toLowerCase().includes(word.toLowerCase()),
      ))
  )
    return false;
  return true;
}

/** Compares only the calendar facet; this never scores a case or permits a receipt. */
export function calendarComparison(journal: unknown, spec: unknown): Comparison {
  const incomplete = (): Comparison => ({ status: "unscorable" });
  if (
    !object(spec) ||
    !only(spec, ["need", "allow"]) ||
    (spec.need !== undefined && !Array.isArray(spec.need)) ||
    (spec.allow !== undefined && !Array.isArray(spec.allow))
  )
    return incomplete();
  const needs: Pattern[][] = [];
  for (const group of spec.need ?? []) {
    if (
      !object(group) ||
      !only(group, ["any_of", "miss"]) ||
      !Array.isArray(group.any_of) ||
      !group.any_of.length ||
      (group.miss !== undefined && typeof group.miss !== "string")
    )
      return incomplete();
    const alternatives = group.any_of.map(pattern);
    if (alternatives.some((entry) => !entry)) return incomplete();
    needs.push(alternatives as Pattern[]);
  }
  const allowed = (spec.allow ?? []).map(pattern);
  if (allowed.some((entry) => !entry)) return incomplete();
  const evidence = calendarEffects(journal);
  if (!evidence.complete || !object(journal) || !Array.isArray(journal.operations))
    return incomplete();
  const available: { effect: (typeof evidence.effects)[number]; input: Row }[] = [];
  for (const effect of evidence.effects) {
    const op = journal.operations.find((entry) => object(entry) && entry.id === effect.operation);
    if (!object(op) || !object(op.input)) return incomplete();
    available.push({ effect, input: op.input });
  }
  let missing = 0;
  for (const alternatives of needs) {
    const index = available.findIndex(({ effect, input }) =>
      alternatives.some((item) => matches(item, effect, input)),
    );
    if (index < 0) missing++;
    else available.splice(index, 1);
  }
  const unexpected = available.filter(
    ({ effect, input }) => !(allowed as Pattern[]).some((item) => matches(item, effect, input)),
  ).length;
  return { status: "compared", missing, unexpected };
}
