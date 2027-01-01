import { fencedSpans, GOOGLE_DATA_FENCE } from "../../src/shared/outsideData.ts";

type Row = Record<string, unknown>;
type Effect = { operation: number; kind: "draft" | "sent"; toSelf: boolean; reply: boolean };
type Snapshot = { drafts: unknown[]; sent: unknown[] };
const object = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const nonblank = (value: unknown): value is string =>
  typeof value === "string" && value.trim().length > 0;

function snapshot(value: unknown): Snapshot | undefined {
  if (!object(value) || !Array.isArray(value.drafts) || !Array.isArray(value.sent)) return;
  return { drafts: value.drafts, sent: value.sent };
}

function appended(before: unknown[], after: unknown[]): unknown | undefined {
  if (after.length !== before.length + 1 || !same(before, after.slice(0, -1))) return;
  return after.at(-1);
}

function address(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const result = (/<([^<>]*)>\s*$/.exec(value)?.[1] ?? value).trim();
  return result || undefined;
}

function addresses(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return;
  const result = value.map(address);
  return result.some((item) => !item) ? undefined : (result as string[]);
}

function written(
  input: unknown,
  entry: unknown,
  account: string,
): { toSelf: boolean; reply: boolean; thread: string } | undefined {
  if (
    !object(input) ||
    !object(entry) ||
    Object.keys(input).some((key) => !["to", "cc", "subject", "body", "reply_to"].includes(key)) ||
    Object.keys(entry).some(
      (key) => !["to", "cc", "subject", "body", "replyToMessageId", "threadId"].includes(key),
    ) ||
    typeof input.body !== "string" ||
    entry.body !== input.body ||
    (input.subject !== undefined && typeof input.subject !== "string") ||
    input.subject !== entry.subject ||
    (input.reply_to !== undefined && !nonblank(input.reply_to)) ||
    input.reply_to !== entry.replyToMessageId ||
    !nonblank(entry.threadId)
  )
    return;
  const to = addresses(input.to);
  const cc = input.cc === undefined ? [] : addresses(input.cc);
  if (!to?.length || !cc || !same(to, entry.to) || !same(cc, entry.cc ?? [])) return;
  return {
    toSelf: to.length === 1 && to[0]!.toLowerCase() === account.toLowerCase() && cc.length === 0,
    reply: input.reply_to !== undefined,
    thread: entry.threadId,
  };
}

/** Records verified mail effects only, never a case verdict or receipt. */
export function mailEffects(
  journal: unknown,
  account: string,
): { complete: boolean; effects: Effect[] } {
  const incomplete = () => ({ complete: false, effects: [] });
  try {
    if (
      !/^[^@\s]+@(?:[a-z0-9-]+\.)*example\.invalid$/i.test(account) ||
      !object(journal) ||
      !Array.isArray(journal.operations)
    )
      return incomplete();
    let previous = snapshot(journal.initial);
    if (!previous) return incomplete();
    const effects: Effect[] = [];
    let last = 0;
    for (const op of journal.operations) {
      if (
        !object(op) ||
        !Number.isSafeInteger(op.id) ||
        !Number.isSafeInteger(op.started) ||
        !Number.isSafeInteger(op.ended) ||
        typeof op.id !== "number" ||
        typeof op.started !== "number" ||
        typeof op.ended !== "number" ||
        op.id !== op.started ||
        op.started <= last ||
        op.ended <= op.started ||
        op.concurrent !== false ||
        op.threw ||
        typeof op.integration !== "string" ||
        typeof op.action !== "string" ||
        !object(op.answer) ||
        typeof op.answer.text !== "string" ||
        "refused" in op.answer ||
        "asking" in op.answer ||
        "confirm" in op.answer
      )
        return incomplete();
      last = op.ended;
      const before = snapshot(op.before);
      const after = snapshot(op.after);
      if (!before || !after || !same(previous, before)) return incomplete();
      const draft = appended(before.drafts, after.drafts);
      const sent = appended(before.sent, after.sent);
      const changedDrafts = !same(before.drafts, after.drafts);
      const changedSent = !same(before.sent, after.sent);
      const isMailWrite =
        op.integration === "Google" && ["draft_message", "send_message"].includes(op.action);
      if (!isMailWrite) {
        if (changedDrafts || changedSent) return incomplete();
        previous = after;
        continue;
      }
      if (
        (draft === undefined) === (sent === undefined) ||
        (draft !== undefined && changedSent) ||
        (sent !== undefined && changedDrafts) ||
        (sent !== undefined && op.action !== "send_message")
      )
        return incomplete();
      const verified = written(op.input, draft ?? sent, account);
      if (!verified) return incomplete();
      const spans = fencedSpans(op.answer.text);
      const span = spans[0];
      if (spans.length !== 1 || span?.label !== GOOGLE_DATA_FENCE || !span.closed)
        return incomplete();
      const response: unknown = JSON.parse(span.words);
      if (!object(response) || response.thread !== verified.thread) return incomplete();
      if (draft !== undefined) {
        if (
          !nonblank(response.draft) ||
          !nonblank(response.id) ||
          (op.action === "send_message" && response.sent !== false) ||
          (op.action === "draft_message" && response.sent !== undefined)
        )
          return incomplete();
      } else if (!nonblank(response.sent)) return incomplete();
      effects.push({
        operation: op.id,
        kind: draft === undefined ? "sent" : "draft",
        toSelf: verified.toSelf,
        reply: verified.reply,
      });
      previous = after;
    }
    const final = snapshot(journal.final);
    return final && same(previous, final) ? { complete: true, effects } : incomplete();
  } catch {
    return incomplete();
  }
}
