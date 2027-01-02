import { createHash } from "node:crypto";
import { TASK_TITLE_MAX } from "@shared/taskTitle";
import { z } from "zod";
import { timelineEventIdentity } from "../storage/taskEventStore";
import type { TaskRecord } from "../storage/taskRecords";
import type { TaskService } from "./taskService";
import type { TaskWriter } from "./taskWriter";

const mailId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const claimOwner = z.string().trim().min(1).max(120);
const claim = z.strictObject({ owner: claimOwner, expiresAt: z.number() });
const verdict = z.string().trim().min(1).max(2_000);
const revision = z.string().min(1).max(64);
const change = z.strictObject({
  expected: revision.nullable(),
  task: z
    .strictObject({
      title: z.string().trim().min(1).max(TASK_TITLE_MAX).optional(),
      goal: z.string().trim().min(1).max(2_000).nullable().optional(),
    })
    .optional(),
  claim: z.strictObject({ owner: claimOwner }).nullable().optional(),
  close: z.literal(true).optional(),
});
export const gmailThreadTaskInput = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("read"), thread: mailId }),
  z.strictObject({ op: z.literal("release"), thread: mailId, expected: revision }),
  z.strictObject({
    op: z.literal("record"),
    thread: mailId,
    message: mailId,
    verdict,
    change: change.optional(),
  }),
]);
export type GmailThreadTaskInput = z.infer<typeof gmailThreadTaskInput>;

const outcomeSchema = z.strictObject({ message: mailId, verdict });
const CLAIM_LIFETIME = 30 * 86_400_000;

function identity(...parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("base64url");
}

function ensureEditable(record: TaskRecord): void {
  if (
    record.status !== "open" ||
    record.startedAt !== null ||
    record.startPolicy !== "on-request" ||
    record.workspaceState !== "none"
  )
    // i18n-exempt: integration refusals are served to a crewmate's model.
    throw new Error(
      "Only an open, unstarted thread task waiting On request can be changed. Record a Gmail message without a change, or ask the owner to handle the task.",
    );
}

/** Identity lives on the native task. Its claim and the run's verdict are indexed timeline notes. */
export function gmailThreadTask(
  tasks: TaskService,
  writer: TaskWriter,
  caller: string,
  mailbox: string,
  input: GmailThreadTaskInput,
) {
  return tasks.together(() => {
    const run = tasks.get(caller);
    const project = run && tasks.projects.get(run.projectId);
    // i18n-exempt: integration refusals are served to a crewmate's model.
    if (
      run?.status !== "active" ||
      run.shape?.unsafe_data_reader ||
      !project ||
      project.archivedAt !== null
    )
      throw new Error("Run this action from an active crewmate task in an allowed project.");
    const id = `gmail-thread-${identity(project.id, mailbox.toLowerCase(), input.thread)}`;
    const claimRef = `gmail-claim:${id}`;
    const now = writer.now();
    const by = "crewmate" as const;
    const taskState = (record: TaskRecord | undefined) => {
      if (!record) return null;
      if (record.projectId !== project.id)
        throw new Error(
          "The owner moved this thread task to another project. No task was read or changed.",
        );
      const claimEvent = writer.events.latestEventForRef(["note"], claimRef);
      const saved = claim.safeParse(claimEvent?.data?.gmailThreadClaim);
      const active =
        record.status === "open" && saved.success && saved.data.expiresAt > now ? saved.data : null;
      return {
        key: record.key,
        title: record.title,
        goal: record.goal,
        status: record.status,
        claim: active,
        revision: identity(
          record.key,
          record.title,
          record.goal,
          record.status,
          record.updatedAt,
          active,
          claimEvent && timelineEventIdentity(claimEvent),
        ),
      };
    };
    const record = tasks.get(id);
    const current = taskState(record);
    if (input.op === "read") return { task: current };

    const writeClaim = (value: z.infer<typeof claim> | null) =>
      writer.addEvent({
        taskId: id,
        at: now,
        actor: by,
        kind: "note",
        ref: claimRef,
        text: "",
        data: { gmailThreadClaim: value, journal: true },
        feed: false,
      });
    const expectRevision = (expected: string | null) => {
      if (expected !== (current?.revision ?? null))
        throw new Error("The thread task changed. Read it again before changing it.");
    };
    if (input.op === "release") {
      if (!record || !current) throw new Error("There is no thread task to release a claim on.");
      expectRevision(input.expected);
      ensureEditable(record);
      if (!current.claim) return { task: current };
      writeClaim(null);
      return { task: taskState(record) };
    }

    const messageRef = `gmail-message:${identity(id, input.message)}`;
    const prior = outcomeSchema.safeParse(
      writer.events.latestDataForRef(["note"], messageRef)?.gmailMessageOutcome,
    );
    if (prior.success) return { task: current, outcome: prior.data, replayed: true as const };

    const patch = input.change;
    if (patch) {
      expectRevision(patch.expected);
      if (patch.close && (patch.task || patch.claim !== undefined))
        throw new Error(
          "Close a thread task without a title, goal or claim change; closing releases its claim.",
        );
      if (record) ensureEditable(record);
      if (patch.claim && current?.claim && current.claim.owner !== patch.claim.owner)
        throw new Error(
          "Another owner holds the active claim. Let the claim expire or release it explicitly before reassigning it.",
        );
      if (!record) {
        if (!patch.task?.title || patch.close)
          throw new Error(
            "There is no thread task. Supply a title to create it, or record the outcome without a change.",
          );
        tasks.create({
          id,
          title: patch.task.title,
          goal: patch.task.goal,
          // i18n-exempt: prompt supplied to the crewmate if the owner starts the task.
          prompt: `Gmail thread ${input.thread}`,
          repoId: null,
          projectId: project.id,
          startPolicy: "on-request",
          actor: by,
        });
      } else if (patch.task) {
        tasks.updateFields(id, patch.task, by);
      }
      if (patch.close) {
        const live = (part: TaskRecord) => part.status === "open" || part.status === "active";
        if (
          [
            ...tasks.graph.children(id),
            ...tasks.graph.blockers(id),
            ...tasks.graph.blocking(id),
          ].some(live)
        )
          throw new Error(
            "This thread task has live task relationships. Record the outcome without closing it and ask the owner to settle it.",
          );
        tasks.close(id, { status: "done", reason: "finished", actor: by });
      } else if (patch.claim || (patch.claim === null && current?.claim)) {
        writeClaim(
          patch.claim ? { owner: patch.claim.owner, expiresAt: now + CLAIM_LIFETIME } : null,
        );
      }
    }
    const outcome = { message: input.message, verdict: input.verdict };
    writer.addEvent({
      taskId: caller,
      at: now,
      actor: by,
      kind: "note",
      ref: messageRef,
      text: `${outcome.message}: ${outcome.verdict}`,
      data: { gmailMessageOutcome: outcome, gmailThread: input.thread, journal: true, news: true },
      feed: false,
    });
    return { task: taskState(tasks.get(id)), outcome };
  });
}
