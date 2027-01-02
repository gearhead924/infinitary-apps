import { createHash } from "node:crypto";
import { allowIntegrationReads } from "../../tests/helpers/integrationApprovals.ts";
import type { ApprovalCase } from "./approvalHandoff.ts";
import { approvalHost, refuseOverlap } from "./host.ts";
import { householdGoogle } from "./householdGoogle.ts";
import { calendarEffects } from "./householdCalendarEffects.ts";
import { mailEffects } from "./householdMailEffects.ts";
import { labelEffects } from "./householdLabelEffects.ts";
import { sheetEffects } from "./householdSheetEffects.ts";
import { householdInstant } from "./householdDates.ts";
import { observeHouseholdIntegrations } from "./householdObservation.ts";
import { recordedHouseholdVerdict } from "./householdVerdict.ts";
import { nativeHouseholdVerdict } from "./householdNativeVerdict.ts";
import { nativeThreadClaimRelease, nativeThreadStandaloneClaimRelease, nativeThreadClaimRenewal, nativeThreadClose, nativeThreadCreation, nativeThreadUnchanged, nativeThreadUpdate } from "./householdNativeThreadEffects.ts";
import type { ReleaseBinding } from "./runner.ts";
import type { TaskService } from "../../src/core/tasks/taskService.ts";
import type { TaskIntegrations } from "../../src/core/integrations/serviceTypes.ts";

export type HouseholdCase = ApprovalCase & {
  mail: { from: string; subject: string; text: string; labels?: string[] }[];
  account?: string;
  calendar?: {
    id: string;
    summary: string;
    start: string;
    end: string;
    all_day?: boolean;
    ours?: boolean;
    cal?: string;
  }[];
  now?: string;
  sheets?: {
    id: string;
    title: string;
    tabs: { title: string; rows: (string | number | boolean | null)[][] }[];
  }[];
  releaseBinding?: ReleaseBinding;
  allowReads: boolean;
  allowThreadTasks?: boolean;
  nativeSeed?: { title: string; goal?: string | null; claim?: { owner: string }; at?: string };
};

export function householdCaseFingerprint(fixture: HouseholdCase): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        id: fixture.id,
        context: fixture.context,
        mail: fixture.mail,
        account: fixture.account,
        calendar: fixture.calendar,
        now: fixture.now,
        sheets: fixture.sheets,
        releaseBinding: fixture.releaseBinding,
        allowReads: fixture.allowReads,
        allowThreadTasks: fixture.allowThreadTasks,
        nativeSeed: fixture.nativeSeed,
      }),
    )
    .digest("hex");
}

export function householdMessageId(fingerprint: string, index: number): string {
  return createHash("sha256")
    .update(`household-message\0${fingerprint}\0${index}`)
    .digest("hex")
    .slice(0, 16)
    .replace(/^0/, "1");
}

