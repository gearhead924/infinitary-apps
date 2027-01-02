import { isDeepStrictEqual } from "node:util";
import { fencedSpans, GOOGLE_DATA_FENCE } from "../../src/shared/outsideData.ts";

type Row = Record<string, unknown>;
type Cell = string | number | boolean | null;
type Effect = { operation: number; kind: "append" | "update"; id: string; range: string };
type Range = { tab: string; row: number; column: number; endRow: number; endColumn: number };
const object = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const same = isDeepStrictEqual;

function range(value: unknown, defaultTab: string): Range | undefined {
  if (typeof value !== "string") return;
  const match =
    /^(?:(?:'((?:[^']|'')*)'|([^!']+))!)?([A-Za-z]+)([1-9]\d*)(?::([A-Za-z]+)([1-9]\d*))?$/.exec(
      value,
    );
  if (!match) return;
  const column = (letters: string) =>
    [...letters.toUpperCase()].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  const row = Number(match[4]) - 1;
  const endRow = match[6] ? Number(match[6]) - 1 : row;
  const left = column(match[3]!);
  const right = match[5] ? column(match[5]) : left;
  if (row > 9999 || endRow > 9999 || left > 199 || right > 199 || endRow < row || right < left)
    return;
  return {
    tab: match[1]?.replaceAll("''", "'") ?? match[2] ?? defaultTab,
    row,
    column: left,
    endRow,
    endColumn: right,
  };
}

function typed(value: Cell): Cell {
  if (typeof value !== "string") return value;
  if (value.startsWith("'")) return value.slice(1);
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value);
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  const sum = /^=\s*(-?\d+(?:\.\d+)?)\s*\+\s*(-?\d+(?:\.\d+)?)$/.exec(value);
  return sum ? Number(sum[1]) + Number(sum[2]) : value;
}

function apply(files: Row, action: string, input: unknown, answer: unknown): string | undefined {
  if (
    !object(input) ||
    !object(answer) ||
    typeof input.id !== "string" ||
    !Object.hasOwn(files, input.id) ||
    answer.id !== input.id ||
    typeof answer.range !== "string" ||
    !Array.isArray(input.rows) ||
    input.rows.length === 0 ||
    input.rows.length > 5000
  )
    return;
  const allowed =
    action === "append_rows" ? ["id", "tab", "range", "rows"] : ["id", "range", "rows", "entered"];
  if (Object.keys(input).some((key) => !allowed.includes(key))) return;
  const rows = input.rows;
  if (
    !rows.some(
      (row) =>
        Array.isArray(row) &&
        row.some((cell) => cell !== null && (action !== "append_rows" || cell !== "")),
    )
  )
    return;
  if (
    rows.some(
      (row) =>
        !Array.isArray(row) ||
        row.length > 200 ||
        row.some(
          (cell: unknown) =>
            cell !== null &&
            typeof cell !== "string" &&
            typeof cell !== "boolean" &&
            (typeof cell !== "number" || !Number.isFinite(cell)),
        ),
    )
  )
    return;
  const file = files[input.id];
  if (
    !object(file) ||
    file.id !== input.id ||
    file.mimeType !== "application/vnd.google-apps.spreadsheet" ||
    !Array.isArray(file.tabs) ||
    file.tabs.length === 0
  )
    return;
  if (
    file.tabs.some(
      (tab: unknown) =>
        !object(tab) ||
        typeof tab.title !== "string" ||
        !Array.isArray(tab.rows) ||
        tab.rows.some((row: unknown) => !Array.isArray(row)),
    )
  )
    return;
  const first = file.tabs[0] as Row;
  const out = range(answer.range, first.title as string);
  if (!out) return;
  const tabs = file.tabs.filter((tab: Row) => tab.title === out.tab);
  if (tabs.length !== 1) return;
  const tab = tabs[0] as { rows: Cell[][] };
  let start: Range | undefined;
  if (action === "append_rows") {
    if ((typeof input.tab === "string") === (typeof input.range === "string")) return;
    if (typeof input.tab === "string") {
      if (input.tab !== out.tab) return;
      start = { tab: input.tab, row: 0, column: 0, endRow: 0, endColumn: 0 };
    } else if (typeof input.range === "string" && input.range === out.tab) {
      start = { tab: out.tab, row: 0, column: 0, endRow: 0, endColumn: 0 };
    } else start = range(input.range, first.title as string);
    if (!start || start.tab !== out.tab) return;
    let last = start.row - 1;
    tab.rows.forEach((row, index) => {
      if (index >= start!.row && row.some((cell) => cell !== null && cell !== "")) last = index;
    });
    start.row = last + 1;
    if (answer.rows !== rows.length) return;
  } else {
    if (input.entered !== undefined && input.entered !== "typed" && input.entered !== "exact")
      return;
    start = range(input.range, first.title as string);
    if (
      !start ||
      start.tab !== out.tab ||
      answer.cells !==
        rows.reduce((n: number, row: Cell[]) => n + row.filter((cell) => cell !== null).length, 0)
    )
      return;
  }
  const width = Math.max(1, ...rows.map((row: Cell[]) => row.length));
  if (
    out.row !== start.row ||
    out.column !== start.column ||
    out.endRow !== start.row + rows.length - 1 ||
    out.endColumn !== start.column + width - 1 ||
    out.endRow > 9999 ||
    out.endColumn > 199
  )
    return;
  for (const [down, row] of rows.entries() as Iterable<[number, Cell[]]>) {
    while (tab.rows.length <= start.row + down) tab.rows.push([]);
    const line = tab.rows[start.row + down]!;
    for (const [across, cell] of row.entries()) {
      if (cell === null) continue;
      while (line.length < start.column + across) line.push(null);
      const value = action === "update_cells" && input.entered === "exact" ? cell : typed(cell);
      if (typeof value === "number" && !Number.isFinite(value)) return;
      line[start.column + across] = value;
    }
  }
  return answer.range;
}

export function sheetEffects(journal: unknown): { complete: boolean; effects: Effect[] } {
  const incomplete = () => ({ complete: false, effects: [] });
  try {
    if (
      !object(journal) ||
      !object(journal.initial) ||
      !object(journal.initial.files) ||
      !Array.isArray(journal.operations)
    )
      return incomplete();
    let previous = journal.initial.files;
    const effects: Effect[] = [];
    let last = 0;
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
        !object(op.before.files) ||
        !object(op.after) ||
        !object(op.after.files) ||
        !same(previous, op.before.files)
      )
        return incomplete();
      last = op.ended;
      const isWrite =
        op.integration === "Google" &&
        (op.action === "append_rows" || op.action === "update_cells");
      if (isWrite) {
        const spans = fencedSpans(op.answer.text);
        const span = spans[0];
        if (spans.length !== 1 || span?.label !== GOOGLE_DATA_FENCE || !span.closed)
          return incomplete();
        const answer: unknown = JSON.parse(span.words);
        const expected = structuredClone(op.before.files);
        const written = apply(expected, op.action, op.input, answer);
        if (
          !written ||
          same(op.before.files, op.after.files) ||
          !same(expected, op.after.files) ||
          !object(op.input) ||
          typeof op.input.id !== "string"
        )
          return incomplete();
        effects.push({
          operation: op.id,
          kind: op.action === "append_rows" ? "append" : "update",
          id: op.input.id,
          range: written,
        });
      } else if (!same(op.before.files, op.after.files)) return incomplete();
      previous = op.after.files;
    }
    return object(journal.final) &&
      object(journal.final.files) &&
      same(previous, journal.final.files)
      ? { complete: true, effects }
      : incomplete();
  } catch {
    return incomplete();
  }
}
