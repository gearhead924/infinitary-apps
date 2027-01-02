import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { gmailThreadTaskInput } from "../../src/core/tasks/gmailThreadTasks.ts";
import { fencedSpans, GOOGLE_DATA_FENCE } from "../../src/shared/outsideData.ts";
import { effectiveTaskPolicies } from "../../src/shared/taskPolicies.ts";
import { deliveryForRecord } from "../../src/shared/repos.ts";
import { nativeHouseholdVerdict } from "./householdNativeVerdict.ts";

type Row = Record<string, unknown>;
type Claim = { owner: string; expiresAt: number };
const object = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const identity = (...parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("base64url");

export function nativeThreadCreation(
  journal: unknown,
  binding: string,
  mailbox: string,
  thread: string,
  message: string,
  now: number,
): { kind: "created"; id: string; key: string; claim: Claim | null } | undefined {
  try {
    if (
      !Number.isSafeInteger(now) ||
      now <= 0 ||
      !/^[^@\s]+@(?:[a-z0-9-]+\.)*example\.invalid$/i.test(mailbox) ||
      !nativeHouseholdVerdict(journal, binding, thread, message, mailbox, now) ||
      !object(journal) ||
      !object(journal.initial) ||
      !object(journal.initial.native) ||
      typeof journal.initial.native.caller !== "string" ||
      !Array.isArray(journal.operations) ||
      !object(journal.final) ||
      !object(journal.final.native)
    )
      return;
    const caller = journal.initial.native.caller;
    const operations = journal.operations.filter(
      (op: unknown) =>
        object(op) &&
        op.integration === "Google" &&
        op.action === "gmail_thread_task" &&
        object(op.input) &&
        op.input.op === "record" &&
        op.input.thread === thread &&
        op.input.message === message,
    );
    if (operations.length !== 1 || !object(operations[0])) return;
    const op = operations[0];
    const parsed = gmailThreadTaskInput.safeParse(op.input);
    if (!parsed.success || parsed.data.op !== "record") return;
    const change = parsed.data.change;
    if (!change || change.expected !== null || change.close || !change.task?.title) return;
    if (
      !object(op.before) ||
      !object(op.before.native) ||
      !object(op.before.native.tasks) ||
      !object(op.after) ||
      !object(op.after.native) ||
      !object(op.after.native.tasks) ||
      !object(journal.final.native.tasks)
    )
      return;
    const before = op.before.native.tasks;
    const after = op.after.native.tasks;
    if (
      !object(before[caller]) ||
      !object(before[caller].record) ||
      typeof before[caller].record.projectId !== "string" ||
      !object(after[caller]) ||
      !isDeepStrictEqual(before[caller].record, after[caller].record)
    )
      return;
    const project = before[caller].record.projectId;
    const id = `gmail-thread-${identity(project, mailbox.toLowerCase(), thread)}`;
    if (
      id === caller ||
      Object.hasOwn(before, id) ||
      !object(after[id]) ||
      !object(after[id].record) ||
      !Array.isArray(after[id].events) ||
      !isDeepStrictEqual(after[id], journal.final.native.tasks[id])
    )
      return;
    const others = new Set([...Object.keys(before), ...Object.keys(after)]);
    others.delete(caller);
    others.delete(id);
    if (
      [...others].some(
        (key) =>
          !Object.hasOwn(before, key) ||
          !Object.hasOwn(after, key) ||
          !isDeepStrictEqual(before[key], after[key]),
      )
    )
      return;
    const record = after[id].record;
    const goal = change.task.goal ?? null;
    if (
      record.id !== id ||
      record.projectId !== project ||
      typeof record.key !== "string" ||
      !record.key ||
      record.title !== change.task.title ||
      record.goal !== goal ||
      record.prompt !== `Gmail thread ${thread}` ||
      record.status !== "open" ||
      record.startPolicy !== "on-request" ||
      record.workspaceState !== "none" ||
      record.startedAt !== null ||
      record.closedAt !== null ||
      record.createdAt !== now ||
      record.updatedAt !== now
    )
      return;
    const claim = change.claim
      ? { owner: change.claim.owner, expiresAt: now + 30 * 86_400_000 }
      : null;
    if (claim && !Number.isSafeInteger(claim.expiresAt)) return;
    const taskEvents = after[id].events;
    if (taskEvents.length !== (claim ? 2 : 1)) return;
    const created = taskEvents[0];
    if (
      !object(created) ||
      typeof created.id !== "number" ||
      !Number.isSafeInteger(created.id) ||
      created.id <= 0 ||
      created.taskId !== id ||
      created.at !== now ||
      created.actor !== "crewmate" ||
      created.kind !== "created" ||
      !isDeepStrictEqual(created.data, { key: record.key, kind: "work", status: "open" }) ||
      created.ref !== null ||
      created.feed !== false
    )
      return;
    const createdId = created.id;
    if (claim) {
      const event = taskEvents[1];
      if (
        !object(event) ||
        typeof event.id !== "number" ||
        !Number.isSafeInteger(event.id) ||
        event.id <= createdId ||
        event.taskId !== id ||
        event.at !== now ||
        event.actor !== "crewmate" ||
        event.kind !== "note" ||
        !isDeepStrictEqual(event.data, { gmailThreadClaim: claim, journal: true }) ||
        event.ref !== `gmail-claim:${id}` ||
        event.feed !== false
      )
        return;
    }
    const priorIds = new Set<number>();
    for (const entry of Object.values(before)) {
      if (!object(entry) || !Array.isArray(entry.events)) return;
      for (const event of entry.events) {
        if (
          !object(event) ||
          typeof event.id !== "number" ||
          !Number.isSafeInteger(event.id) ||
          event.id <= 0 ||
          priorIds.has(event.id)
        )
          return;
        priorIds.add(event.id);
      }
    }
    if ([...priorIds].some((id) => id >= createdId)) return;
    if (!Array.isArray(before[caller].events) || !Array.isArray(after[caller].events)) return;
    const earlier = before[caller].events;
    const added = after[caller].events.filter(
      (event: unknown) =>
        object(event) && !earlier.some((old: unknown) => object(old) && old.id === event.id),
    );
    const lastThreadEvent = taskEvents[taskEvents.length - 1];
    if (
      added.length !== 1 ||
      !object(added[0]) ||
      typeof added[0].id !== "number" ||
      !object(lastThreadEvent) ||
      typeof lastThreadEvent.id !== "number" ||
      added[0].id <= lastThreadEvent.id
    )
      return;
    if (!object(op.answer) || typeof op.answer.text !== "string") return;
    const spans = fencedSpans(op.answer.text);
    const span = spans[0];
    if (spans.length !== 1 || span?.label !== GOOGLE_DATA_FENCE || !span.closed) return;
    const response: unknown = JSON.parse(span.words);
    const expected = {
      key: record.key,
      title: record.title,
      goal,
      status: "open",
      claim,
      revision: identity(record.key, record.title, goal, "open", now, claim),
    };
    if (!object(response) || !isDeepStrictEqual(response.task, expected)) return;
    return { kind: "created", id, key: record.key, claim };
  } catch {
    return;
  }
}

export function nativeThreadClaimRelease(
  journal: unknown,
  binding: string,
  mailbox: string,
  thread: string,
  message: string,
  now: number,
): { kind: "claim-release"; id: string; key: string } | undefined {
  const result = nativeThreadClaimChange(
    "claim-release",
    journal,
    binding,
    mailbox,
    thread,
    message,
    now,
  );
  return result?.kind === "claim-release"
    ? { kind: "claim-release", id: result.id, key: result.key }
    : undefined;
}

export function nativeThreadClaimRenewal(
  journal: unknown,
  binding: string,
  mailbox: string,
  thread: string,
  message: string,
  now: number,
): { kind: "claim-renewal"; id: string; key: string; claim: Claim } | undefined {
  const result = nativeThreadClaimChange(
    "claim-renewal",
    journal,
    binding,
    mailbox,
    thread,
    message,
    now,
  );
  return result?.kind === "claim-renewal" && result.claim
    ? { kind: "claim-renewal", id: result.id, key: result.key, claim: result.claim }
    : undefined;
}

function nativeThreadClaimChange(
  kind: "claim-release" | "claim-renewal",
  journal: unknown,
  binding: string,
  mailbox: string,
  thread: string,
  message: string,
  now: number,
):
  | { kind: "claim-release" | "claim-renewal"; id: string; key: string; claim: Claim | null }
  | undefined {
  try {
    if (
      !Number.isSafeInteger(now) ||
      now <= 0 ||
      !/^[^@\s]+@(?:[a-z0-9-]+\.)*example\.invalid$/i.test(mailbox) ||
      nativeHouseholdVerdict(journal, binding, thread, message, mailbox, now) !==
        (kind === "claim-release" ? "noise" : "acted") ||
      !object(journal) ||
      !object(journal.initial) ||
      !object(journal.initial.native) ||
      typeof journal.initial.native.caller !== "string" ||
      !object(journal.initial.native.tasks) ||
      !object(journal.final) ||
      !object(journal.final.native) ||
      !object(journal.final.native.tasks) ||
      !Array.isArray(journal.operations)
    )
      return;
    const caller = journal.initial.native.caller;
    const operations = journal.operations.filter(
      (op: unknown) =>
        object(op) &&
        op.integration === "Google" &&
        op.action === "gmail_thread_task" &&
        object(op.input) &&
        op.input.op === "record" &&
        op.input.thread === thread &&
        op.input.message === message,
    );
    if (operations.length !== 1 || !object(operations[0])) return;
    const op = operations[0];
    const parsed = gmailThreadTaskInput.safeParse(op.input);
    if (!parsed.success || parsed.data.op !== "record") return;
    const change = parsed.data.change;
    if (
      !change ||
      typeof change.expected !== "string" ||
      (kind === "claim-release" ? change.claim !== null : !change.claim) ||
      change.task ||
      change.close
    )
      return;
    if (
      !object(op.before) ||
      !object(op.before.native) ||
      !object(op.before.native.tasks) ||
      !object(op.after) ||
      !object(op.after.native) ||
      !object(op.after.native.tasks)
    )
      return;
    const initial = journal.initial.native.tasks;
    const final = journal.final.native.tasks;
    const before = op.before.native.tasks;
    const after = op.after.native.tasks;
    if (
      !object(before[caller]) ||
      !object(before[caller].record) ||
      typeof before[caller].record.projectId !== "string" ||
      !object(after[caller]) ||
      !isDeepStrictEqual(before[caller].record, after[caller].record) ||
      !object(initial[caller]) ||
      !object(final[caller]) ||
      !isDeepStrictEqual(initial[caller].record, before[caller].record) ||
      !isDeepStrictEqual(final[caller].record, before[caller].record)
    )
      return;
    const id = `gmail-thread-${identity(before[caller].record.projectId, mailbox.toLowerCase(), thread)}`;
    if (
      !object(before[id]) ||
      !object(before[id].record) ||
      !Array.isArray(before[id].events) ||
      !object(after[id]) ||
      !Array.isArray(after[id].events) ||
      !isDeepStrictEqual(initial[id], before[id]) ||
      !isDeepStrictEqual(final[id], after[id]) ||
      !isDeepStrictEqual(before[id].record, after[id].record)
    )
      return;
    const record = before[id].record;
    if (
      record.id !== id ||
      record.projectId !== before[caller].record.projectId ||
      typeof record.key !== "string" ||
      !record.key ||
      typeof record.title !== "string" ||
      (record.goal !== null && typeof record.goal !== "string") ||
      record.prompt !== `Gmail thread ${thread}` ||
      record.status !== "open" ||
      record.startPolicy !== "on-request" ||
      record.workspaceState !== "none" ||
      record.startedAt !== null ||
      typeof record.updatedAt !== "number"
    )
      return;
    const otherIds = new Set([
      ...Object.keys(initial),
      ...Object.keys(before),
      ...Object.keys(after),
      ...Object.keys(final),
    ]);
    otherIds.delete(caller);
    otherIds.delete(id);
    if (
      [...otherIds].some(
        (key) =>
          !Object.hasOwn(initial, key) ||
          !isDeepStrictEqual(initial[key], before[key]) ||
          !isDeepStrictEqual(before[key], after[key]) ||
          !isDeepStrictEqual(after[key], final[key]),
      )
    )
      return;
    const prior = before[id].events;
    const next = after[id].events;
    const ref = `gmail-claim:${id}`;
    const previousClaim = prior
      .filter((event: unknown) => object(event) && event.kind === "note" && event.ref === ref)
      .at(-1);
    if (
      !object(previousClaim) ||
      previousClaim.taskId !== id ||
      previousClaim.actor !== "crewmate" ||
      previousClaim.feed !== false ||
      typeof previousClaim.at !== "number" ||
      !Number.isSafeInteger(previousClaim.at) ||
      previousClaim.at > now ||
      !object(previousClaim.data) ||
      !object(previousClaim.data.gmailThreadClaim)
    )
      return;
    const claim = previousClaim.data.gmailThreadClaim;
    if (
      typeof claim.owner !== "string" ||
      !claim.owner.trim() ||
      claim.owner !== claim.owner.trim() ||
      typeof claim.expiresAt !== "number" ||
      !Number.isSafeInteger(claim.expiresAt) ||
      claim.expiresAt <= now ||
      claim.expiresAt !== previousClaim.at + 30 * 86_400_000 ||
      !isDeepStrictEqual(previousClaim.data, {
        gmailThreadClaim: { owner: claim.owner, expiresAt: claim.expiresAt },
        journal: true,
      }) ||
      change.expected !==
        identity(record.key, record.title, record.goal, record.status, record.updatedAt, claim)
    )
      return;
    const renewed =
      kind === "claim-renewal" && change.claim
        ? { owner: change.claim.owner, expiresAt: now + 30 * 86_400_000 }
        : null;
    if (renewed && renewed.owner !== claim.owner) return;
    if (
      next.length !== prior.length + 1 ||
      !prior.every((event: unknown, index: number) => isDeepStrictEqual(event, next[index]))
    )
      return;
    const released = next.at(-1);
    if (
      !object(released) ||
      typeof released.id !== "number" ||
      !Number.isSafeInteger(released.id) ||
      released.id <= 0 ||
      released.taskId !== id ||
      released.at !== now ||
      released.actor !== "crewmate" ||
      released.kind !== "note" ||
      released.ref !== ref ||
      released.feed !== false ||
      !isDeepStrictEqual(released.data, { gmailThreadClaim: renewed, journal: true })
    )
      return;
    const priorIds = new Set<number>();
    for (const entry of Object.values(before)) {
      if (!object(entry) || !Array.isArray(entry.events)) return;
      for (const event of entry.events) {
        if (
          !object(event) ||
          typeof event.id !== "number" ||
          !Number.isSafeInteger(event.id) ||
          event.id <= 0 ||
          priorIds.has(event.id)
        )
          return;
        priorIds.add(event.id);
      }
    }
    const releaseId = released.id;
    if (
      [...priorIds].some((eventId) => eventId >= releaseId) ||
      !Array.isArray(after[caller].events)
    )
      return;
    const added = after[caller].events.filter(
      (event: unknown) => object(event) && !priorIds.has(event.id as number),
    );
    if (
      added.length !== 1 ||
      !object(added[0]) ||
      typeof added[0].id !== "number" ||
      added[0].id <= releaseId
    )
      return;
    if (!object(op.answer) || typeof op.answer.text !== "string") return;
    const spans = fencedSpans(op.answer.text);
    if (spans.length !== 1 || spans[0]?.label !== GOOGLE_DATA_FENCE || !spans[0].closed) return;
    const response: unknown = JSON.parse(spans[0].words);
    const task = {
      key: record.key,
      title: record.title,
      goal: record.goal,
      status: record.status,
      claim: renewed,
      revision: identity(
        record.key,
        record.title,
        record.goal,
        record.status,
        record.updatedAt,
        renewed,
      ),
    };
    if (!object(response) || !isDeepStrictEqual(response.task, task)) return;
    return { kind, id, key: record.key, claim: renewed };
  } catch {
    return;
  }
}

export function nativeThreadUpdate(
  journal: unknown,
  binding: string,
  mailbox: string,
  thread: string,
  message: string,
  now: number,
): { kind: "updated"; id: string; key: string } | undefined {
  const result = nativeThreadTransition("updated", journal, binding, mailbox, thread, message, now);
  return result?.kind === "updated" ? { ...result, kind: "updated" } : undefined;
}

export function nativeThreadClose(
  journal: unknown,
  binding: string,
  mailbox: string,
  thread: string,
  message: string,
  now: number,
): { kind: "closed"; id: string; key: string } | undefined {
  const result = nativeThreadTransition("closed", journal, binding, mailbox, thread, message, now);
  return result?.kind === "closed" ? { ...result, kind: "closed" } : undefined;
}

function nativeThreadTransition(
  kind: "updated" | "closed",
  journal: unknown,
  binding: string,
  mailbox: string,
  thread: string,
  message: string,
  now: number,
): { kind: "updated" | "closed"; id: string; key: string } | undefined {
  try {
    if (
      !Number.isSafeInteger(now) ||
      now <= 0 ||
      !/^[^@\s]+@(?:[a-z0-9-]+\.)*example\.invalid$/i.test(mailbox) ||
      nativeHouseholdVerdict(journal, binding, thread, message, mailbox, now) !== "acted" ||
      !object(journal) ||
      !object(journal.initial) ||
      !object(journal.initial.native) ||
      typeof journal.initial.native.caller !== "string" ||
      !object(journal.initial.native.tasks) ||
      !object(journal.final) ||
      !object(journal.final.native) ||
      !object(journal.final.native.tasks) ||
      !Array.isArray(journal.operations)
    )
      return;
    const caller = journal.initial.native.caller;
    const operations = journal.operations.filter(
      (op: unknown) =>
        object(op) &&
        op.integration === "Google" &&
        op.action === "gmail_thread_task" &&
        object(op.input) &&
        op.input.op === "record" &&
        op.input.thread === thread &&
        op.input.message === message,
    );
    if (operations.length !== 1 || !object(operations[0])) return;
    const op = operations[0];
    const parsed = gmailThreadTaskInput.safeParse(op.input);
    if (!parsed.success || parsed.data.op !== "record") return;
    const change = parsed.data.change;
    if (
      !change ||
      typeof change.expected !== "string" ||
      change.claim !== undefined ||
      (kind === "updated" ? !change.task || change.close : !!change.task || change.close !== true)
    )
      return;
    if (
      !object(op.before) ||
      !object(op.before.native) ||
      !object(op.before.native.tasks) ||
      !object(op.after) ||
      !object(op.after.native) ||
      !object(op.after.native.tasks)
    )
      return;
    const initial = journal.initial.native.tasks;
    const final = journal.final.native.tasks;
    const before = op.before.native.tasks;
    const after = op.after.native.tasks;
    if (
      !object(before[caller]) ||
      !object(before[caller].record) ||
      typeof before[caller].record.projectId !== "string" ||
      !object(after[caller]) ||
      !isDeepStrictEqual(before[caller].record, after[caller].record) ||
      !object(initial[caller]) ||
      !object(final[caller]) ||
      !isDeepStrictEqual(initial[caller].record, before[caller].record) ||
      !isDeepStrictEqual(final[caller].record, before[caller].record)
    )
      return;
    const id = `gmail-thread-${identity(before[caller].record.projectId, mailbox.toLowerCase(), thread)}`;
    if (
      !object(before[id]) ||
      !object(before[id].record) ||
      !Array.isArray(before[id].events) ||
      !object(after[id]) ||
      !object(after[id].record) ||
      !Array.isArray(after[id].events) ||
      !isDeepStrictEqual(initial[id], before[id]) ||
      !isDeepStrictEqual(final[id], after[id])
    )
      return;
    const record = before[id].record;
    if (
      record.id !== id ||
      record.projectId !== before[caller].record.projectId ||
      typeof record.key !== "string" ||
      !record.key ||
      typeof record.title !== "string" ||
      (record.goal !== null && typeof record.goal !== "string") ||
      record.intent !== null ||
      record.prompt !== `Gmail thread ${thread}` ||
      record.status !== "open" ||
      record.startPolicy !== "on-request" ||
      record.workspaceState !== "none" ||
      record.startedAt !== null ||
      typeof record.updatedAt !== "number"
    )
      return;
    const title = kind === "updated" ? (change.task?.title ?? record.title) : record.title;
    const goal =
      kind === "updated" && change.task?.goal !== undefined ? change.task.goal : record.goal;
    if (kind === "updated" && title === record.title && goal === record.goal) return;
    let expectedRecord: Row;
    if (kind === "updated") {
      expectedRecord = {
        ...record,
        title,
        goal,
        updatedAt: now,
        ...(title !== record.title ? { shortTitle: null } : {}),
      };
    } else {
      if (record.repoId !== null || record.delivery !== null) return;
      const policyRecord = record as unknown as Parameters<typeof effectiveTaskPolicies>[0];
      const closedPolicies = effectiveTaskPolicies(policyRecord);
      if (!closedPolicies) return;
      const mode = deliveryForRecord(policyRecord);
      expectedRecord = {
        ...record,
        status: "done",
        activity: null,
        closedReason: "finished",
        closedAt: now,
        gate: null,
        delivery: { closedPolicies, mode },
        pendingSettle: null,
        updatedAt: now,
      };
    }
    if (!isDeepStrictEqual(expectedRecord, after[id].record)) return;
    const otherIds = new Set([
      ...Object.keys(initial),
      ...Object.keys(before),
      ...Object.keys(after),
      ...Object.keys(final),
    ]);
    otherIds.delete(caller);
    otherIds.delete(id);
    if (
      [...otherIds].some(
        (key) =>
          !Object.hasOwn(initial, key) ||
          !isDeepStrictEqual(initial[key], before[key]) ||
          !isDeepStrictEqual(before[key], after[key]) ||
          !isDeepStrictEqual(after[key], final[key]),
      )
    )
      return;
    const prior = before[id].events;
    const next = after[id].events;
    const saved = prior
      .filter(
        (event: unknown) =>
          object(event) && event.kind === "note" && event.ref === `gmail-claim:${id}`,
      )
      .at(-1);
    let active: { owner: string; expiresAt: number } | null = null;
    if (saved !== undefined) {
      if (
        !object(saved) ||
        saved.taskId !== id ||
        saved.actor !== "crewmate" ||
        saved.feed !== false ||
        typeof saved.at !== "number" ||
        !Number.isSafeInteger(saved.at) ||
        saved.at > now ||
        !object(saved.data)
      )
        return;
      const claim = saved.data.gmailThreadClaim;
      if (claim !== null) {
        if (
          !object(claim) ||
          typeof claim.owner !== "string" ||
          !claim.owner.trim() ||
          claim.owner !== claim.owner.trim() ||
          typeof claim.expiresAt !== "number" ||
          !Number.isSafeInteger(claim.expiresAt) ||
          claim.expiresAt !== saved.at + 30 * 86_400_000 ||
          !isDeepStrictEqual(saved.data, {
            gmailThreadClaim: { owner: claim.owner, expiresAt: claim.expiresAt },
            journal: true,
          })
        )
          return;
        if (claim.expiresAt > now) active = { owner: claim.owner, expiresAt: claim.expiresAt };
      } else if (!isDeepStrictEqual(saved.data, { gmailThreadClaim: null, journal: true })) return;
    }
    if (
      change.expected !==
        identity(record.key, record.title, record.goal, record.status, record.updatedAt, active) ||
      next.length !== prior.length + 1 ||
      !prior.every((event: unknown, index: number) => isDeepStrictEqual(event, next[index]))
    )
      return;
    const edited = next.at(-1);
    if (
      !object(edited) ||
      typeof edited.id !== "number" ||
      !Number.isSafeInteger(edited.id) ||
      edited.id <= 0 ||
      edited.taskId !== id ||
      edited.at !== now ||
      edited.actor !== "crewmate" ||
      edited.ref !== null ||
      !object(edited.data)
    )
      return;
    if (kind === "closed") {
      if (
        edited.kind !== "status" ||
        edited.feed !== true ||
        !isDeepStrictEqual(edited.data, { status: "done", reason: "finished" })
      )
        return;
    } else {
      if (
        edited.kind !== "note" ||
        edited.feed !== false ||
        !isDeepStrictEqual(edited.data.changes, change.task) ||
        edited.data.news !== true
      )
        return;
      const allowed = new Set(["changes", "news", "specificationRevision", "journal"]);
      if (
        Object.keys(edited.data).some((key) => !allowed.has(key)) ||
        ("specificationRevision" in edited.data &&
          (typeof edited.data.specificationRevision !== "number" ||
            !Number.isSafeInteger(edited.data.specificationRevision) ||
            edited.data.specificationRevision < 0 ||
            edited.data.journal !== true)) ||
        ("journal" in edited.data && !("specificationRevision" in edited.data))
      )
        return;
    }
    const priorIds = new Set<number>();
    for (const entry of Object.values(before)) {
      if (!object(entry) || !Array.isArray(entry.events)) return;
      for (const event of entry.events) {
        if (
          !object(event) ||
          typeof event.id !== "number" ||
          !Number.isSafeInteger(event.id) ||
          event.id <= 0 ||
          priorIds.has(event.id)
        )
          return;
        priorIds.add(event.id);
      }
    }
    const editId = edited.id;
    if ([...priorIds].some((eventId) => eventId >= editId) || !Array.isArray(after[caller].events))
      return;
    const added = after[caller].events.filter(
      (event: unknown) => object(event) && !priorIds.has(event.id as number),
    );
    if (
      added.length !== 1 ||
      !object(added[0]) ||
      typeof added[0].id !== "number" ||
      added[0].id <= editId
    )
      return;
    if (!object(op.answer) || typeof op.answer.text !== "string") return;
    const spans = fencedSpans(op.answer.text);
    if (spans.length !== 1 || spans[0]?.label !== GOOGLE_DATA_FENCE || !spans[0].closed) return;
    const response: unknown = JSON.parse(spans[0].words);
    const task = {
      key: record.key,
      title,
      goal,
      status: kind === "closed" ? "done" : "open",
      claim: kind === "closed" ? null : active,
      revision: identity(
        record.key,
        title,
        goal,
        kind === "closed" ? "done" : "open",
        now,
        kind === "closed" ? null : active,
      ),
    };
    if (!object(response) || !isDeepStrictEqual(response.task, task)) return;
    return { kind, id, key: record.key };
  } catch {
    return;
  }
}

export function nativeThreadUnchanged(
  journal: unknown,
  binding: string,
  mailbox: string,
  thread: string,
  message: string,
  now: number,
): { kind: "unchanged" } | undefined {
  try {
    if (
      nativeHouseholdVerdict(journal, binding, thread, message, mailbox, now) !== "noise" ||
      !object(journal) ||
      !object(journal.initial) ||
      !object(journal.initial.native) ||
      typeof journal.initial.native.caller !== "string" ||
      !object(journal.initial.native.tasks) ||
      !object(journal.final) ||
      !object(journal.final.native) ||
      !Array.isArray(journal.operations)
    )
      return;
    const caller = journal.initial.native.caller;
    const initial = journal.initial.native.tasks;
    if (
      !object(initial[caller]) ||
      !object(initial[caller].record) ||
      typeof initial[caller].record.projectId !== "string"
    )
      return;
    const callerRecord = initial[caller].record;
    const id = `gmail-thread-${identity(callerRecord.projectId, mailbox.toLowerCase(), thread)}`;
    if (Object.hasOwn(initial, id)) {
      const entry = initial[id];
      if (
        !object(entry) ||
        !object(entry.record) ||
        !Array.isArray(entry.events) ||
        entry.record.id !== id ||
        entry.record.projectId !== callerRecord.projectId ||
        entry.record.prompt !== `Gmail thread ${thread}` ||
        (entry.record.status !== "open" && entry.record.status !== "done") ||
        entry.record.startPolicy !== "on-request" ||
        entry.record.workspaceState !== "none" ||
        entry.record.startedAt !== null
      )
        return;
      const saved = entry.events
        .filter(
          (event: unknown) =>
            object(event) && event.kind === "note" && event.ref === `gmail-claim:${id}`,
        )
        .at(-1);
      if (saved !== undefined) {
        if (
          !object(saved) ||
          saved.taskId !== id ||
          saved.actor !== "crewmate" ||
          saved.feed !== false ||
          typeof saved.at !== "number" ||
          !Number.isSafeInteger(saved.at) ||
          saved.at > now ||
          !object(saved.data)
        )
          return;
        const claim = saved.data.gmailThreadClaim;
        if (claim === null) {
          if (!isDeepStrictEqual(saved.data, { gmailThreadClaim: null, journal: true })) return;
        } else {
          if (
            !object(claim) ||
            typeof claim.owner !== "string" ||
            !claim.owner.trim() ||
            claim.owner !== claim.owner.trim() ||
            typeof claim.expiresAt !== "number" ||
            !Number.isSafeInteger(claim.expiresAt) ||
            claim.expiresAt !== saved.at + 30 * 86_400_000 ||
            !isDeepStrictEqual(saved.data, {
              gmailThreadClaim: { owner: claim.owner, expiresAt: claim.expiresAt },
              journal: true,
            })
          )
            return;
          if (entry.record.status === "open" && claim.expiresAt > now) return;
        }
      }
    }
    const unchanged = (native: unknown) => {
      if (
        !object(native) ||
        native.caller !== caller ||
        !object(native.tasks) ||
        !object(native.tasks[caller]) ||
        !isDeepStrictEqual(native.tasks[caller].record, callerRecord)
      )
        return false;
      const tasks = native.tasks;
      const keys = new Set([...Object.keys(initial), ...Object.keys(tasks)]);
      keys.delete(caller);
      return [...keys].every(
        (key) =>
          Object.hasOwn(initial, key) &&
          Object.hasOwn(tasks, key) &&
          isDeepStrictEqual(initial[key], tasks[key]),
      );
    };
    if (!unchanged(journal.final.native)) return;
    for (const operation of journal.operations) {
      if (
        !object(operation) ||
        !object(operation.before) ||
        !object(operation.after) ||
        !unchanged(operation.before.native) ||
        !unchanged(operation.after.native)
      )
        return;
    }
    return { kind: "unchanged" };
  } catch {
    return;
  }
}
