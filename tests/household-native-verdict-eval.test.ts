import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { nativeHouseholdVerdict } from "../scripts/evals/householdNativeVerdict";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "../src/shared/outsideData";

const binding = "a".repeat(64);
const mailbox = "owner@example.invalid";
const now = 1_793_019_600_000;
const hash = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
const threadId = `gmail-thread-${hash("project", mailbox, "thread")}`;
const answer = (value: unknown) =>
  fencedAnswer(JSON.stringify(value), {
    label: GOOGLE_DATA_FENCE,
    value: "0123456789abcdef",
    at: 0,
  });
function journal() {
  const event = {
    id: 7,
    taskId: "run",
    at: now,
    actor: "crewmate",
    kind: "note",
    ref: `gmail-message:${hash(threadId, "message")}`,
    feed: false,
    data: {
      gmailThread: "thread",
      gmailMessageOutcome: { message: "message", verdict: "acted" },
      journal: true,
      news: true,
    },
  };
  const before = {
    native: { caller: "run", tasks: { run: { record: { projectId: "project" }, events: [] } } },
  };
  const after = {
    native: {
      caller: "run",
      tasks: { run: { record: { projectId: "project" }, events: [event] } },
    },
  };
  const op = {
    id: 1,
    started: 1,
    ended: 2,
    concurrent: false,
    integration: "Google",
    action: "gmail_thread_task",
    input: { op: "record", thread: "thread", message: "message", verdict: "acted" },
    answer: { text: answer({ task: null, outcome: { message: "message", verdict: "acted" } }) },
    before,
    after,
  };
  return { caseBinding: binding, initial: before, final: after, operations: [op] };
}
it("accepts only a committed message-keyed native verdict", () => {
  expect(nativeHouseholdVerdict(journal(), binding, "thread", "message", mailbox, now)).toBe(
    "acted",
  );
});
it("refuses missing, held, replayed, mismatched and nonpersistent native outcomes", () => {
  const value = journal();
  const op = value.operations[0]!;
  for (const changed of [
    { ...value, caseBinding: "b".repeat(64) },
    { ...value, final: value.initial },
    { ...value, operations: [{ ...op, concurrent: true }] },
    { ...value, operations: [{ ...op, answer: { text: "held", asking: "yes" } }] },
    {
      ...value,
      operations: [
        {
          ...op,
          answer: {
            text: answer({
              task: null,
              outcome: { message: "message", verdict: "acted" },
              replayed: true,
            }),
          },
        },
      ],
    },
    { ...value, operations: [{ ...op, input: { ...op.input, message: "other" } }] },
    {
      ...value,
      operations: [
        {
          ...op,
          answer: { text: answer({ task: null, outcome: { message: "other", verdict: "acted" } }) },
        },
      ],
    },
    { ...value, initial: value.final },
  ])
    expect(
      nativeHouseholdVerdict(changed, binding, "thread", "message", mailbox, now),
    ).toBeUndefined();
  expect(
    nativeHouseholdVerdict(value, binding, "wrong-thread", "message", mailbox, now),
  ).toBeUndefined();
  expect(
    nativeHouseholdVerdict(value, binding, "thread", "wrong-message", mailbox, now),
  ).toBeUndefined();
});

it("does not coerce a non-string outcome into a native verdict", () => {
  const value = journal();
  const op = value.operations[0]!;
  const verdict = ["acted"];
  const event = {
    ...op.after.native.tasks.run.events[0]!,
    data: {
      gmailThread: "thread",
      gmailMessageOutcome: { message: "message", verdict },
      journal: true,
      news: true,
    },
  };
  const after = {
    native: {
      caller: "run",
      tasks: { run: { record: { projectId: "project" }, events: [event] } },
    },
  };
  expect(
    nativeHouseholdVerdict(
      {
        ...value,
        final: after,
        operations: [
          {
            ...op,
            input: { ...op.input, verdict },
            after,
            answer: { text: answer({ outcome: { message: "message", verdict } }) },
          },
        ],
      },
      binding,
      "thread",
      "message",
      mailbox,
      now,
    ),
  ).toBeUndefined();
});

it("requires the exact durable message reference and fixture clock", () => {
  const value = journal();
  expect(
    nativeHouseholdVerdict(value, binding, "thread", "message", "other@example.invalid", now),
  ).toBeUndefined();
  expect(
    nativeHouseholdVerdict(value, binding, "thread", "message", mailbox, now + 1),
  ).toBeUndefined();
  for (const change of [{ ref: "gmail-message:unrelated" }, { at: now - 1 }, { feed: true }]) {
    const changed = structuredClone(value);
    Object.assign(changed.operations[0]!.after.native.tasks.run.events[0]!, change);
    expect(
      nativeHouseholdVerdict(changed, binding, "thread", "message", mailbox, now),
    ).toBeUndefined();
  }
});
