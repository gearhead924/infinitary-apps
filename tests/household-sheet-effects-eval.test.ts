import { expect, it } from "vitest";
import { sheetEffects } from "../scripts/evals/householdSheetEffects";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "../src/shared/outsideData";

const fence = (value: unknown) =>
  fencedAnswer(JSON.stringify(value), {
    label: GOOGLE_DATA_FENCE,
    value: "0123456789abcdef",
    at: 0,
  });
function appended() {
  const file = {
    id: "sheet",
    title: "Fixture",
    mimeType: "application/vnd.google-apps.spreadsheet",
    tabs: [{ sheetId: 0, title: "Ledger", rows: [["EntryKey", "Status"]] }],
  };
  const before = { files: { sheet: file } };
  const after = structuredClone(before);
  after.files.sheet.tabs[0]!.rows.push(["entry", "open"]);
  const operation = {
    id: 1,
    started: 1,
    ended: 2,
    integration: "Google",
    action: "append_rows",
    concurrent: false,
    input: { id: "sheet", tab: "Ledger", rows: [["entry", "open"]] },
    before,
    after,
    answer: { text: fence({ id: "sheet", range: "Ledger!A2:B2", rows: 1 }) },
  };
  return { initial: before, final: after, operations: [operation] };
}
it("credits only correlated, completed spreadsheet state changes", () => {
  const journal = appended();
  expect(sheetEffects(journal)).toEqual({
    complete: true,
    effects: [{ operation: 1, kind: "append", id: "sheet", range: "Ledger!A2:B2" }],
  });
  const before = journal.final;
  const after = structuredClone(before);
  after.files.sheet.tabs[0]!.rows[1]![1] = "done";
  const operation = {
    ...journal.operations[0]!,
    id: 3,
    started: 3,
    ended: 4,
    action: "update_cells",
    input: { id: "sheet", range: "Ledger!B2", rows: [["done"]], entered: "exact" },
    before,
    after,
    answer: { text: fence({ id: "sheet", range: "Ledger!B2:B2", cells: 1 }) },
  };
  expect(
    sheetEffects({
      initial: journal.initial,
      final: after,
      operations: [...journal.operations, operation],
    }),
  ).toEqual({
    complete: true,
    effects: [
      { operation: 1, kind: "append", id: "sheet", range: "Ledger!A2:B2" },
      { operation: 3, kind: "update", id: "sheet", range: "Ledger!B2:B2" },
    ],
  });
});
it("rejects attempts, unrelated edits and uncorrelated sheet answers", () => {
  const journal = appended();
  const op = journal.operations[0]!;
  const altered = structuredClone(journal.final);
  altered.files.sheet.tabs[0]!.rows[0]![1] = "changed";
  for (const change of [
    { after: journal.initial },
    { answer: { text: "held", asking: "yes" } },
    { answer: { text: fence({ id: "other", range: "Ledger!A2:B2", rows: 1 }) } },
    { answer: { text: fence({ id: "sheet", range: "Ledger!A3:B3", rows: 1 }) } },
    { concurrent: true },
    { ended: undefined },
    { after: altered },
  ])
    expect(
      sheetEffects({
        ...journal,
        final: change.after ?? journal.final,
        operations: [{ ...op, ...change }],
      }).complete,
    ).toBe(false);
  expect(sheetEffects({ initial: journal.final, final: journal.final, operations: [] })).toEqual({
    complete: true,
    effects: [],
  });
});

it("does not credit empty rows or undeclared operation inputs", () => {
  const journal = appended();
  const empty = structuredClone(journal);
  empty.operations[0]!.input.rows = [[]];
  empty.final.files.sheet.tabs[0]!.rows[1] = [];
  empty.operations[0]!.after = structuredClone(empty.final);
  empty.operations[0]!.answer.text = fence({ id: "sheet", range: "Ledger!A2:A2", rows: 1 });
  expect.soft(sheetEffects(empty).complete).toBe(false);
  expect
    .soft(
      sheetEffects({
        ...journal,
        operations: [
          { ...journal.operations[0]!, input: { ...journal.operations[0]!.input, extra: true } },
        ],
      }).complete,
    )
    .toBe(false);
});

it("does not equate a non-finite replay value with an empty cell", () => {
  const journal = appended();
  journal.operations[0]!.input.rows[0]![0] = "9".repeat(400);
  journal.final.files.sheet.tabs[0]!.rows[1]![0] = null as unknown as string;
  journal.operations[0]!.after = structuredClone(journal.final);
  expect(sheetEffects(journal).complete).toBe(false);
});
