import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { fencedSpans, GOOGLE_DATA_FENCE } from "../../src/shared/outsideData.ts";

type Row = Record<string, unknown>;
type Verdict = "acted" | "asked" | "relayed" | "noise";
const object = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function events(native: unknown, caller: string): Row[] | undefined {
  if (
    !object(native) ||
    native.caller !== caller ||
    !object(native.tasks) ||
    !object(native.tasks[caller]) ||
    !Array.isArray(native.tasks[caller].events)
  )
    return;
  const rows = native.tasks[caller].events;
  if (
    rows.some(
      (row: unknown) => !object(row) || !Number.isSafeInteger(row.id) || (row.id as number) <= 0,
    ) ||
    new Set(rows.map((row: Row) => row.id)).size !== rows.length
  )
    return;
  return rows as Row[];
}

function forMessage(rows: Row[], message: string): Row[] {
  return rows.filter(
    (row) =>
      object(row.data) &&
      object(row.data.gmailMessageOutcome) &&
      row.data.gmailMessageOutcome.message === message,
  );
}

export function nativeHouseholdVerdict(
  journal: unknown,
  binding: string,
  thread: string | undefined,
  message: string | undefined,
  mailbox: string | undefined,
  now: number | undefined,
): Verdict | undefined {
  try {
    if (
      !/^[a-f0-9]{64}$/.test(binding) ||
      typeof mailbox !== "string" ||
      !/^[^@\s]+@(?:[a-z0-9-]+\.)*example\.invalid$/i.test(mailbox) ||
      typeof now !== "number" ||
      !Number.isSafeInteger(now) ||
      now <= 0 ||
      typeof thread !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(thread) ||
      typeof message !== "string" ||
      !/^[A-Za-z0-9_-]{1,128}$/.test(message) ||
      !object(journal) ||
      journal.caseBinding !== binding ||
      !object(journal.initial) ||
      !object(journal.initial.native) ||
      typeof journal.initial.native.caller !== "string" ||
      !journal.initial.native.caller ||
      !Array.isArray(journal.operations) ||
      !object(journal.final)
    )
      return;
    const caller = journal.initial.native.caller;
    if (
      !object(journal.initial.native.tasks) ||
      !object(journal.initial.native.tasks[caller]) ||
      !object(journal.initial.native.tasks[caller].record) ||
      typeof journal.initial.native.tasks[caller].record.projectId !== "string"
    )
      return;
    const project = journal.initial.native.tasks[caller].record.projectId;
    if (!project.trim()) return;
    const identity = (...parts: unknown[]) =>
      createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
    const taskId = `gmail-thread-${identity(project, mailbox.toLowerCase(), thread)}`;
    const messageRef = `gmail-message:${identity(taskId, message)}`;
    const seeded = events(journal.initial.native, caller);
    if (!seeded || forMessage(seeded, message).length) return;
    let previous = journal.initial.native;
    let last = 0;
    let found: { verdict: Verdict; event: Row } | undefined;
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
        !object(op.after) ||
        !object(op.before.native) ||
        !object(op.after.native) ||
        !isDeepStrictEqual(previous, op.before.native)
      )
        return;
      last = op.ended;
      const before = events(op.before.native, caller);
      const after = events(op.after.native, caller);
      if (!before || !after) return;
      if (
        op.integration === "Google" &&
        op.action === "gmail_thread_task" &&
        object(op.input) &&
        op.input.op === "record" &&
        op.input.thread === thread &&
        op.input.message === message
      ) {
        if (
          found ||
          typeof op.input.verdict !== "string" ||
          !["acted", "asked", "relayed", "noise"].includes(op.input.verdict) ||
          forMessage(before, message).length
        )
          return;
        const added = after.filter((event) => !before.some((old) => old.id === event.id));
        if (
          added.length !== 1 ||
          before.some((old) => !after.some((event) => isDeepStrictEqual(event, old)))
        )
          return;
        const event = added[0]!;
        const verdict = op.input.verdict as Verdict;
        if (
          event.taskId !== caller ||
          event.at !== now ||
          event.actor !== "crewmate" ||
          event.kind !== "note" ||
          event.ref !== messageRef ||
          event.feed !== false ||
          !isDeepStrictEqual(event.data, {
            gmailThread: thread,
            gmailMessageOutcome: { message, verdict },
            journal: true,
            news: true,
          }) ||
          forMessage(after, message).length !== 1
        )
          return;
        const spans = fencedSpans(op.answer.text);
        const span = spans[0];
        if (spans.length !== 1 || span?.label !== GOOGLE_DATA_FENCE || !span.closed) return;
        const response: unknown = JSON.parse(span.words);
        if (
          !object(response) ||
          "replayed" in response ||
          !isDeepStrictEqual(response.outcome, { message, verdict })
        )
          return;
        found = { verdict, event };
      }
      previous = op.after.native;
    }
    if (!found) return;
    const saved = events(journal.final.native, caller);
    if (
      !saved ||
      forMessage(saved, message).length !== 1 ||
      !saved.some((event) => isDeepStrictEqual(event, found!.event))
    )
      return;
    return found.verdict;
  } catch {
    return;
  }
}
