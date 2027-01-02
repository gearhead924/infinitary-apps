const DAY = 86_400_000;
const ISO_DAY = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2}(?::\d{2})?)?$/;
const TEMPLATE = /\{\{(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2})?(?:\|([^}]*))?\}\}/g;

function dateOf(day: string): Date {
  const date = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== day)
    throw new Error("Invalid evaluation date");
  return date;
}

function shiftDay(day: string, days: number): string {
  return new Date(dateOf(day).valueOf() + days * DAY).toISOString().slice(0, 10);
}

function format(day: string, time: string | undefined, pattern: string): string {
  const date = dateOf(day);
  const month = date.getUTCMonth() + 1;
  const dom = date.getUTCDate();
  const values: Record<string, string> = {
    Y: String(date.getUTCFullYear()),
    y: String(date.getUTCFullYear()).slice(-2),
    m: String(month).padStart(2, "0"),
    d: String(dom).padStart(2, "0"),
    "-m": String(month),
    "-d": String(dom),
    b: new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" }).format(date),
    B: new Intl.DateTimeFormat("en-US", { month: "long", timeZone: "UTC" }).format(date),
    a: new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: "UTC" }).format(date),
    A: new Intl.DateTimeFormat("en-US", { weekday: "long", timeZone: "UTC" }).format(date),
    H: time?.slice(1, 3) ?? "00",
    M: time?.slice(4, 6) ?? "00",
    "%": "%",
  };
  if (/%(?!-?[A-Za-z%])/.test(pattern)) throw new Error("Unsupported evaluation date format");
  return pattern.replace(/%(-?[A-Za-z%])/g, (_match, token: string) => {
    if (!(token in values)) throw new Error("Unsupported evaluation date format");
    return values[token]!;
  });
}

export function householdInstant(local: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(local);
  if (!match) throw new Error("Invalid local evaluation time");
  const [, year, month, day, hour, minute, second = "00"] = match;
  dateOf(`${year}-${month}-${day}`);
  const target = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const parts = (at: number) =>
    Object.fromEntries(formatter.formatToParts(at).map(({ type, value }) => [type, value]));
  let instant = target;
  for (let i = 0; i < 2; i++) {
    const p = parts(instant);
    const represented = Date.UTC(
      Number(p.year),
      Number(p.month) - 1,
      Number(p.day),
      Number(p.hour),
      Number(p.minute),
      Number(p.second),
    );
    instant += target - represented;
  }
  const p = parts(instant);
  if (
    `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}` !==
    `${year}-${month}-${day}T${hour}:${minute}:${second}`
  )
    throw new Error("The local evaluation time does not exist");
  return new Date(instant).toISOString();
}

export function shiftHouseholdCase<T>(input: T, now: string, today: string): T {
  const source = dateOf(now.slice(0, 10));
  const target = dateOf(today);
  const days = 7 * Math.max(0, Math.ceil((target.valueOf() - source.valueOf()) / (7 * DAY)));
  const walk = (value: unknown, key?: string): unknown => {
    if (Array.isArray(value)) return value.map((entry) => walk(entry, key));
    if (value && typeof value === "object")
      return Object.fromEntries(
        Object.entries(value).map(([name, entry]) => [walk(name), walk(entry, name)]),
      );
    if (typeof value !== "string") return value;
    const rendered = value.replace(
      TEMPLATE,
      (_match, day: string, time: string | undefined, pattern: string | undefined) => {
        const shifted = shiftDay(day, days);
        return pattern ? format(shifted, time, pattern) : shifted + (time ?? "");
      },
    );
    if (rendered.includes("{{") || rendered.includes("}}"))
      throw new Error("Invalid evaluation date template");
    const iso = ISO_DAY.exec(rendered);
    return iso &&
      rendered === value &&
      key &&
      ["now", "received", "start", "end", "date"].includes(key)
      ? shiftDay(iso[1]!, days) + (iso[2] ?? "")
      : rendered;
  };
  return walk(input) as T;
}
