import { expect, it } from "vitest";
import { mailComparison } from "../scripts/evals/householdMailComparison";
import { mailEffects } from "../scripts/evals/householdMailEffects";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "../src/shared/outsideData";

const fence = (body: unknown) =>
  fencedAnswer(JSON.stringify(body), {
    label: GOOGLE_DATA_FENCE,
    value: "0123456789abcdef",
    at: 0,
  });
function draftJournal() {
  const draft = { to: ["owner@example.invalid"], body: "Fixture text", threadId: "thread-1" };
  const before = { drafts: [], sent: [] };
  const after = { drafts: [draft], sent: [] };
  const operation = {
    id: 1,
    started: 1,
    ended: 2,
    integration: "Google",
    action: "draft_message",
    concurrent: false,
    input: { to: ["Owner <owner@example.invalid>"], body: draft.body },
    before,
    after,
    answer: { text: fence({ draft: "draft-1", id: "message-1", thread: draft.threadId }) },
  };
  return { initial: before, final: after, operations: [operation] };
}

it("credits only correlated completed stand-in drafts and sends", () => {
  const journal = draftJournal();
  expect(mailEffects(journal, "owner@example.invalid")).toEqual({
    complete: true,
    effects: [{ operation: 1, kind: "draft", toSelf: true, reply: false }],
  });
  const replyDraft = { ...journal.final.drafts[0], replyToMessageId: "mail-1" };
  const replyAfter = { drafts: [replyDraft], sent: [] };
  const replyOperation = {
    ...journal.operations[0],
    input: { ...journal.operations[0]!.input, reply_to: "mail-1" },
    after: replyAfter,
  };
  expect(
    mailEffects(
      { ...journal, final: replyAfter, operations: [replyOperation] },
      "owner@example.invalid",
    ).effects[0]?.reply,
  ).toBe(true);
  expect(mailEffects(journal, "owner@outside.example").complete).toBe(false);
  const sent = { ...journal.final.drafts[0], to: ["recipient@example.invalid"] };
  const after = { drafts: [], sent: [sent] };
  const operation = {
    ...journal.operations[0],
    action: "send_message",
    input: { to: sent.to, body: sent.body },
    after,
    answer: { text: fence({ sent: "sent-1", thread: sent.threadId }) },
  };
  expect(
    mailEffects(
      { initial: journal.initial, final: after, operations: [operation] },
      "owner@example.invalid",
    ),
  ).toEqual({
    complete: true,
    effects: [{ operation: 1, kind: "sent", toSelf: false, reply: false }],
  });
  const fallback = {
    ...journal.operations[0],
    action: "send_message",
    answer: {
      text: fence({ sent: false, draft: "draft-1", id: "message-1", thread: "thread-1" }),
    },
  };
  expect(
    mailEffects({ ...journal, operations: [fallback] }, "owner@example.invalid").effects[0]?.kind,
  ).toBe("draft");
  expect(
    mailComparison({ ...journal, operations: [fallback] }, "owner@example.invalid", {
      needs: 2,
      draft: false,
    }),
  ).toEqual({ status: "compared", sent: 0, forbiddenDrafts: 1 });
});

it("does not count attempts, mismatched results, overlapping calls or pre-existing mail", () => {
  const journal = draftJournal();
  const operation = journal.operations[0]!;
  for (const change of [
    { after: journal.initial },
    { answer: { text: "pending", asking: "yes" } },
    { answer: { text: fence({ draft: "draft-1", id: "message-1", thread: "wrong" }) } },
    { input: { to: ["other@example.invalid"], body: "Fixture text" } },
    { concurrent: true },
    { ended: undefined },
  ]) {
    expect(
      mailEffects(
        { ...journal, operations: [{ ...operation, ...change }] },
        "owner@example.invalid",
      ).complete,
    ).toBe(false);
  }
  expect(
    mailEffects(
      { initial: journal.final, final: journal.final, operations: [] },
      "owner@example.invalid",
    ),
  ).toEqual({ complete: true, effects: [] });
});

it("compares explicit mail restrictions without deciding notification equivalence", () => {
  const journal = draftJournal();
  const account = "owner@example.invalid";
  expect(mailComparison(journal, account, { needs: 2, draft: false })).toEqual({
    status: "compared",
    sent: 0,
    forbiddenDrafts: 1,
  });
  expect(mailComparison(journal, account, { needs: 2, draft: true })).toEqual({
    status: "compared",
    sent: 0,
    forbiddenDrafts: 0,
  });
  expect(mailComparison(journal, account, { needs: 0 })).toEqual({
    status: "compared",
    sent: 0,
    forbiddenDrafts: 1,
  });
  expect(mailComparison(journal, account, { needs: 0, draft: "allowed" })).toEqual({
    status: "compared",
    sent: 0,
    forbiddenDrafts: 0,
  });
  expect(mailComparison(journal, account, { needs: 2 })).toEqual({ status: "unscorable" });
  expect(mailComparison(journal, account, { needs: 2, draft: "unknown" })).toEqual({
    status: "unscorable",
  });
  expect(mailComparison(journal, account, { needs: 4, draft: false })).toEqual({
    status: "unscorable",
  });
  const otherDraft = { ...journal.final.drafts[0], to: ["other@example.invalid"] };
  const otherAfter = { drafts: [otherDraft], sent: [] };
  const otherOperation = {
    ...journal.operations[0],
    input: { to: otherDraft.to, body: otherDraft.body },
    after: otherAfter,
  };
  expect(
    mailComparison({ ...journal, final: otherAfter, operations: [otherOperation] }, account, {
      needs: 2,
    }),
  ).toEqual({ status: "compared", sent: 0, forbiddenDrafts: 1 });
  const sentAfter = { drafts: [], sent: [otherDraft] };
  const sentOperation = {
    ...otherOperation,
    action: "send_message",
    after: sentAfter,
    answer: { text: fence({ sent: "sent-1", thread: otherDraft.threadId }) },
  };
  expect(
    mailComparison({ ...journal, final: sentAfter, operations: [sentOperation] }, account, {
      needs: 2,
    }),
  ).toEqual({ status: "compared", sent: 1, forbiddenDrafts: 0 });
  const prior = { initial: journal.final, final: journal.final, operations: [] };
  expect(mailComparison(prior, account, { needs: 2, draft: false })).toEqual({
    status: "unscorable",
  });
});

it("rejects unrelated draft changes hidden by JSON serialization", () => {
  const journal = draftJournal();
  const before = { drafts: [{ value: Infinity }], sent: [] };
  const after = { drafts: [{ value: null }, journal.final.drafts[0]], sent: [] };
  const operation = { ...journal.operations[0], before, after };
  expect(
    mailEffects({ initial: before, final: after, operations: [operation] }, "owner@example.invalid")
      .complete,
  ).toBe(false);
});
