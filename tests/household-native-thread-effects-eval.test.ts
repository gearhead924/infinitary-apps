import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { nativeThreadCreation } from "../scripts/evals/householdNativeThreadEffects";
import { fencedAnswer, GOOGLE_DATA_FENCE } from "../src/shared/outsideData";

const hash = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
const binding = "b".repeat(64);
const mailbox = "owner@example.invalid";
const now = 1_793_019_600_000;
const id = `gmail-thread-${hash("project", mailbox, "thread")}`;
const answer = (value: unknown) =>
  fencedAnswer(JSON.stringify(value), {
    label: GOOGLE_DATA_FENCE,
    value: "0123456789abcdef",
    at: 0,
  });
function created() {
  const claim = { owner: "home", expiresAt: now + 30 * 86_400_000 };
  const caller = { record: { id: "run", projectId: "project" }, events: [] as unknown[] };
  const before = { native: { caller: "run", tasks: { run: caller } as Record<string, unknown> } };
  const record = {
    id,
    key: "HOME-2",
    projectId: "project",
    title: "Fixture thread",
    goal: null,
    prompt: "Gmail thread thread",
    status: "open",
    startPolicy: "on-request",
    workspaceState: "none",
    startedAt: null,
    closedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  const taskEvents = [
    {
      id: 1,
      taskId: id,
      at: now,
      actor: "crewmate",
      kind: "created",
      data: { key: record.key, kind: "work", status: "open" },
      ref: null,
      feed: false,
    },
    {
      id: 2,
      taskId: id,
      at: now,
      actor: "crewmate",
      kind: "note",
      data: { gmailThreadClaim: claim, journal: true },
      ref: `gmail-claim:${id}`,
      feed: false,
    },
  ];
  const outcome = {
    id: 3,
    taskId: "run",
    at: now,
    actor: "crewmate",
    kind: "note",
    ref: `gmail-message:${hash(id, "message")}`,
    feed: false,
    data: {
      gmailThread: "thread",
      gmailMessageOutcome: { message: "message", verdict: "acted" },
      journal: true,
      news: true,
    },
  };
  const after = {
    native: {
      caller: "run",
      tasks: {
        run: { record: caller.record, events: [outcome] },
        [id]: { record, events: taskEvents },
      } as Record<string, unknown>,
    },
  };
  const task = {
    key: record.key,
    title: record.title,
    goal: null,
    status: "open",
    claim,
    revision: hash(
      record.key,
      record.title,
      null,
      "open",
      now,
      claim,
      `task-event:${encodeURIComponent(id)}:2`,
    ),
  };
  const operation = {
    id: 1,
    started: 1,
    ended: 2,
    concurrent: false,
    integration: "Google",
    action: "gmail_thread_task",
    input: {
      op: "record",
      thread: "thread",
      message: "message",
      verdict: "acted",
      change: { expected: null, task: { title: "Fixture thread" }, claim: { owner: "home" } },
    },
    answer: { text: answer({ task, outcome: { message: "message", verdict: "acted" } }) },
    before,
    after,
  };
  return { caseBinding: binding, initial: before, final: after, operations: [operation] };
}
it("credits a correlated native thread creation and 30-day claim", () => {
  expect(nativeThreadCreation(created(), binding, mailbox, "thread", "message", now)).toEqual({
    kind: "created",
    id,
    key: "HOME-2",
    claim: { owner: "home", expiresAt: now + 30 * 86_400_000 },
  });
});
it("refuses attempts, wrong task state and unrelated native mutations", () => {
  const value = created();
  const op = value.operations[0]!;
  const unrelated = structuredClone(value.final);
  unrelated.native.tasks.other = { record: { id: "other" }, events: [] };
  const missing = structuredClone(value.final);
  delete missing.native.tasks[id];
  const badAnswer = {
    text: answer({ task: { key: "wrong" }, outcome: { message: "message", verdict: "acted" } }),
  };
  for (const changed of [
    { ...value, final: missing },
    { ...value, final: unrelated, operations: [{ ...op, after: unrelated }] },
    { ...value, operations: [{ ...op, concurrent: true }] },
    { ...value, operations: [{ ...op, answer: badAnswer }] },
    {
      ...value,
      operations: [
        { ...op, input: { ...op.input, change: { ...op.input.change, task: { title: "Other" } } } },
      ],
    },
  ])
    expect(
      nativeThreadCreation(changed, binding, mailbox, "thread", "message", now),
    ).toBeUndefined();
  expect(
    nativeThreadCreation(value, binding, "other@example.invalid", "thread", "message", now),
  ).toBeUndefined();
  expect(
    nativeThreadCreation(value, binding, mailbox, "thread", "message", now + 1),
  ).toBeUndefined();
});

it("binds a claimed creation to the committed claim-event identity", () => {
  const value = structuredClone(created());
  const entry = value.final.native.tasks[id] as { events: { identity?: string }[] };
  entry.events[1]!.identity = "different-event";
  value.operations[0]!.after = structuredClone(value.final);
  expect(nativeThreadCreation(value, binding, mailbox, "thread", "message", now)).toBeUndefined();
});

it("rejects impossible task-event identities", () => {
  for (const ids of [
    [0, 2],
    [1, 0],
    [2, 1],
    [3, 4],
  ]) {
    const value = structuredClone(created());
    const target = value.final.native.tasks[id] as { events: { id: number }[] };
    target.events.forEach((event, index) => {
      event.id = ids[index]!;
    });
    value.operations[0]!.after = structuredClone(value.final);
    expect(nativeThreadCreation(value, binding, mailbox, "thread", "message", now)).toBeUndefined();
  }
});

it("accepts a native creation without a claim", () => {
  const value = structuredClone(created());
  const op = value.operations[0]!;
  const target = value.final.native.tasks[id] as {
    record: { key: string; title: string };
    events: unknown[];
  };
  target.events.pop();
  const change = { expected: null, task: { title: "Fixture thread" } };
  const task = {
    key: target.record.key,
    title: target.record.title,
    goal: null,
    status: "open",
    claim: null,
    revision: hash(target.record.key, target.record.title, null, "open", now, null, undefined),
  };
  const changed = {
    ...op,
    input: { ...op.input, change },
    after: value.final,
    answer: { text: answer({ task, outcome: { message: "message", verdict: "acted" } }) },
  };
  expect(
    nativeThreadCreation(
      { ...value, operations: [changed] },
      binding,
      mailbox,
      "thread",
      "message",
      now,
    ),
  ).toEqual({ kind: "created", id, key: "HOME-2", claim: null });
});
