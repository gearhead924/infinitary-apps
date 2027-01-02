import { expect, it } from "vitest";
import { labelEffects } from "../scripts/evals/householdLabelEffects";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "../src/shared/outsideData";

const fence = (body: unknown) =>
  fencedAnswer(JSON.stringify(body), {
    label: GOOGLE_DATA_FENCE,
    value: "0123456789abcdef",
    at: 0,
  });
function labelled() {
  const before = {
    mail: { message: { id: "message", labelIds: ["INBOX", "UNREAD"], text: "Fixture" } },
  };
  const after = structuredClone(before);
  after.mail.message.labelIds = ["INBOX", "Label_3"];
  const operation = {
    id: 1,
    started: 1,
    ended: 2,
    integration: "Google",
    action: "label_message",
    concurrent: false,
    input: { id: "message", add: ["Receipts"], remove: ["UNREAD"] },
    before,
    after,
    answer: { text: fence({ id: "message", labels: ["INBOX", "Receipts"] }) },
  };
  return { initial: before, final: after, operations: [operation] };
}
it("credits only correlated completed Gmail label changes", () => {
  expect(labelEffects(labelled())).toEqual({
    complete: true,
    effects: [{ operation: 1, id: "message", added: ["Label_3"], removed: ["UNREAD"] }],
  });
});
it("rejects refused, uncorrelated, overlapping and unrelated label changes", () => {
  const journal = labelled();
  const op = journal.operations[0]!;
  const unrelated = structuredClone(journal.final);
  unrelated.mail.message.text = "Changed";
  for (const change of [
    { after: journal.initial },
    { after: unrelated },
    { concurrent: true },
    { ended: undefined },
    { answer: { text: "held", asking: "yes" } },
    { answer: { text: fence({ id: "other", labels: ["INBOX", "Receipts"] }) } },
    { answer: { text: fence({ id: "message", labels: ["INBOX", "UNREAD"] }) } },
    { input: { id: "message", add: ["unknown"] } },
    { input: { id: "message", add: ["Receipts", "Label_3"], remove: ["UNREAD"] } },
    { input: { id: "message", add: ["Receipts"], remove: ["Label_3"] } },
    { answer: { text: "unfenced" } },
    { action: "read_message" },
  ])
    expect(
      labelEffects({
        ...journal,
        final: change.after ?? journal.final,
        operations: [{ ...op, ...change }],
      }).complete,
    ).toBe(false);
  expect(
    labelEffects({ initial: journal.initial, final: journal.initial, operations: [] }),
  ).toEqual({ complete: true, effects: [] });
});

it("credits actual changes across a continuous journal, not a label no-op", () => {
  const journal = labelled();
  const first = journal.operations[0]!;
  const final = structuredClone(journal.final);
  final.mail.message.labelIds = ["Label_3"];
  const second = {
    ...first,
    id: 3,
    started: 3,
    ended: 4,
    input: { id: "message", add: [], remove: ["INBOX"] },
    before: journal.final,
    after: final,
    answer: { text: fence({ id: "message", labels: ["Receipts"] }) },
  };
  expect(labelEffects({ ...journal, final, operations: [first, second] })).toEqual({
    complete: true,
    effects: [
      { operation: 1, id: "message", added: ["Label_3"], removed: ["UNREAD"] },
      { operation: 3, id: "message", added: [], removed: ["INBOX"] },
    ],
  });
  const noOp = {
    ...first,
    input: { id: "message", add: ["INBOX"], remove: [] },
    after: journal.initial,
    answer: { text: fence({ id: "message", labels: ["INBOX", "UNREAD"] }) },
  };
  expect(
    labelEffects({ initial: journal.initial, final: journal.initial, operations: [noOp] }).complete,
  ).toBe(false);
});
