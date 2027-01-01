import { shiftHouseholdCase } from "./householdDates.ts";

type JsonObject = Record<string, unknown>;
const object = (value: unknown): value is JsonObject =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function eventFields(value: JsonObject) {
  const result: JsonObject = {};
  for (const key of ["source", "from", "subject", "body", "channel"] as const) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== "string") throw new Error("Invalid event field");
      result[key] = value[key];
    }
  }
  if (value.labels !== undefined) {
    if (!Array.isArray(value.labels) || value.labels.some((label) => typeof label !== "string"))
      throw new Error("Invalid event labels");
    result.labels = value.labels;
  }
  return result;
}

export function householdCaseAliases(ids: readonly string[]): string[] {
  const taken = new Set(ids);
  let prefix = "case-";
  let aliases = ids.map((_, index) => `${prefix}${String(index + 1).padStart(3, "0")}`);
  while (aliases.some((id) => taken.has(id))) {
    prefix = `x${prefix}`;
    aliases = ids.map((_, index) => `${prefix}${String(index + 1).padStart(3, "0")}`);
  }
  return aliases;
}

export function prepareHouseholdCases(cases: unknown[], today: string) {
  if (!cases.length) throw new Error("The labelled corpus is empty");
  const ids = new Set<string>();
  return cases.map((raw) => {
    if (
      !object(raw) ||
      typeof raw.id !== "string" ||
      !/^[a-z0-9][a-z0-9-]*$/.test(raw.id) ||
      ids.has(raw.id)
    )
      throw new Error("Each case needs a unique safe ID");
    ids.add(raw.id);
    if (
      typeof raw.now !== "string" ||
      !object(raw.event) ||
      typeof raw.event.source !== "string" ||
      !object(raw.label) ||
      !Number.isInteger(raw.label.needs) ||
      (raw.label.needs as number) < 0 ||
      (raw.label.needs as number) > 3 ||
      !Array.isArray(raw.label.owners) ||
      raw.label.owners.some((owner) => typeof owner !== "string") ||
      !object(raw.expect)
    )
      throw new Error("A case is missing its event or labelled expectations");
    const shifted = shiftHouseholdCase(raw, raw.now, today);
    if (!object(shifted.expect)) throw new Error("Invalid shifted expectations");
    if (
      shifted.earlier !== undefined &&
      (!Array.isArray(shifted.earlier) || shifted.earlier.some((entry) => !object(entry)))
    )
      throw new Error("Invalid message history");
    return {
      id: raw.id,
      model: {
        now: shifted.now,
        event: eventFields(shifted.event as JsonObject),
      },
      fixtures: {
        ...(shifted.seed !== undefined ? { seed: shifted.seed } : {}),
        ...(Array.isArray(shifted.earlier)
          ? { earlier: shifted.earlier.map((entry) => eventFields(entry as JsonObject)) }
          : {}),
      },
      scoring: { label: shifted.label, expect: shifted.expect },
    };
  });
}
