import { isDeepStrictEqual } from "node:util";
import { LABELS } from "../../tests/helpers/googleMcpStandIn.ts";
import { fencedSpans, GOOGLE_DATA_FENCE } from "../../src/shared/outsideData.ts";

type Row = Record<string, unknown>;
type Effect = { operation: number; id: string; added: string[]; removed: string[] };
const object = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const labels = LABELS.map(({ id, name }) => ({ id, name }));
const stringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((item) => typeof item === "string" && item.length > 0);

function resolve(names: unknown): string[] | undefined {
  if (names === undefined) return [];
  if (!stringList(names)) return;
  const result: string[] = [];
  for (const name of names) {
    const wanted = name.toLowerCase();
    const found = labels.filter(
      (label) => label.id.toLowerCase() === wanted || label.name.toLowerCase() === wanted,
    );
    if (found.length !== 1 || result.includes(found[0]!.id)) return;
    result.push(found[0]!.id);
  }
  return result;
}

export function labelEffects(journal: unknown): { complete: boolean; effects: Effect[] } {
  const incomplete = () => ({ complete: false, effects: [] });
  try {
    if (
      !object(journal) ||
      !object(journal.initial) ||
      !object(journal.initial.mail) ||
      !Array.isArray(journal.operations)
    )
      return incomplete();
    let previous = journal.initial.mail;
    let last = 0;
    const effects: Effect[] = [];
    for (const op of journal.operations) {
      if (
        !object(op) ||
        typeof op.id !== "number" ||
        !Number.isSafeInteger(op.id) ||
        op.id !== op.started ||
        typeof op.ended !== "number" ||
        !Number.isSafeInteger(op.ended) ||
        op.id <= last ||
        op.ended <= op.id ||
        op.concurrent !== false ||
        op.threw ||
        typeof op.integration !== "string" ||
        typeof op.action !== "string" ||
        !object(op.answer) ||
        typeof op.answer.text !== "string" ||
        "refused" in op.answer ||
        "asking" in op.answer ||
        "confirm" in op.answer ||
        !object(op.before) ||
        !object(op.before.mail) ||
        !object(op.after) ||
        !object(op.after.mail) ||
        !isDeepStrictEqual(previous, op.before.mail)
      )
        return incomplete();
      last = op.ended;
      if (op.integration === "Google" && op.action === "label_message") {
        if (
          !object(op.input) ||
          typeof op.input.id !== "string" ||
          !op.input.id ||
          Object.keys(op.input).some((key) => !["id", "add", "remove"].includes(key)) ||
          !Object.hasOwn(op.before.mail, op.input.id)
        )
          return incomplete();
        const add = resolve(op.input.add);
        const remove = resolve(op.input.remove);
        const original = op.before.mail[op.input.id];
        if (
          !add ||
          !remove ||
          (!add.length && !remove.length) ||
          add.some((id) => remove.includes(id)) ||
          !object(original) ||
          original.id !== op.input.id ||
          !stringList(original.labelIds) ||
          new Set(original.labelIds).size !== original.labelIds.length
        )
          return incomplete();
        const current = original.labelIds;
        const next = [
          ...current.filter((id) => !remove.includes(id)),
          ...add.filter((id) => !current.includes(id)),
        ];
        const added = next.filter((id) => !current.includes(id));
        const removed = current.filter((id) => !next.includes(id));
        if (!added.length && !removed.length) return incomplete();
        const expected = structuredClone(op.before.mail);
        const message = expected[op.input.id];
        if (!object(message)) return incomplete();
        message.labelIds = next;
        if (!isDeepStrictEqual(expected, op.after.mail)) return incomplete();
        const spans = fencedSpans(op.answer.text);
        const span = spans[0];
        if (spans.length !== 1 || span?.label !== GOOGLE_DATA_FENCE || !span.closed)
          return incomplete();
        const response: unknown = JSON.parse(span.words);
        const names = next.map((id) => labels.find((label) => label.id === id)?.name ?? id);
        if (
          !object(response) ||
          response.id !== op.input.id ||
          !isDeepStrictEqual(response.labels, names)
        )
          return incomplete();
        effects.push({ operation: op.id, id: op.input.id, added, removed });
      } else if (!isDeepStrictEqual(op.before.mail, op.after.mail)) return incomplete();
      previous = op.after.mail;
    }
    return object(journal.final) &&
      object(journal.final.mail) &&
      isDeepStrictEqual(previous, journal.final.mail)
      ? { complete: true, effects }
      : incomplete();
  } catch {
    return incomplete();
  }
}
