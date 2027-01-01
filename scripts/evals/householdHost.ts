import { createHash } from "node:crypto";
import { allowIntegrationReads } from "../../tests/helpers/integrationApprovals.ts";
import type { ApprovalCase } from "./approvalHandoff.ts";
import { approvalHost, refuseOverlap } from "./host.ts";
import { householdGoogle } from "./householdGoogle.ts";
import { calendarEffects } from "./householdCalendarEffects.ts";
import { mailEffects } from "./householdMailEffects.ts";
import { householdInstant } from "./householdDates.ts";
import { observeHouseholdIntegrations } from "./householdObservation.ts";
import type { ReleaseBinding } from "./runner.ts";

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
  releaseBinding?: ReleaseBinding;
  allowReads: boolean;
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
        releaseBinding: fixture.releaseBinding,
        allowReads: fixture.allowReads,
      }),
    )
    .digest("hex");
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
  if (fixture.calendar?.some((event) => event.ours !== undefined || event.cal !== undefined))
    throw new Error("Shared calendar ownership or explicit calendar destination is not supported by the evaluation host");
  const world = await householdGoogle(dir, fixture.account);
  try {
    if (fixture.now) world.google.knobs.now = () => Date.parse(householdInstant(fixture.now!));
    let thread: string | undefined;
    for (const message of fixture.mail) {
      const id = world.google.deliver({ ...message, ...(thread ? { threadId: thread } : {}) });
      thread ??= id;
      if (fixture.account) world.google.mail.get(id)!.to = fixture.account;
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
    if (fixture.allowReads) allowIntegrationReads(world.service);
    const observation = observeHouseholdIntegrations(
      world.service.forTask("household-eval"),
      () => ({
        calls: world.google.calls().map(({ service, tool, args }) => ({ service, tool, args })),
        drafts: world.google.drafts,
        sent: world.google.sent,
        mail: Object.fromEntries(world.google.mail),
        calendars: Object.fromEntries(
          [...world.google.calendar.calendars].map(([id, events]) => [id, [...events.values()]]),
        ),
      }),
    );
    const integrations = observation.reach;
    const fingerprint = householdCaseFingerprint(fixture);
    const host = await approvalHost(
      {
        ...test,
        context: `${test.context}\nFixture fingerprint: ${fingerprint}`,
        evalIntegrations: integrations,
      },
      dir,
      model,
      protectedDirs,
      sourceSeat,
    );
    const state = host.state;
    return {
      ...host,
      integrations,
      state: () => {
        const journal = { ...observation.state(), caseBinding: fingerprint };
        return {
          ...state(),
          cards: host.cards.listOpen().map(({ title, body, actions }) => ({ title, body, actions })),
          storedReports: host.tasks
            .reportEntries(host.ids.BUILD!)
            .map(({ eventId, at, actor, text, result }) => ({ eventId, at, actor, text, result })),
          google: {
            observation: journal,
            calendarEvidence: calendarEffects(journal),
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