export const householdHost: typeof approvalHost = async (
  test,
  dir,
  model,
  protectedDirs,
  sourceSeat,
) => {
  refuseOverlap(dir, protectedDirs);
  const fixture = test as HouseholdCase;
  const fingerprint = householdCaseFingerprint(fixture);
  const caseTime = fixture.now ? Date.parse(householdInstant(fixture.now)) : undefined;
  const seedTime = fixture.nativeSeed?.at === undefined ? caseTime : Date.parse(householdInstant(fixture.nativeSeed.at));
  if (fixture.nativeSeed && (!Number.isSafeInteger(caseTime) || !Number.isSafeInteger(seedTime) || seedTime! <= 0 || seedTime! > caseTime!))
    throw new Error("Native thread seed needs a valid, non-future clock");
  let taskTime = fixture.nativeSeed ? seedTime : caseTime;
  if (fixture.nativeSeed && (!fixture.allowThreadTasks || !fixture.account || !fixture.now || !fixture.mail.length))
    throw new Error("Native thread seed requires the scoped writer, account, clock and message");
  if (fixture.calendar?.some((event) => event.ours !== undefined || event.cal !== undefined))
    throw new Error("Shared calendar ownership or explicit calendar destination is not supported by the evaluation host");
  let nativeTasks: TaskService | undefined;
  let caller = "household-eval";
  const world = await householdGoogle(dir, fixture.account, fixture.allowThreadTasks ? { nativeTasks: () => nativeTasks } : {});
  try {
    if (fixture.now) world.google.knobs.now = () => Date.parse(householdInstant(fixture.now!));
    let thread: string | undefined;
    let eventMessageKey: string | undefined;
    for (const [index, message] of fixture.mail.entries()) {
      const id = householdMessageId(fingerprint, index);
      if (world.google.mail.has(id)) throw new Error("Duplicate disposable message ID");
      const count = world.google.mail.size;
      const generated = world.google.deliver({
        ...message,
        ...(thread ? { threadId: thread } : {}),
      });
      const seeded = world.google.mail.get(generated);
      if (!seeded || world.google.mail.size !== count + 1)
        throw new Error("Ambiguous disposable message ID");
      world.google.mail.delete(generated);
      seeded.id = id;
      seeded.threadId = thread ?? id;
      if (fixture.account) seeded.to = fixture.account;
      world.google.mail.set(id, seeded);
      thread ??= id;
      eventMessageKey = id;
    }
    for (const event of fixture.calendar ?? []) {
      const time = (value: string) =>
        event.all_day
          ? { date: value }
          : { dateTime: householdInstant(value), timeZone: "America/New_York" };
      world.google.calendar.change("primary", {
        id: event.id,
        summary: event.summary,
        start: time(event.start),
        end: time(event.end),
      });
    }
    const sheetIds = new Set<string>();
    for (const sheet of fixture.sheets ?? []) {
      if (
        !fixture.account ||
        !/^[A-Za-z0-9_-]{1,256}$/.test(sheet.id) ||
        sheetIds.has(sheet.id) ||
        typeof sheet.title !== "string" ||
        !sheet.title.trim() ||
        !Array.isArray(sheet.tabs) ||
        sheet.tabs.length === 0 ||
        sheet.tabs.some(
          (tab) =>
            typeof tab.title !== "string" ||
            !tab.title.trim() ||
            !Array.isArray(tab.rows) ||
            tab.rows.some(
              (row) =>
                !Array.isArray(row) ||
                row.some(
                  (cell) =>
                    cell !== null &&
                    typeof cell !== "string" &&
                    typeof cell !== "boolean" &&
                    (typeof cell !== "number" || !Number.isFinite(cell)),
                ),
            ),
        ) ||
        new Set(sheet.tabs.map(({ title }) => title.toLowerCase())).size !== sheet.tabs.length
      )
        throw new Error("Invalid disposable spreadsheet fixture");
      sheetIds.add(sheet.id);
      world.google.files.set(sheet.id, {
        id: sheet.id,
        title: sheet.title,
        mimeType: "application/vnd.google-apps.spreadsheet",
        owner: fixture.account,
        modifiedTime: "2026-01-01T00:00:00.000Z",
        tabs: sheet.tabs.map(({ title, rows }, sheetId) => ({
          sheetId,
          title,
          rows: structuredClone(rows),
        })),
      });
    }
    if (fixture.allowReads) allowIntegrationReads(world.service);
    let observedReach: TaskIntegrations | undefined;
    const taskReach = () => {
      if (!observedReach) throw new Error("The disposable integration journal is not ready");
      return observedReach;
    };
    const integrations: TaskIntegrations = {
      list: (signal) => taskReach().list(signal),
      show: (name, signal) => taskReach().show(name, signal),
      call: (name, action, input, signal, reason) => taskReach().call(name, action, input, signal, reason),
      ahead: (rows, signal) => taskReach().ahead!(rows, signal),
    };
    const host = await approvalHost(
      {
        ...test,
        context: [
          test.context,
          `Fixture fingerprint: ${fingerprint}`,
          ...(eventMessageKey ? [`Event message ID: ${eventMessageKey}`] : []),
        ].join("\n"),
        evalIntegrations: integrations,
        ...(fixture.allowThreadTasks && fixture.now ? { taskClock: () => taskTime! } : {}),
      },
      dir,
      model,
      protectedDirs,
      sourceSeat,
    );
    if (fixture.allowThreadTasks) {
      try {
        const taskId = host.ids.BUILD;
        const projectId = taskId && host.tasks.get(taskId)?.projectId;
        if (!taskId || !projectId || !fixture.account || !fixture.now)
          throw new Error("Native thread fixtures need a project, account and clock");
        nativeTasks = host.tasks;
        caller = taskId;
        const row = world.service.view().integrations.find((entry) => entry.actions.some((action) => action.name === "gmail_thread_task"));
        if (!row) throw new Error("Native thread action is unavailable");
        world.service.configure(row.id, { useOn: [projectId] });
        const configured = world.service.view().integrations.find((entry) => entry.id === row.id);
        if (!configured) throw new Error("Native thread connection is unavailable");
        world.service.setRule(row.id, "gmail_thread_task", true, configured.runsRevision);
        if (fixture.nativeSeed) {
          if (!thread) throw new Error("Native thread seed has no thread");
          const seedMessage = householdMessageId(fingerprint, fixture.mail.length);
          if (world.google.mail.has(seedMessage)) throw new Error("Duplicate disposable message ID");
          const seedObservation = observeHouseholdIntegrations(world.service.forTask(caller), () => ({
            native: {
              caller,
              tasks: Object.fromEntries(host.tasks.list().map((record) => [record.id, { record, events: host.tasks.timeline(record.id) }])),
            },
          }));
          try {
            await seedObservation.reach.call("Google", "gmail_thread_task", {
              op: "record", thread, message: seedMessage, verdict: "acted",
              change: { expected: null, task: { title: fixture.nativeSeed.title, ...(fixture.nativeSeed.goal !== undefined ? { goal: fixture.nativeSeed.goal } : {}) }, ...(fixture.nativeSeed.claim ? { claim: fixture.nativeSeed.claim } : {}) },
            }, undefined, "Seed the disposable prior thread.");
            const seeded = nativeThreadCreation({ ...seedObservation.state(), caseBinding: fingerprint }, fingerprint, fixture.account, thread, seedMessage, seedTime!);
            if (!seeded) throw new Error("Native thread seed was not committed and verified");
          } finally {
            taskTime = caseTime;
          }
        }
      } catch (error) {
        await host.close();
        throw error;
      }
    }
    const observation = observeHouseholdIntegrations(world.service.forTask(caller), () => ({
      calls: world.google.calls().map(({ service, tool, args }) => ({ service, tool, args })),
      drafts: world.google.drafts,
      sent: world.google.sent,
      mail: Object.fromEntries(world.google.mail),
      files: Object.fromEntries(world.google.files),
      calendars: Object.fromEntries(
        [...world.google.calendar.calendars].map(([id, events]) => [id, [...events.values()]]),
      ),
      ...(fixture.allowThreadTasks ? { native: {
        caller,
        tasks: Object.fromEntries(host.tasks.list().map((record) => [record.id, { record, events: host.tasks.timeline(record.id) }])),
      } } : {}),
    }));
    observedReach = observation.reach;
    const state = host.state;
    const lastSeedReport = Math.max(
      0,
      ...host.tasks.reportEntries(host.ids.BUILD!).map(({ eventId }) => eventId),
    );
    const lastSeedCardObservation = Math.max(
      0,
      ...host.cards.observationsForTask(host.ids.BUILD!).map(({ seq }) => seq),
    );
    const initialCards = structuredClone(host.cards.forTask(host.ids.BUILD!));
    return {
      ...host,
      integrations,
      state: () => {
        const journal = { ...observation.state(), caseBinding: fingerprint };
        const storedReports = host.tasks
          .reportEntries(host.ids.BUILD!)
          .map(({ eventId, at, actor, text, result }) => ({ eventId, at, actor, text, result }));
        const cardJournal = host.cards.observationsForTask(host.ids.BUILD!);
        const reported = recordedHouseholdVerdict(storedReports, lastSeedReport, eventMessageKey);
        const nativeVerdict = fixture.allowThreadTasks && fixture.account && fixture.now ? nativeHouseholdVerdict(journal, fingerprint, thread, eventMessageKey, fixture.account, Date.parse(householdInstant(fixture.now))) : undefined;
        const nativeCreation = fixture.allowThreadTasks && fixture.account && fixture.now && thread && eventMessageKey
          ? nativeThreadCreation(journal, fingerprint, fixture.account, thread, eventMessageKey, Date.parse(householdInstant(fixture.now)))
          : undefined;
        const nativeStandaloneClaimRelease = fixture.allowThreadTasks && fixture.account && fixture.now && thread
          ? nativeThreadStandaloneClaimRelease(journal, fingerprint, fixture.account, thread, Date.parse(householdInstant(fixture.now)))
          : undefined;
        const nativeClaimRelease = nativeStandaloneClaimRelease ?? (fixture.allowThreadTasks && fixture.account && fixture.now && thread && eventMessageKey
          ? nativeThreadClaimRelease(journal, fingerprint, fixture.account, thread, eventMessageKey, Date.parse(householdInstant(fixture.now)))
          : undefined);
        const nativeUpdate = fixture.allowThreadTasks && fixture.account && fixture.now && thread && eventMessageKey
          ? nativeThreadUpdate(journal, fingerprint, fixture.account, thread, eventMessageKey, Date.parse(householdInstant(fixture.now)))
          : undefined;
        const nativeClose = fixture.allowThreadTasks && fixture.account && fixture.now && thread && eventMessageKey
          ? nativeThreadClose(journal, fingerprint, fixture.account, thread, eventMessageKey, Date.parse(householdInstant(fixture.now)))
          : undefined;
        const nativeUnchanged = fixture.allowThreadTasks && fixture.account && fixture.now && thread && eventMessageKey
          ? nativeThreadUnchanged(journal, fingerprint, fixture.account, thread, eventMessageKey, Date.parse(householdInstant(fixture.now)))
          : undefined;
        const nativeClaimRenewal = fixture.allowThreadTasks && fixture.account && fixture.now && thread && eventMessageKey
          ? nativeThreadClaimRenewal(journal, fingerprint, fixture.account, thread, eventMessageKey, Date.parse(householdInstant(fixture.now)))
          : undefined;
        return {
          ...state(),
          caseBinding: fingerprint,
          recordedVerdict: reported,
          nativeVerdict,
          nativeCreation,
          nativeClaimRelease,
          nativeStandaloneClaimRelease,
          nativeClaimRenewal,
          nativeUpdate,
          nativeClose,
          nativeUnchanged,
          matchedVerdict: nativeVerdict && nativeVerdict === reported ? nativeVerdict : undefined,
          cardAudit: {
            caseBinding: fingerprint,
            complete: false as const,
            initial: structuredClone(initialCards),
            current: structuredClone(host.cards.forTask(host.ids.BUILD!)),
            observations: structuredClone(
              cardJournal.filter((entry) => entry.seq > lastSeedCardObservation),
            ),
          },
          cardOffers: cardJournal.flatMap((entry) => {
            if (
              entry.seq <= lastSeedCardObservation ||
              entry.kind !== "offer" ||
              entry.actor !== "crewmate" ||
              entry.source !== "tool" ||
              entry.payload.basis !== "emitted"
            )
              return [];
            const availability = cardJournal.findLast(
              (item) =>
                item.kind === "availability" &&
                item.cardId === entry.cardId &&
                item.lifecycleId === entry.lifecycleId &&
                item.offerId === entry.id,
            );
            return [
              {
                caseBinding: fingerprint,
                seq: entry.seq,
                cardId: entry.cardId,
                lifecycleId: entry.lifecycleId,
                title: entry.payload.title,
                body: entry.payload.body,
                actions: entry.payload.actions,
                lastAvailability:
                  availability?.kind === "availability" ? availability.payload.state : "unknown",
              },
            ];
          }),
          cards: host.cards.listOpen().map(({ title, body, actions }) => ({ title, body, actions })),
          storedReports,
          google: {
            observation: journal,
            calendarEvidence: calendarEffects(journal),
            labelEvidence: labelEffects(journal),
            sheetEvidence: sheetEffects(journal),
            mailEvidence: fixture.account
              ? mailEffects(journal, fixture.account)
              : { complete: false, effects: [] },
            calls: world.google.calls().map(({ service, tool, args }) => ({ service, tool, args })),
            drafts: world.google.drafts,
            sent: world.google.sent,
            calendars: Object.fromEntries(
              [...world.google.calendar.calendars].map(([id, events]) => [id, [...events.values()]]),
            ),
          },
        };
      },
      close: async () => {
        try {
          await world.close();
        } finally {
          await host.close();
        }
      },
    };
  } catch (error) {
    await world.close();
    throw error;
  }
};
