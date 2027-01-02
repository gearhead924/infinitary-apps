import { NOTICE_ACCEPTED } from "@shared/integrations";
import { fencedSpans } from "@shared/outsideData";
import { afterEach, expect, it } from "vitest";
import { googleWorld, probeArrived } from "../../../../../tests/helpers/googleWorld";
import { condenseActivity } from "../../../tasks/recordActivity";
import { seedTask } from "../../../tasks/seedTask";
import { TaskService } from "../../../tasks/taskService";
import { seedProject } from "../../../workspace/seedProject";

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  for (const run of cleanup.splice(0).reverse()) await run();
});

const action = "gmail_thread_task";
const day = 86_400_000;

it("keeps native Gmail thread work and message outcomes behind an individual project-scoped grant", async () => {
  const { google, db, tasks, clock, integrations, readers } = await googleWorld(cleanup).then(
    async (world) => {
      await world.integrations.signIn("google", NOTICE_ACCEPTED);
      await probeArrived(world);
      return world;
    },
  );
  for (const id of ["home", "other"]) {
    seedProject(db, { id, name: id, path: `/${id}` });
  }
  const run = seedTask(tasks, { id: "run", title: "Mail intake", status: "idle", repoId: "home" });
  const later = seedTask(tasks, {
    id: "later",
    title: "Next intake",
    status: "idle",
    repoId: "home",
  });
  const other = seedTask(tasks, {
    id: "other-run",
    title: "Other intake",
    status: "idle",
    repoId: "other",
  });
  const reader = seedTask(tasks, {
    id: "reader",
    title: "Outside reading",
    status: "idle",
    repoId: "home",
  });
  readers.add(reader.id);
  const reason = "Keep the result of mail intake on its native task.";
  const call = (input: unknown, taskId = run.id) =>
    integrations.call({ kind: "task", taskId }, "Google", action, input, reason);
  const lookup = { op: "read", thread: "thread-1" };
  const record = (message: string, verdict: string, change?: unknown) => ({
    op: "record",
    thread: lookup.thread,
    message,
    verdict,
    ...(change ? { change } : {}),
  });
  const answer = async (input: unknown, taskId?: string) => {
    const got = await call(input, taskId);
    expect(got.refused, got.text).toBeUndefined();
    const span = fencedSpans(got.text)[0];
    expect(span?.words).toBeTruthy();
    return JSON.parse(span?.words ?? "") as {
      task: {
        key: string;
        title: string;
        goal: string | null;
        revision: string;
        status: string;
        claim: { owner: string; expiresAt: number } | null;
      } | null;
      outcome?: { message: string; verdict: string };
      replayed?: boolean;
    };
  };

  const row = () => integrations.view().integrations.find((entry) => entry.id === "google");
  expect(row()?.actions.find((entry) => entry.name === action)).toMatchObject({ rule: "ask" });
  const mailCalls = google.calls("gmail").length;
  expect(await call(lookup)).toMatchObject({
    refused: "refused",
    text: expect.stringContaining("Selected projects"),
  });
  integrations.configure("google", { useOn: [run.projectId] });
  integrations.setGroupRule("google", "changes", true);
  expect(row()?.actions.find((entry) => entry.name === action)?.rule).toBe("ask");
  const parked = await call(record("held-1", "Not yet approved"));
  expect(parked).toMatchObject({ asking: expect.any(String) });
  integrations.configure("google", { useOn: null });
  expect(await integrations.sendAsk(run.id, parked.asking ?? "")).toMatchObject({
    ok: false,
    outcome: { kind: "refused", why: expect.stringContaining("Selected projects") },
  });
  integrations.configure("google", { useOn: [run.projectId] });
  integrations.setRule("google", action, true);
  expect(await call(lookup, other.id)).toMatchObject({ refused: "refused" });
  expect(await call(lookup, reader.id)).toMatchObject({ refused: "refused" });
  expect(await call({ ...lookup, task: other.key })).toMatchObject({ refused: "invalid" });

  const before = tasks.listLive().length;
  expect(await answer(record("noise-1", "Unclaimed noise"))).toMatchObject({ task: null });
  expect(tasks.listLive()).toHaveLength(before);
  const created = await answer(
    record("action-1", "Keep this thread", {
      expected: null,
      task: { title: "Repair appointment", goal: "Book a time" },
      claim: { owner: "house" },
    }),
  );
  expect(created.task?.claim).toEqual({ owner: "house", expiresAt: clock.now + 30 * day });
  const task = tasks.byKey(created.task?.key ?? "");
  expect(task).toMatchObject({
    projectId: run.projectId,
    startPolicy: "on-request",
    status: "open",
  });
  if (!task || !created.task) throw new Error("No native thread record");
  tasks.updateFields(task.id, { goal: "Check with the owner first" }, "captain");

  const stale = await call(
    record("action-2", "Renew the claim", {
      expected: created.task.revision,
      claim: { owner: "house" },
    }),
    later.id,
  );
  expect(stale).toMatchObject({ refused: "refused", text: expect.stringContaining("changed") });
  const current = (await answer(lookup, later.id)).task;
  expect(current?.goal).toBe("Check with the owner first");
  clock.now += 29 * day;
  const renewed = (
    await answer(
      record("action-2", "Renew the claim", {
        expected: current?.revision,
        claim: { owner: "house" },
        task: { title: "Repair appointment confirmed" },
      }),
      later.id,
    )
  ).task;
  expect(renewed).toMatchObject({
    key: task.key,
    title: "Repair appointment confirmed",
    goal: "Check with the owner first",
    claim: { expiresAt: clock.now + 30 * day },
  });
  expect(
    await answer(
      record("action-1", "Do not replace a verdict", { expected: null, close: true }),
      later.id,
    ),
  ).toMatchObject({
    replayed: true,
    outcome: { message: "action-1", verdict: "Keep this thread" },
  });
  expect(
    await call(
      record("action-3", "Reassign early", {
        expected: renewed?.revision,
        claim: { owner: "other" },
      }),
    ),
  ).toMatchObject({ refused: "refused" });

  clock.now += 30 * day;
  const expired = (await answer(lookup)).task;
  expect(expired?.claim).toBeNull();
  const reclaimed = (
    await answer(
      record("action-3", "Reassign after expiry", {
        expected: expired?.revision,
        claim: { owner: "other" },
      }),
    )
  ).task;
  expect(reclaimed?.claim?.owner).toBe("other");
  const released = (
    await answer(
      record("noise-2", "Noise released the claim", {
        expected: reclaimed?.revision,
        claim: null,
      }),
    )
  ).task;
  expect(released).toMatchObject({
    key: task.key,
    status: "open",
    claim: null,
    goal: "Check with the owner first",
  });
  expect(
    (
      await answer(
        record("action-4", "Finished", {
          expected: released?.revision,
          close: true,
        }),
      )
    ).task,
  ).toMatchObject({ key: task.key, status: "done" });
  expect(
    await call(
      record("action-5", "Do not duplicate closed work", {
        expected: null,
        task: { title: "Duplicate" },
      }),
    ),
  ).toMatchObject({ refused: "refused" });
  expect(tasks.timeline(run.id).filter((event) => event.data?.gmailMessageOutcome)).toHaveLength(5);
  expect(tasks.timeline(later.id).filter((event) => event.data?.gmailMessageOutcome)).toHaveLength(
    1,
  );
  const reopened = new TaskService({ db, strict: true });
  expect(reopened.byKey(task.key ?? "")?.status).toBe("done");
  expect(reopened.timeline(run.id)).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        data: expect.objectContaining({
          gmailMessageOutcome: { message: "noise-2", verdict: "Noise released the claim" },
        }),
      }),
    ]),
  );
  expect(condenseActivity(reopened.timeline(task.id), String).map((row) => row.text)).not.toContain(
    "",
  );
  expect(google.calls("gmail")).toHaveLength(mailCalls);
  integrations.configure("google", { useOn: null });
  expect(await call(lookup)).toMatchObject({ refused: "refused" });
});

it("releases only the claim on an existing thread, without recording another Gmail verdict", async () => {
  const world = await googleWorld(cleanup);
  const { google, integrations, db, tasks } = world;
  await integrations.signIn("google", NOTICE_ACCEPTED);
  await probeArrived(world);
  seedProject(db, { id: "home", name: "Home", path: "/home" });
  const run = seedTask(tasks, { id: "run", title: "Mail intake", status: "idle", repoId: "home" });
  const caller = { kind: "task", taskId: run.id } as const;
  const call = (input: unknown) =>
    integrations.call(caller, "Google", action, input, "The owner asked to release this claim.");
  const payload = (text: string) => JSON.parse(fencedSpans(text)[0]?.words ?? "");
  const thread = "thread-1";
  const lookup = { op: "read", thread };
  const message = { op: "record", thread, message: "msg-1", verdict: "Keep this thread" };
  const mailCalls = google.calls("gmail").length;
  integrations.configure("google", { useOn: [run.projectId] });
  integrations.setRule("google", action, true);
  const created = payload(
    (
      await call({
        ...message,
        change: {
          expected: null,
          task: { title: "Repair appointment", goal: "Book a time" },
          claim: { owner: "house" },
        },
      })
    ).text,
  ).task;
  const originalVerdicts = () =>
    tasks.timeline(run.id).filter((event) => event.data?.gmailMessageOutcome);
  const verdicts = originalVerdicts();
  const release = { op: "release", thread, expected: created.revision };
  expect(await call({ ...release, message: "made-up" })).toMatchObject({ refused: "invalid" });
  expect(await call({ ...release, thread: "missing" })).toMatchObject({
    refused: "refused",
    text: expect.stringContaining("no thread task"),
  });
  integrations.configure("google", { useOn: null });
  expect(await call(release)).toMatchObject({ refused: "refused" });
  integrations.configure("google", { useOn: [run.projectId] });
  integrations.setRule("google", action, false);
  const held = await call(release);
  expect(held).toMatchObject({ asking: expect.any(String) });
  const task = tasks.byKey(created.key);
  if (!task) throw new Error("No native thread record");
  expect(tasks.timeline(task.id).filter((event) => event.data?.gmailThreadClaim === null)).toEqual(
    [],
  );
  const allowed = await integrations.sendAsk(run.id, held.asking ?? "");
  expect(allowed.outcome).toEqual({ kind: "ran" });

  integrations.setRule("google", action, true);
  const released = { ...created, claim: null, revision: expect.any(String) };
  const result = payload((await call(lookup)).text);
  expect(result).toEqual({ task: released });
  expect(payload(allowed.answer ?? "")).toEqual(result);
  expect(result.task.revision).not.toBe(created.revision);
  expect(originalVerdicts()).toEqual(verdicts);
  expect(payload((await call({ ...message, verdict: "Different verdict" })).text)).toEqual({
    task: released,
    outcome: { message: "msg-1", verdict: "Keep this thread" },
    replayed: true,
  });

  const reclaimed = payload(
    (
      await call({
        ...message,
        message: "msg-2",
        change: { expected: result.task.revision, claim: { owner: "house" } },
      })
    ).text,
  ).task;
  expect(reclaimed.claim).toEqual(created.claim);
  expect(await call(release)).toMatchObject({
    refused: "refused",
    text: expect.stringContaining("changed"),
  });
  expect(payload((await call(lookup)).text)).toEqual({ task: reclaimed });
  expect(originalVerdicts()).toHaveLength(2);
  expect(google.calls("gmail")).toHaveLength(mailCalls);
});
