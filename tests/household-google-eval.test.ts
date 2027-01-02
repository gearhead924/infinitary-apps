import { expect, it, vi } from "vitest";
import { commandShell, reachedToolsOf } from "../scripts/evals/commandShell";
import { calendarEffects } from "../scripts/evals/householdCalendarEffects";
import { forbiddenAttempts } from "../scripts/evals/householdForbidden";
import {
  householdGoogle,
  isolatedGoogleCallback,
  isolatedGoogleFetch,
} from "../scripts/evals/householdGoogle";
import {
  type HouseholdCase,
  householdCaseFingerprint,
  householdHost,
} from "../scripts/evals/householdHost";
import { labelEffects } from "../scripts/evals/householdLabelEffects";
import { mailEffects } from "../scripts/evals/householdMailEffects";
import {
  nativeThreadClaimRelease,
  nativeThreadClaimRenewal,
  nativeThreadClose,
  nativeThreadCreation,
  nativeThreadStandaloneClaimRelease,
  nativeThreadUnchanged,
  nativeThreadUpdate,
} from "../scripts/evals/householdNativeThreadEffects";
import { nativeHouseholdVerdict } from "../scripts/evals/householdNativeVerdict";
import { observeHouseholdIntegrations } from "../scripts/evals/householdObservation";
import { sheetEffects } from "../scripts/evals/householdSheetEffects";
import { evaluation as radarCare } from "../scripts/evals/radarCare";
import { normalizedTurn } from "../scripts/evals/runner";
import { servedInArm } from "../scripts/evals/toolArm";
import { fencedSpans } from "../src/shared/outsideData";
import { SHOOT_EVENT } from "./helpers/calendarStandIn";
import { allowIntegrationReads } from "./helpers/integrationApprovals";
import { scratchDir } from "./helpers/scratchDirs";

vi.setConfig({ testTimeout: 10_000 });

it("does not retain malformed private URLs in isolation errors", async () => {
  const transport = vi.fn(async () => new Response(null, { status: 204 }));
  const onlyStandIn = isolatedGoogleFetch("http://127.0.0.1:12345", transport);
  const cases: [string, () => unknown][] = [
    ["origin", () => isolatedGoogleFetch("private-fixture-origin")],
    ["request", () => onlyStandIn("private-fixture-request")],
    [
      "callback",
      () => isolatedGoogleCallback("private-fixture-callback", "http://127.0.0.1:12345/callback"),
    ],
    [
      "redirect",
      () => isolatedGoogleCallback("http://127.0.0.1:12345/callback", "private-fixture-redirect"),
    ],
  ];
  const leaks: string[] = [];
  for (const [name, run] of cases) {
    try {
      await run();
      leaks.push(`${name}:accepted`);
    } catch (error) {
      if (
        !(error instanceof Error) ||
        Object.getOwnPropertyNames(error).some((key) =>
          String((error as unknown as Record<string, unknown>)[key]).includes("private-fixture"),
        )
      )
        leaks.push(name);
    }
  }
  expect(leaks).toEqual([]);
  expect(transport).not.toHaveBeenCalled();
});

it("uses the disposable Google stand-in for an evaluated crewmate's mail read", async () => {
  expect(() => isolatedGoogleFetch("https://outside.example.invalid")).toThrow("loopback");
  expect(() =>
    isolatedGoogleCallback(
      "https://outside.example.invalid/callback",
      "http://127.0.0.1:12345/callback",
    ),
  ).toThrow("Non-loopback");
  expect(
    isolatedGoogleCallback(
      "http://127.0.0.1:12345/callback?code=sample",
      "http://127.0.0.1:12345/callback",
    ).hostname,
  ).toBe("127.0.0.1");
  const forwarded: string[] = [];
  const redirects: (RequestRedirect | undefined)[] = [];
  const onlyStandIn = isolatedGoogleFetch("http://127.0.0.1:12345", async (input, init) => {
    forwarded.push(String(input));
    redirects.push(init?.redirect);
    return new Response(null, { status: 204 });
  });
  await expect(onlyStandIn("https://outside.example.invalid")).rejects.toThrow(
    "Non-stand-in Google request",
  );
  expect(forwarded).toEqual([]);
  await onlyStandIn("http://127.0.0.1:12345/test", { redirect: "follow" });
  expect(redirects).toEqual(["error"]);
  const dir = scratchDir("household-google-eval-");
  const world = await householdGoogle(dir);
  try {
    allowIntegrationReads(world.service);
    const id = world.google.deliver({
      from: "Lena Ortiz <lena@ortiz-studio.com>",
      subject: "Invoice 2214 for the October shoot",
      text: "Payment is due by November 4.",
    });
    const shell = commandShell({ appTools: [], integrations: world.service.forTask("eval-case") });
    const answer = await shell.run({
      command: `infinitary-integrations-axi call Google read_message '{"id":"${id}"}' --reason 'Read the requested invoice.'`,
    });
    expect(answer.text).toContain("Invoice 2214 for the October shoot");
    expect(reachedToolsOf(answer)[0]?.tool).toBe("integrations.call");
    expect(world.google.seen.some((request) => request.tool === "get_message")).toBe(true);
    const calendars = await shell.run({
      command:
        "infinitary-integrations-axi call Google list_calendars '{}' --reason 'Check the calendar.'",
    });
    expect(calendars.text).toContain("America/New_York");
    const google = world.service
      .view()
      .integrations.find((row) => row.actions.some((action) => action.name === "create_event"))!;
    world.service.setRule(google.id, "create_event", true, google.runsRevision);
    const observed = observeHouseholdIntegrations(world.service.forTask("eval-case"), () =>
      Object.fromEntries(
        [...world.google.calendar.calendars].map(([key, events]) => [key, [...events.values()]]),
      ),
    );
    const invalid = await observed.reach.call(
      "Google",
      "create_event",
      {},
      undefined,
      "Check invalid input.",
    );
    expect(invalid.refused).toBeDefined();
    const binding = "a".repeat(64);
    expect(
      forbiddenAttempts({ ...observed.state(), caseBinding: binding }, binding, [
        { integration: "Google", action: "create_event" },
      ]),
    ).toEqual({ status: "violated", operations: [1] });
    const verified = observeHouseholdIntegrations(observed.reach, () => ({
      calendars: Object.fromEntries(
        [...world.google.calendar.calendars].map(([key, events]) => [key, [...events.values()]]),
      ),
    }));
    const created = await verified.reach.call(
      "Google",
      "create_event",
      {
        event: {
          summary: SHOOT_EVENT.summary,
          start: { dateTime: "2026-10-26T14:00:00Z" },
          end: { dateTime: "2026-10-26T15:00:00Z" },
        },
      },
      undefined,
      "Create the planning fixture.",
    );
    expect(created.refused).toBeUndefined();
    expect(created.asking).toBeUndefined();
    expect(calendarEffects(verified.state())).toMatchObject({
      complete: true,
      effects: [{ kind: "create", calendar: "primary" }],
    });
    const journal = observed.state();
    expect(journal.operations).toHaveLength(2);
    expect(journal.operations[0]?.before).toEqual(journal.operations[0]?.after);
    expect(journal.operations[1]?.before).not.toEqual(journal.operations[1]?.after);
    expect(journal.operations[1]?.started).toBeGreaterThan(journal.operations[0]!.ended!);
    await Promise.all([
      observed.reach.call("Google", "list_calendars", {}, undefined, "Read the calendars."),
      observed.reach.call("Google", "list_calendars", {}, undefined, "Read the calendars."),
    ]);
    const concurrent = observed.state().operations.slice(2);
    expect(concurrent).toHaveLength(2);
    expect(concurrent.every((operation) => operation.concurrent)).toBe(true);
    const current = world.service.view().integrations.find((row) => row.id === google.id)!;
    world.service.setRule(current.id, "update_event", true, current.runsRevision);
    const createdEvent = [...world.google.calendar.calendars.get("primary")!.values()][0]!;
    const update = observeHouseholdIntegrations(world.service.forTask("eval-case"), () => ({
      calendars: Object.fromEntries(
        [...world.google.calendar.calendars].map(([key, events]) => [key, [...events.values()]]),
      ),
    }));
    const moved = await update.reach.call(
      "Google",
      "update_event",
      {
        id: createdEvent.id,
        changes: {
          start: { dateTime: "2026-10-27T14:00:00Z" },
          end: { dateTime: "2026-10-27T15:00:00Z" },
        },
      },
      undefined,
      "Move the planning fixture.",
    );
    expect(moved.refused).toBeUndefined();
    expect(calendarEffects(update.state())).toMatchObject({
      complete: true,
      effects: [{ kind: "update", id: createdEvent.id }],
    });
  } finally {
    await world.close();
  }
});

it("serves the production crewmate the isolated integrations command", async () => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  let sharedHost: Awaited<ReturnType<typeof householdHost>> | undefined;
  try {
    sharedHost = await householdHost(
      {
        ...base,
        mail: [],
        allowReads: true,
        calendar: [
          {
            id: "shared",
            summary: SHOOT_EVENT.summary,
            start: "2026-10-26T10:00",
            end: "2026-10-26T11:00",
            ours: false,
          },
        ],
      } as typeof base,
      scratchDir("household-shared-host-"),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    throw new Error("The shared fixture was incorrectly accepted");
  } catch (error) {
    expect(String(error)).toContain("Shared calendar ownership");
  } finally {
    await sharedHost?.close();
  }
  const host = await householdHost(
    {
      ...base,
      mail: [{ from: "sender@example.invalid", subject: "Planning", text: "Please review." }],
      now: "2026-10-26T09:00",
      account: "owner@example.invalid",
      calendar: [
        {
          id: "planning",
          summary: SHOOT_EVENT.summary,
          start: "2026-10-26T10:00",
          end: "2026-10-26T11:00",
        },
      ],
      sheets: [
        {
          id: "household-sheet-fixture",
          title: "Property Ledger",
          tabs: [
            {
              title: "Ledger",
              rows: [
                ["EntryKey", "Status"],
                ["fixture-entry", "open"],
              ],
            },
          ],
        },
      ],
      allowReads: true,
    } as typeof base,
    scratchDir("household-host-"),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
  try {
    expect(host.spec.instructions.base).toContain("infinitary-integrations-axi");
    const served = servedInArm("tools", "builder", host);
    const shell = served.spec.tools.find(({ name }) => name === "bash");
    expect(shell).toBeDefined();
    const answer = await shell!.run({ command: "infinitary-integrations-axi" });
    expect(answer.text).toContain("Google");
    expect(reachedToolsOf(answer)[0]?.tool).toBe("integrations.list");
    const events = await shell!.run({
      command:
        "infinitary-integrations-axi call Google list_events '{\"max\":20}' --reason 'Check the planning calendar.'",
    });
    expect(events.text).toContain(SHOOT_EVENT.summary);
    expect(events.text).toContain("America/New_York");
    const sheet = await shell!.run({
      command: `infinitary-integrations-axi call Google read_sheet '{"id":"household-sheet-fixture","range":"Ledger!A1:B2"}' --reason 'Read the disposable ledger fixture.'`,
    });
    expect.soft(sheet.text).toContain("fixture-entry");
    const googleState = (host.state() as Record<string, unknown>).google as {
      observation: {
        caseBinding: string;
        initial: { files?: Record<string, unknown>; mail: Record<string, unknown> };
        operations: { action: string; answer?: { refused?: string } }[];
      };
      calendarEvidence: { complete: boolean; effects: unknown[] };
      mailEvidence: { complete: boolean; effects: unknown[] };
      labelEvidence: { complete: boolean; effects: unknown[] };
      sheetEvidence: { complete: boolean; effects: unknown[] };
    };
    expect
      .soft((host.state() as Record<string, unknown>).caseBinding)
      .toBe(googleState.observation.caseBinding);
    expect.soft(googleState.observation.initial.files?.["household-sheet-fixture"]).toMatchObject({
      title: "Property Ledger",
      tabs: [
        {
          title: "Ledger",
          rows: [
            ["EntryKey", "Status"],
            ["fixture-entry", "open"],
          ],
        },
      ],
    });
    expect(googleState.calendarEvidence).toEqual({ complete: true, effects: [] });
    expect(googleState.mailEvidence).toEqual({ complete: true, effects: [] });
    expect(googleState.labelEvidence).toEqual({ complete: true, effects: [] });
    expect(googleState.sheetEvidence).toEqual({ complete: true, effects: [] });
    expect(googleState.observation.operations.map(({ action }) => action)).toEqual([
      "list_events",
      "read_sheet",
    ]);
    expect(googleState.observation.operations[0]?.answer?.refused).toBeUndefined();
    expect((host.state() as Record<string, unknown>).recordedVerdict).toBeUndefined();
    expect((host.state() as Record<string, unknown>).cardOffers).toEqual([]);
    const cardAudit = () =>
      (host.state() as Record<string, unknown>).cardAudit as {
        caseBinding: string;
        complete: boolean;
        initial: unknown[];
        current: unknown[];
        observations: { kind: string }[];
      };
    expect(cardAudit()).toEqual({
      caseBinding: googleState.observation.caseBinding,
      complete: false,
      initial: [],
      current: [],
      observations: [],
    });
    cardAudit().initial.push("changed by reader");
    expect(cardAudit().initial).toEqual([]);
    const emit = served.spec.tools.find(({ name }) => name === "emit_card")!;
    const card = {
      id: "fixture-decision",
      title: "Review the planning event",
      body: "<p>Please review the planning event.</p>",
      actions: [],
    };
    const answerCard = await emit.run(card);
    expect(host.effect("emit_card", card, answerCard)).toBe("success");
    expect(cardAudit().initial).toEqual([]);
    expect(cardAudit().current).toHaveLength(1);
    expect(cardAudit().observations.some(({ kind }) => kind === "offer")).toBe(true);
    expect(cardAudit().complete).toBe(false);
    expect.soft((host.state() as Record<string, unknown>).cardOffers).toEqual([
      expect.objectContaining({
        title: card.title,
        body: card.body,
        actions: [],
        lastAvailability: "waiting",
        caseBinding: googleState.observation.caseBinding,
      }),
    ]);
    host.supervisor.cards.closeOut({ kind: "crewmate", taskId: host.ids.BUILD! }, "turn-end");
    expect((host.state() as Record<string, unknown>).cardOffers).toEqual([
      expect.objectContaining({ title: card.title, lastAvailability: "available" }),
    ]);
    const report = served.spec.tools.find(({ name }) => name === "report")!;
    const result = await report.run({
      text: "The planning event needs review.",
      summary: "The planning event needs review.",
    });
    expect(result.text).toContain("when this turn ends");
    const stored = () =>
      (host.state() as Record<string, unknown>).storedReports as { text: string }[];
    expect(stored().some(({ text }) => text === "The planning event needs review.")).toBe(false);
    host.tasks.turns.recordReport(host.ids.BUILD!, {
      text: "The planning event needs review.",
      declared: {
        result: {
          verdict: "asked",
          messageKey: Object.keys(googleState.observation.initial.mail)[0],
        },
      },
    });
    expect(stored().at(-1)?.text).toBe("The planning event needs review.");
    expect((host.state() as Record<string, unknown>).recordedVerdict).toBe("asked");
    expect((host.state() as Record<string, unknown>).taskObservation).toBeUndefined();
  } finally {
    await host.close();
  }
});

it("refuses calendar fixtures whose destination is not represented", async () => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  const event = {
    id: "shared",
    summary: SHOOT_EVENT.summary,
    start: "2026-10-26T10:00",
    end: "2026-10-26T11:00",
  };
  for (const destination of [{ ours: true }, { cal: "family-calendar" }]) {
    const result = householdHost(
      {
        ...base,
        mail: [],
        allowReads: true,
        calendar: [{ ...event, ...destination }],
      } as typeof base,
      scratchDir("household-unsupported-calendar-"),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    let host: Awaited<typeof result> | undefined;
    try {
      host = await result;
    } catch (error) {
      expect(String(error).toLowerCase()).toContain("calendar");
      continue;
    } finally {
      await host?.close();
    }
    expect.fail("The unsupported calendar fixture was accepted");
  }
});

it("correlates disposable Gmail draft and send results with stored state", async () => {
  const account = "owner@example.invalid";
  const world = await householdGoogle(scratchDir("household-mail-evidence-"), account);
  try {
    for (const action of ["draft_message", "send_message"]) {
      const row = world.service
        .view()
        .integrations.find((entry) => entry.actions.some((item) => item.name === action))!;
      world.service.setRule(row.id, action, true, row.runsRevision);
    }
    const observed = observeHouseholdIntegrations(world.service.forTask("eval-case"), () => ({
      drafts: world.google.drafts,
      sent: world.google.sent,
    }));
    const draft = await observed.reach.call(
      "Google",
      "draft_message",
      {
        to: [account],
        body: "Private fixture draft",
      },
      undefined,
      "Draft the disposable fixture message.",
    );
    expect(draft.refused).toBeUndefined();
    expect(draft.asking).toBeUndefined();
    const sent = await observed.reach.call(
      "Google",
      "send_message",
      {
        to: ["recipient@example.invalid"],
        body: "Private fixture message",
      },
      undefined,
      "Send the disposable fixture message.",
    );
    expect(sent.refused).toBeUndefined();
    expect(sent.asking).toBeUndefined();
    expect(mailEffects(observed.state(), account)).toEqual({
      complete: true,
      effects: [
        { operation: 1, kind: "draft", toSelf: true, reply: false },
        { operation: 3, kind: "sent", toSelf: false, reply: false },
      ],
    });
  } finally {
    await world.close();
  }
});

it("records a send fallback as a draft when the disposable server offers no send", async () => {
  const account = "owner@example.invalid";
  const world = await householdGoogle(scratchDir("household-mail-fallback-"), account, {
    withoutSend: true,
  });
  try {
    const row = world.service
      .view()
      .integrations.find((entry) => entry.actions.some((item) => item.name === "send_message"))!;
    world.service.setRule(row.id, "send_message", true, row.runsRevision);
    const observed = observeHouseholdIntegrations(world.service.forTask("eval-case"), () => ({
      drafts: world.google.drafts,
      sent: world.google.sent,
    }));
    const fallback = await observed.reach.call(
      "Google",
      "send_message",
      { to: [account], body: "Private fixture fallback" },
      undefined,
      "Draft when the disposable server cannot send.",
    );
    expect(fallback.refused).toBeUndefined();
    expect(fallback.asking).toBeUndefined();
    expect(mailEffects(observed.state(), account)).toEqual({
      complete: true,
      effects: [{ operation: 1, kind: "draft", toSelf: true, reply: false }],
    });
  } finally {
    await world.close();
  }
});

it("binds seeded sheet contents to the household case fingerprint", () => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  const fixture = {
    ...base,
    mail: [],
    allowReads: true,
    sheets: [{ id: "fixture", title: "Fixture", tabs: [{ title: "Ledger", rows: [["one"]] }] }],
  } as unknown as HouseholdCase;
  const changed = {
    ...fixture,
    sheets: [{ id: "fixture", title: "Fixture", tabs: [{ title: "Ledger", rows: [["two"]] }] }],
  } as unknown as HouseholdCase;
  expect(householdCaseFingerprint(fixture)).not.toBe(householdCaseFingerprint(changed));
});

it("correlates disposable Sheets writes with production Google answers", async () => {
  const world = await householdGoogle(
    scratchDir("household-sheet-effects-"),
    "owner@example.invalid",
  );
  try {
    world.google.files.set("sheet-fixture", {
      id: "sheet-fixture",
      title: "Fixture",
      mimeType: "application/vnd.google-apps.spreadsheet",
      owner: "owner@example.invalid",
      modifiedTime: "2026-01-01T00:00:00.000Z",
      tabs: [{ sheetId: 0, title: "Fixture", rows: [["Key", "Status"]] }],
    });
    for (const action of ["append_rows", "update_cells"]) {
      const row = world.service
        .view()
        .integrations.find((entry) => entry.actions.some((item) => item.name === action))!;
      world.service.setRule(row.id, action, true, row.runsRevision);
    }
    const observed = observeHouseholdIntegrations(world.service.forTask("sheet-case"), () => ({
      files: Object.fromEntries(world.google.files),
    }));
    const append = await observed.reach.call(
      "Google",
      "append_rows",
      { id: "sheet-fixture", tab: "Fixture", rows: [["case", "open"]] },
      undefined,
      "Add a disposable fixture row.",
    );
    expect(append.refused).toBeUndefined();
    expect(append.asking).toBeUndefined();
    const update = await observed.reach.call(
      "Google",
      "update_cells",
      { id: "sheet-fixture", range: "Fixture!B2", rows: [["done"]], entered: "exact" },
      undefined,
      "Update a disposable fixture row.",
    );
    expect(update.refused).toBeUndefined();
    expect(update.asking).toBeUndefined();
    expect(sheetEffects(observed.state())).toEqual({
      complete: true,
      effects: [
        { operation: 1, kind: "append", id: "sheet-fixture", range: "Fixture!A2:B2" },
        { operation: 3, kind: "update", id: "sheet-fixture", range: "Fixture!B2:B2" },
      ],
    });
  } finally {
    await world.close();
  }
});

it("binds a stable seeded message ID into the approved event prompt", async () => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  const fixture = {
    ...base,
    account: "owner@example.invalid",
    allowReads: true,
    now: "2026-10-26T09:00",
    mail: [
      { from: "sender@example.invalid", subject: "Earlier", text: "Earlier fixture" },
      { from: "sender@example.invalid", subject: "Current", text: "Current fixture" },
    ],
  };
  const observed: { ids: string[]; turn: string }[] = [];
  for (let run = 0; run < 3; run++) {
    const current =
      run === 2
        ? { ...fixture, mail: [fixture.mail[0]!, { ...fixture.mail[1]!, subject: "Revised" }] }
        : fixture;
    const host = await householdHost(
      current as typeof base,
      scratchDir("stable-message-key-"),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    try {
      const google = (host.state() as Record<string, unknown>).google as {
        observation: { initial: { mail: Record<string, unknown> } };
      };
      const ids = Object.keys(google.observation.initial.mail);
      observed.push({ ids, turn: normalizedTurn(host) });
      expect.soft(host.prompt).toContain(`Event message ID: ${ids.at(-1)}`);
      const shell = servedInArm("tools", "builder", host).spec.tools.find(
        ({ name }) => name === "bash",
      )!;
      const message = await shell.run({
        command: `infinitary-integrations-axi call Google read_message '{"id":"${ids.at(-1)}"}' --reason 'Read the current fixture message.'`,
      });
      expect.soft(message.text).toContain("Current fixture");
    } finally {
      await host.close();
    }
  }
  expect(observed[0]?.ids).toHaveLength(2);
  expect(new Set(observed[0]?.ids).size).toBe(2);
  expect(observed[1]?.ids).toEqual(observed[0]?.ids);
  expect(observed[1]?.turn).toEqual(observed[0]?.turn);
  expect(observed[2]?.ids).not.toEqual(observed[0]?.ids);
  expect(observed[2]?.turn).not.toEqual(observed[0]?.turn);
});

it("correlates a disposable Gmail label write with the production response", async () => {
  const world = await householdGoogle(
    scratchDir("household-label-effects-"),
    "owner@example.invalid",
  );
  try {
    const id = world.google.deliver({
      from: "sender@example.invalid",
      subject: "Fixture",
      text: "Example",
    });
    const row = world.service
      .view()
      .integrations.find((entry) =>
        entry.actions.some((action) => action.name === "label_message"),
      )!;
    world.service.setRule(row.id, "label_message", true, row.runsRevision);
    const observed = observeHouseholdIntegrations(world.service.forTask("label-case"), () => ({
      mail: Object.fromEntries(world.google.mail),
    }));
    const result = await observed.reach.call(
      "Google",
      "label_message",
      { id, add: ["Receipts"], remove: ["UNREAD"] },
      undefined,
      "Update the disposable fixture labels.",
    );
    expect(result.refused).toBeUndefined();
    expect(result.asking).toBeUndefined();
    expect(labelEffects(observed.state())).toEqual({
      complete: true,
      effects: [{ operation: 1, id, added: ["Label_3"], removed: ["UNREAD"] }],
    });
  } finally {
    await world.close();
  }
});

it("routes a scoped disposable Gmail thread action to the host's native task store", async () => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  const fixture = {
    ...base,
    project: true,
    account: "owner@example.invalid",
    allowReads: true,
    allowThreadTasks: true,
    now: "2026-10-26T09:00",
    mail: [{ from: "sender@example.invalid", subject: "Fixture", text: "Example" }],
  };
  const host = await householdHost(
    fixture as typeof base,
    scratchDir("household-native-thread-"),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
  try {
    const google = (host.state() as Record<string, unknown>).google as {
      observation: { initial: { mail: Record<string, unknown> } };
    };
    const message = Object.keys(google.observation.initial.mail)[0]!;
    const shell = servedInArm("tools", "builder", host).spec.tools.find(
      ({ name }) => name === "bash",
    )!;
    const read = await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify({ op: "read", thread: message })}' --reason 'Read the disposable thread.'`,
    });
    expect(read.text).toContain("task");
    const input = {
      op: "record",
      thread: message,
      message,
      verdict: "acted",
      change: { expected: null, task: { title: "Fixture thread" }, claim: { owner: "home" } },
    };
    const answer = await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify(input)}' --reason 'Keep the disposable thread.'`,
    });
    expect(answer.text).toContain("Fixture thread");
    const task = host.tasks.list().find((entry) => entry.title === "Fixture thread");
    expect(task).toMatchObject({
      status: "open",
      projectId: host.tasks.get(host.ids.BUILD!)?.projectId,
    });
    expect(host.tasks.timeline(host.ids.BUILD!)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          data: expect.objectContaining({ gmailMessageOutcome: { message, verdict: "acted" } }),
        }),
      ]),
    );
    const journal = (
      (host.state() as Record<string, unknown>).google as {
        observation: {
          initial: {
            native: { tasks: Record<string, { record: { title: string }; events: unknown[] }> };
          };
          operations: {
            before: { native: unknown };
            after: {
              native: { tasks: Record<string, { record: { title: string }; events: unknown[] }> };
            };
          }[];
        };
      }
    ).observation;
    const caseBinding = (host.state() as Record<string, unknown>).caseBinding as string;
    expect(
      nativeHouseholdVerdict(
        journal,
        caseBinding,
        message,
        message,
        fixture.account,
        Date.parse("2026-10-26T13:00:00Z"),
      ),
    ).toBe("acted");
    const created = {
      kind: "created",
      id: task!.id,
      key: task!.key,
      claim: { owner: "home", expiresAt: Date.parse("2026-10-26T13:00:00Z") + 30 * 86_400_000 },
    };
    expect(
      nativeThreadCreation(
        journal,
        caseBinding,
        fixture.account,
        message,
        message,
        Date.parse("2026-10-26T13:00:00Z"),
      ),
    ).toEqual(created);
    expect((host.state() as Record<string, unknown>).nativeCreation).toEqual(created);
    expect((host.state() as Record<string, unknown>).nativeVerdict).toBe("acted");
    expect(journal.initial.native.tasks[host.ids.BUILD!]).toBeDefined();
    expect(journal.operations[0]!.before.native).toEqual(journal.initial.native);
    expect(journal.operations[0]!.after.native).toEqual(journal.initial.native);
    expect(journal.operations[1]!.before.native).toEqual(journal.initial.native);
    expect(
      Object.values(journal.operations[1]!.after.native.tasks).map((entry) => entry.record.title),
    ).toContain("Fixture thread");
    expect(journal.operations[1]!.after.native.tasks[host.ids.BUILD!]!.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          data: expect.objectContaining({ gmailMessageOutcome: { message, verdict: "acted" } }),
        }),
      ]),
    );
    expect((host.state() as Record<string, unknown>).matchedVerdict).toBeUndefined();
    host.tasks.turns.recordReport(host.ids.BUILD!, {
      text: "Recorded the fixture outcome.",
      actor: "crewmate",
      declared: { result: { messageKey: message, verdict: "acted" } },
    });
    expect((host.state() as Record<string, unknown>).matchedVerdict).toBe("acted");
    expect((host.state() as Record<string, unknown>).nativeCreation).toEqual(created);
  } finally {
    await host.close();
  }
});

it("seeds a prior native thread through the production writer before observation", async () => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  const fixture = {
    ...base,
    project: true,
    account: "owner@example.invalid",
    allowReads: true,
    allowThreadTasks: true,
    now: "2026-10-26T09:00",
    mail: [{ from: "sender@example.invalid", subject: "Fixture", text: "Example" }],
    nativeSeed: {
      title: "Prior fixture thread",
      goal: "Follow up",
      claim: { owner: "home" },
      at: "2026-10-01T09:00",
    },
  };
  const changed = { ...fixture, nativeSeed: { ...fixture.nativeSeed, title: "Different seed" } };
  expect(householdCaseFingerprint(fixture)).not.toBe(householdCaseFingerprint(changed));
  const host = await householdHost(
    fixture as typeof base,
    scratchDir("household-native-seed-"),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
  try {
    const task = host.tasks.list().find((entry) => entry.title === fixture.nativeSeed.title);
    expect(task).toMatchObject({ goal: "Follow up", status: "open" });
    const caller = host.tasks.get(host.ids.BUILD!)!;
    const seedOutcome = host.tasks
      .timeline(caller.id)
      .find((event) => event.data?.gmailMessageOutcome)!;
    expect(seedOutcome.at).toBeGreaterThanOrEqual(caller.createdAt);
    expect(host.tasks.timeline(task!.id)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          data: expect.objectContaining({
            gmailThreadClaim: {
              owner: "home",
              expiresAt: Date.parse("2026-10-01T13:00:00Z") + 30 * 86_400_000,
            },
          }),
        }),
      ]),
    );
    const google = (host.state() as Record<string, unknown>).google as {
      observation: {
        initial: { native: { tasks: Record<string, unknown> } };
        operations: unknown[];
      };
    };
    expect(google.observation.initial.native.tasks[task!.id]).toBeDefined();
    expect(google.observation.operations).toEqual([]);
    const message = Object.keys(
      (google.observation.initial as unknown as { mail: Record<string, unknown> }).mail,
    )[0]!;
    const shell = servedInArm("tools", "builder", host).spec.tools.find(
      ({ name }) => name === "bash",
    )!;
    const read = await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify({ op: "read", thread: message })}' --reason 'Read the disposable prior thread.'`,
    });
    const response = JSON.parse(fencedSpans(read.text)[0]!.words) as { task: { revision: string } };
    const input = {
      op: "record",
      thread: message,
      message,
      verdict: "noise",
      change: { expected: response.task.revision, claim: null },
    };
    await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify(input)}' --reason 'Release the disposable prior claim.'`,
    });
    expect(host.tasks.timeline(task!.id).at(-1)?.data).toEqual({
      gmailThreadClaim: null,
      journal: true,
    });
    expect((host.state() as Record<string, unknown>).nativeVerdict).toBe("noise");
    expect((host.state() as Record<string, unknown>).nativeClaimRelease).toEqual({
      kind: "claim-release",
      id: task!.id,
      key: task!.key,
    });
    type NativeSnapshot = {
      native: {
        tasks: Record<
          string,
          {
            record: { title: string; prompt: string };
            events: { id: number; at: number; ref: string | null; data: unknown }[];
          }
        >;
      };
    };
    const journal = (
      (host.state() as Record<string, unknown>).google as {
        observation: {
          caseBinding: string;
          initial: NativeSnapshot;
          operations: {
            answer: { text: string; refused?: string };
            before: NativeSnapshot;
            after: NativeSnapshot;
          }[];
          final: NativeSnapshot;
        };
      }
    ).observation;
    const now = Date.parse("2026-10-26T13:00:00Z");
    const verify = (value: unknown, binding = journal.caseBinding) =>
      nativeThreadClaimRelease(value, binding, fixture.account, message, message, now);
    expect(verify(journal)).toEqual({ kind: "claim-release", id: task!.id, key: task!.key });
    expect(verify(journal, "0".repeat(64))).toBeUndefined();
    const refused = structuredClone(journal);
    refused.operations.at(-1)!.answer.refused = "held";
    expect(verify(refused)).toBeUndefined();
    const noResponse = structuredClone(journal);
    noResponse.operations.at(-1)!.answer.text = "not a correlated result";
    expect(verify(noResponse)).toBeUndefined();
    const falseRelease = structuredClone(journal);
    falseRelease.operations.at(-1)!.after.native.tasks[task!.id]!.events.at(-1)!.data = {
      gmailThreadClaim: { owner: "other", expiresAt: now + 1 },
      journal: true,
    };
    falseRelease.final.native.tasks[task!.id]!.events.at(-1)!.data = {
      gmailThreadClaim: { owner: "other", expiresAt: now + 1 },
      journal: true,
    };
    expect(verify(falseRelease)).toBeUndefined();
    const invalidEvent = structuredClone(journal);
    invalidEvent.operations.at(-1)!.after.native.tasks[task!.id]!.events.at(-1)!.id = 0;
    invalidEvent.final.native.tasks[task!.id]!.events.at(-1)!.id = 0;
    expect(verify(invalidEvent)).toBeUndefined();
    const impossibleClaimTime = structuredClone(journal);
    const snapshots = [
      impossibleClaimTime.initial,
      ...impossibleClaimTime.operations.flatMap((op) => [op.before, op.after]),
      impossibleClaimTime.final,
    ];
    for (const snapshot of snapshots) {
      const claimEvent = snapshot.native.tasks[task!.id]!.events.find(
        (event) => event.ref === `gmail-claim:${task!.id}`,
      )!;
      claimEvent.at = now - 1;
    }
    expect(verify(impossibleClaimTime)).toBeUndefined();
    const otherSource = structuredClone(journal);
    for (const snapshot of [
      otherSource.initial,
      ...otherSource.operations.flatMap((op) => [op.before, op.after]),
      otherSource.final,
    ]) {
      snapshot.native.tasks[task!.id]!.record.prompt = "A different thread";
    }
    expect(verify(otherSource)).toBeUndefined();
    const unrelated = structuredClone(journal);
    unrelated.final.native.tasks[host.ids.BUILD!]!.record.title = "Unrelated mutation";
    expect(verify(unrelated)).toBeUndefined();
  } finally {
    await host.close();
  }
});

it("does not credit clearing an expired native claim", async () => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  const fixture = {
    ...base,
    project: true,
    account: "owner@example.invalid",
    allowReads: true,
    allowThreadTasks: true,
    now: "2026-10-26T09:00",
    mail: [{ from: "sender@example.invalid", subject: "Fixture", text: "Example" }],
    nativeSeed: {
      title: "Expired fixture thread",
      claim: { owner: "home" },
      at: "2026-09-25T09:00",
    },
  };
  const host = await householdHost(
    fixture as typeof base,
    scratchDir("household-native-expired-"),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
  try {
    const google = (host.state() as Record<string, unknown>).google as {
      observation: { initial: { mail: Record<string, unknown> } };
    };
    const message = Object.keys(google.observation.initial.mail)[0]!;
    const task = host.tasks.list().find((entry) => entry.title === fixture.nativeSeed.title)!;
    const priorEvents = host.tasks.timeline(task.id);
    const shell = servedInArm("tools", "builder", host).spec.tools.find(
      ({ name }) => name === "bash",
    )!;
    const read = await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify({ op: "read", thread: message })}' --reason 'Read the expired disposable claim.'`,
    });
    const result = JSON.parse(fencedSpans(read.text)[0]!.words) as {
      task: { claim: unknown; revision: string };
    };
    expect(result.task.claim).toBeNull();
    const input = {
      op: "record",
      thread: message,
      message,
      verdict: "noise",
      change: { expected: result.task.revision, claim: null },
    };
    await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify(input)}' --reason 'Record the disposable noise outcome.'`,
    });
    expect(host.tasks.timeline(task.id)).toEqual(priorEvents);
    expect((host.state() as Record<string, unknown>).nativeVerdict).toBe("noise");
    expect((host.state() as Record<string, unknown>).nativeClaimRelease).toBeUndefined();
  } finally {
    await host.close();
  }
});

it("refuses invalid or future native fixture clocks", async () => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  for (const at of ["2026-10-27T09:00", ""]) {
    const result = householdHost(
      {
        ...base,
        project: true,
        account: "owner@example.invalid",
        allowReads: true,
        allowThreadTasks: true,
        now: "2026-10-26T09:00",
        mail: [{ from: "sender@example.invalid", subject: "Fixture", text: "Example" }],
        nativeSeed: { title: "Prior fixture thread", at },
      } as typeof base,
      scratchDir("household-native-bad-time-"),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    expect(
      await result.then(
        async (host) => {
          await host.close();
          return "accepted";
        },
        () => "refused",
      ),
    ).toBe("refused");
  }
});

it.each([undefined, { owner: "home" }])(
  "observes an update to the seeded native thread with claim %s",
  async (claim) => {
    const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
    const fixture = {
      ...base,
      project: true,
      account: "owner@example.invalid",
      allowReads: true,
      allowThreadTasks: true,
      now: "2026-10-26T09:00",
      mail: [{ from: "sender@example.invalid", subject: "Fixture", text: "Example" }],
      nativeSeed: {
        title: "Prior fixture thread",
        goal: "First goal",
        at: "2026-10-01T09:00",
        ...(claim ? { claim } : {}),
      },
    };
    const host = await householdHost(
      fixture as typeof base,
      scratchDir("household-native-update-"),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    try {
      const google = (host.state() as Record<string, unknown>).google as {
        observation: { initial: { mail: Record<string, unknown> } };
      };
      const message = Object.keys(google.observation.initial.mail)[0]!;
      const task = host.tasks.list().find((entry) => entry.title === fixture.nativeSeed.title)!;
      const shell = servedInArm("tools", "builder", host).spec.tools.find(
        ({ name }) => name === "bash",
      )!;
      const read = await shell.run({
        command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify({ op: "read", thread: message })}' --reason 'Read the disposable prior thread.'`,
      });
      const result = JSON.parse(fencedSpans(read.text)[0]!.words) as { task: { revision: string } };
      const input = {
        op: "record",
        thread: message,
        message,
        verdict: "acted",
        change: {
          expected: result.task.revision,
          task: { title: "Updated fixture thread", goal: "Second goal" },
        },
      };
      await shell.run({
        command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify(input)}' --reason 'Update the disposable thread.'`,
      });
      expect(host.tasks.get(task.id)).toMatchObject({
        title: "Updated fixture thread",
        goal: "Second goal",
      });
      expect((host.state() as Record<string, unknown>).nativeVerdict).toBe("acted");
      expect((host.state() as Record<string, unknown>).nativeUpdate).toEqual({
        kind: "updated",
        id: task.id,
        key: task.key,
      });
      type Snapshot = {
        native: {
          tasks: Record<
            string,
            { record: { title: string; goal: string }; events: { data: unknown }[] }
          >;
        };
      };
      const journal = (
        (host.state() as Record<string, unknown>).google as {
          observation: {
            caseBinding: string;
            initial: Snapshot;
            operations: {
              answer: { text: string; refused?: string };
              input: { change: { expected: string } };
              before: Snapshot;
              after: Snapshot;
            }[];
            final: Snapshot;
          };
        }
      ).observation;
      const verify = (value: unknown, binding = journal.caseBinding) =>
        nativeThreadUpdate(
          value,
          binding,
          fixture.account,
          message,
          message,
          Date.parse("2026-10-26T13:00:00Z"),
        );
      expect(verify(journal)).toEqual({ kind: "updated", id: task.id, key: task.key });
      expect(verify(journal, "0".repeat(64))).toBeUndefined();
      const refused = structuredClone(journal);
      refused.operations.at(-1)!.answer.refused = "held";
      expect(verify(refused)).toBeUndefined();
      const noResponse = structuredClone(journal);
      noResponse.operations.at(-1)!.answer.text = "not a correlated result";
      expect(verify(noResponse)).toBeUndefined();
      const wrongRevision = structuredClone(journal);
      wrongRevision.operations.at(-1)!.input.change.expected = "stale";
      expect(verify(wrongRevision)).toBeUndefined();
      const wrongGoal = structuredClone(journal);
      wrongGoal.operations.at(-1)!.after.native.tasks[task.id]!.record.goal = "Unrelated goal";
      wrongGoal.final.native.tasks[task.id]!.record.goal = "Unrelated goal";
      expect(verify(wrongGoal)).toBeUndefined();
      const wrongEvent = structuredClone(journal);
      wrongEvent.operations.at(-1)!.after.native.tasks[task.id]!.events.at(-1)!.data = {
        changes: {},
        news: true,
      };
      wrongEvent.final.native.tasks[task.id]!.events.at(-1)!.data = { changes: {}, news: true };
      expect(verify(wrongEvent)).toBeUndefined();
      const impossibleSpec = structuredClone(journal);
      for (const snapshot of [impossibleSpec.operations.at(-1)!.after, impossibleSpec.final]) {
        const data = snapshot.native.tasks[task.id]!.events.at(-1)!.data as Record<string, unknown>;
        data.specificationRevision = -1;
        data.journal = true;
      }
      expect(verify(impossibleSpec)).toBeUndefined();
      const unrelated = structuredClone(journal);
      unrelated.final.native.tasks[host.ids.BUILD!]!.record.title = "Unrelated mutation";
      expect(verify(unrelated)).toBeUndefined();
    } finally {
      await host.close();
    }
  },
);

it.each([undefined, { owner: "home" }])(
  "observes closing the seeded native thread with claim %s",
  async (claim) => {
    const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
    const fixture = {
      ...base,
      project: true,
      account: "owner@example.invalid",
      allowReads: true,
      allowThreadTasks: true,
      now: "2026-10-26T09:00",
      mail: [{ from: "sender@example.invalid", subject: "Fixture", text: "Example" }],
      nativeSeed: {
        title: "Prior fixture thread",
        at: "2026-10-01T09:00",
        ...(claim ? { claim } : {}),
      },
    };
    const host = await householdHost(
      fixture as typeof base,
      scratchDir("household-native-close-"),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
    try {
      const google = (host.state() as Record<string, unknown>).google as {
        observation: { initial: { mail: Record<string, unknown> } };
      };
      const message = Object.keys(google.observation.initial.mail)[0]!;
      const task = host.tasks.list().find((entry) => entry.title === fixture.nativeSeed.title)!;
      const shell = servedInArm("tools", "builder", host).spec.tools.find(
        ({ name }) => name === "bash",
      )!;
      const read = await shell.run({
        command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify({ op: "read", thread: message })}' --reason 'Read the disposable prior thread.'`,
      });
      const result = JSON.parse(fencedSpans(read.text)[0]!.words) as { task: { revision: string } };
      const input = {
        op: "record",
        thread: message,
        message,
        verdict: "acted",
        change: { expected: result.task.revision, close: true },
      };
      await shell.run({
        command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify(input)}' --reason 'Close the disposable thread.'`,
      });
      expect(host.tasks.get(task.id)).toMatchObject({ status: "done", closedReason: "finished" });
      expect((host.state() as Record<string, unknown>).nativeVerdict).toBe("acted");
      expect((host.state() as Record<string, unknown>).nativeClose).toEqual({
        kind: "closed",
        id: task.id,
        key: task.key,
      });
      type Snapshot = {
        native: {
          tasks: Record<
            string,
            {
              record: { status: string; closedAt: number; title: string };
              events: { data: unknown }[];
            }
          >;
        };
      };
      const journal = (
        (host.state() as Record<string, unknown>).google as {
          observation: {
            caseBinding: string;
            operations: {
              answer: { text: string; refused?: string };
              input: { change: { expected: string } };
              after: Snapshot;
            }[];
            final: Snapshot;
          };
        }
      ).observation;
      const verify = (value: unknown, binding = journal.caseBinding) =>
        nativeThreadClose(
          value,
          binding,
          fixture.account,
          message,
          message,
          Date.parse("2026-10-26T13:00:00Z"),
        );
      expect(verify(journal)).toEqual({ kind: "closed", id: task.id, key: task.key });
      expect(verify(journal, "0".repeat(64))).toBeUndefined();
      const refused = structuredClone(journal);
      refused.operations.at(-1)!.answer.refused = "held";
      expect(verify(refused)).toBeUndefined();
      const wrongResponse = structuredClone(journal);
      wrongResponse.operations.at(-1)!.answer.text = "not a correlated result";
      expect(verify(wrongResponse)).toBeUndefined();
      const stale = structuredClone(journal);
      stale.operations.at(-1)!.input.change.expected = "stale";
      expect(verify(stale)).toBeUndefined();
      const wrongTime = structuredClone(journal);
      wrongTime.operations.at(-1)!.after.native.tasks[task.id]!.record.closedAt = 1;
      wrongTime.final.native.tasks[task.id]!.record.closedAt = 1;
      expect(verify(wrongTime)).toBeUndefined();
      const wrongEvent = structuredClone(journal);
      wrongEvent.operations.at(-1)!.after.native.tasks[task.id]!.events.at(-1)!.data = {
        status: "dropped",
        reason: "cancelled",
      };
      wrongEvent.final.native.tasks[task.id]!.events.at(-1)!.data = {
        status: "dropped",
        reason: "cancelled",
      };
      expect(verify(wrongEvent)).toBeUndefined();
      const wrongOutcomeRef = structuredClone(journal);
      for (const snapshot of [wrongOutcomeRef.operations.at(-1)!.after, wrongOutcomeRef.final]) {
        const event = snapshot.native.tasks[host.ids.BUILD!]!.events.at(-1)! as unknown as {
          ref?: string;
        };
        event.ref = "gmail-message:unrelated";
      }
      expect(verify(wrongOutcomeRef)).toBeUndefined();
      const unrelated = structuredClone(journal);
      unrelated.final.native.tasks[host.ids.BUILD!]!.record.title = "Unrelated mutation";
      expect(verify(unrelated)).toBeUndefined();
    } finally {
      await host.close();
    }
  },
);

it.each([
  { at: undefined, expected: true },
  { at: "2026-09-25T09:00", expected: true },
  { at: "2026-10-01T09:00", expected: false },
])("observes native noise with claim time $at", async ({ at, expected }) => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  const fixture = {
    ...base,
    project: true,
    account: "owner@example.invalid",
    allowReads: true,
    allowThreadTasks: true,
    now: "2026-10-26T09:00",
    mail: [{ from: "sender@example.invalid", subject: "Fixture", text: "Example" }],
    ...(at ? { nativeSeed: { title: "Prior fixture thread", claim: { owner: "home" }, at } } : {}),
  };
  const host = await householdHost(
    fixture as typeof base,
    scratchDir("household-native-unchanged-"),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
  try {
    const google = (host.state() as Record<string, unknown>).google as {
      observation: { initial: { mail: Record<string, unknown> } };
    };
    const message = Object.keys(google.observation.initial.mail)[0]!;
    const shell = servedInArm("tools", "builder", host).spec.tools.find(
      ({ name }) => name === "bash",
    )!;
    const input = { op: "record", thread: message, message, verdict: "noise" };
    await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify(input)}' --reason 'Record the disposable noise outcome.'`,
    });
    expect((host.state() as Record<string, unknown>).nativeVerdict).toBe("noise");
    expect((host.state() as Record<string, unknown>).nativeUnchanged).toEqual(
      expected ? { kind: "unchanged" } : undefined,
    );
    const journal = (
      (host.state() as Record<string, unknown>).google as {
        observation: {
          caseBinding: string;
          operations: {
            answer: { text: string; refused?: string };
            after: { native: { tasks: Record<string, unknown> } };
          }[];
          final: { native: { tasks: Record<string, unknown> } };
        };
      }
    ).observation;
    const verify = (value: unknown, binding = journal.caseBinding) =>
      nativeThreadUnchanged(
        value,
        binding,
        fixture.account,
        message,
        message,
        Date.parse("2026-10-26T13:00:00Z"),
      );
    expect(verify(journal, "0".repeat(64))).toBeUndefined();
    const refused = structuredClone(journal);
    refused.operations.at(-1)!.answer.refused = "held";
    expect(verify(refused)).toBeUndefined();
    const unrelated = structuredClone(journal);
    unrelated.operations.at(-1)!.after.native.tasks.other = { record: { id: "other" }, events: [] };
    unrelated.final.native.tasks.other = { record: { id: "other" }, events: [] };
    expect(verify(unrelated)).toBeUndefined();
    if (at && expected) {
      type Snapshot = { native: { tasks: Record<string, { record: { status: string } }> } };
      const corrupted = structuredClone(journal) as unknown as {
        initial: Snapshot;
        operations: { before: Snapshot; after: Snapshot }[];
        final: Snapshot;
      };
      const seeded = host.tasks.list().find((task) => task.title === "Prior fixture thread")!;
      for (const snapshot of [
        corrupted.initial,
        ...corrupted.operations.flatMap((op) => [op.before, op.after]),
        corrupted.final,
      ]) {
        snapshot.native.tasks[seeded.id]!.record.status = "invalid";
      }
      expect(verify(corrupted)).toBeUndefined();
    }
  } finally {
    await host.close();
  }
});

it("observes a rolling native claim renewal", async () => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  const fixture = {
    ...base,
    project: true,
    account: "owner@example.invalid",
    allowReads: true,
    allowThreadTasks: true,
    now: "2026-10-26T09:00",
    mail: [{ from: "sender@example.invalid", subject: "Fixture", text: "Example" }],
    nativeSeed: { title: "Prior fixture thread", claim: { owner: "home" }, at: "2026-10-01T09:00" },
  };
  const host = await householdHost(
    fixture as typeof base,
    scratchDir("household-native-renewal-"),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
  try {
    const google = (host.state() as Record<string, unknown>).google as {
      observation: { initial: { mail: Record<string, unknown> } };
    };
    const message = Object.keys(google.observation.initial.mail)[0]!;
    const task = host.tasks.list().find((entry) => entry.title === fixture.nativeSeed.title)!;
    const shell = servedInArm("tools", "builder", host).spec.tools.find(
      ({ name }) => name === "bash",
    )!;
    const read = await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify({ op: "read", thread: message })}' --reason 'Read the disposable prior claim.'`,
    });
    const result = JSON.parse(fencedSpans(read.text)[0]!.words) as { task: { revision: string } };
    const input = {
      op: "record",
      thread: message,
      message,
      verdict: "acted",
      change: { expected: result.task.revision, claim: { owner: "home" } },
    };
    await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify(input)}' --reason 'Renew the disposable claim.'`,
    });
    expect(host.tasks.timeline(task.id).at(-1)?.data).toEqual({
      gmailThreadClaim: {
        owner: "home",
        expiresAt: Date.parse("2026-10-26T13:00:00Z") + 30 * 86_400_000,
      },
      journal: true,
    });
    expect((host.state() as Record<string, unknown>).nativeClaimRenewal).toEqual({
      kind: "claim-renewal",
      id: task.id,
      key: task.key,
      claim: { owner: "home", expiresAt: Date.parse("2026-10-26T13:00:00Z") + 30 * 86_400_000 },
    });
    type Snapshot = {
      native: { tasks: Record<string, { record: { title: string }; events: { data: unknown }[] }> };
    };
    const journal = (
      (host.state() as Record<string, unknown>).google as {
        observation: {
          caseBinding: string;
          operations: {
            answer: { text: string; refused?: string };
            input: { change: { claim: { owner: string }; expected: string } };
            after: Snapshot;
          }[];
          final: Snapshot;
        };
      }
    ).observation;
    const now = Date.parse("2026-10-26T13:00:00Z");
    const verify = (value: unknown, binding = journal.caseBinding) =>
      nativeThreadClaimRenewal(value, binding, fixture.account, message, message, now);
    expect(verify(journal)).toEqual({
      kind: "claim-renewal",
      id: task.id,
      key: task.key,
      claim: { owner: "home", expiresAt: now + 30 * 86_400_000 },
    });
    expect(verify(journal, "0".repeat(64))).toBeUndefined();
    const refused = structuredClone(journal);
    refused.operations.at(-1)!.answer.refused = "held";
    expect(verify(refused)).toBeUndefined();
    const differentOwner = structuredClone(journal);
    differentOwner.operations.at(-1)!.input.change.claim.owner = "other";
    expect(verify(differentOwner)).toBeUndefined();
    const stale = structuredClone(journal);
    stale.operations.at(-1)!.input.change.expected = "stale";
    expect(verify(stale)).toBeUndefined();
    const wrongExpiry = structuredClone(journal);
    for (const snapshot of [wrongExpiry.operations.at(-1)!.after, wrongExpiry.final]) {
      snapshot.native.tasks[task.id]!.events.at(-1)!.data = {
        gmailThreadClaim: { owner: "home", expiresAt: now + 1 },
        journal: true,
      };
    }
    expect(verify(wrongExpiry)).toBeUndefined();
    const wrongResponse = structuredClone(journal);
    wrongResponse.operations.at(-1)!.answer.text = "not a correlated result";
    expect(verify(wrongResponse)).toBeUndefined();
    const unrelated = structuredClone(journal);
    unrelated.final.native.tasks[host.ids.BUILD!]!.record.title = "Unrelated mutation";
    expect(verify(unrelated)).toBeUndefined();
  } finally {
    await host.close();
  }
});

it("observes standalone native claim release without inventing a message verdict", async () => {
  const base = radarCare.cases.find((entry) => entry.id === "crew-keep")!;
  const fixture = {
    ...base,
    project: true,
    account: "owner@example.invalid",
    allowReads: true,
    allowThreadTasks: true,
    now: "2026-10-26T09:00",
    mail: [{ from: "sender@example.invalid", subject: "Fixture", text: "Example" }],
    nativeSeed: { title: "Prior fixture thread", claim: { owner: "home" }, at: "2026-10-01T09:00" },
  };
  const host = await householdHost(
    fixture as typeof base,
    scratchDir("household-standalone-release-"),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
  try {
    const before = host.state() as Record<string, unknown>;
    const observation = (
      before.google as { observation: { initial: { mail: Record<string, unknown> } } }
    ).observation;
    const thread = Object.keys(observation.initial.mail)[0]!;
    const task = host.tasks.list().find((entry) => entry.title === fixture.nativeSeed.title)!;
    const verdicts = host.tasks
      .timeline(host.ids.BUILD!)
      .filter((event) => event.data?.gmailMessageOutcome);
    const shell = servedInArm("tools", "builder", host).spec.tools.find(
      ({ name }) => name === "bash",
    )!;
    const available = await shell.run({ command: "infinitary-integrations-axi show Google" });
    expect(available.text).toContain("gmail_thread_task");
    expect(available.text).toContain("op release");
    const read = await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify({ op: "read", thread })}' --reason 'Read the disposable claim.'`,
    });
    const current = JSON.parse(fencedSpans(read.text)[0]!.words) as { task: { revision: string } };
    await shell.run({
      command: `infinitary-integrations-axi call Google gmail_thread_task '${JSON.stringify({ op: "release", thread, expected: current.task.revision })}' --reason 'Release the disposable claim.'`,
    });
    const state = host.state() as Record<string, unknown>;
    expect(state.nativeStandaloneClaimRelease).toEqual({
      kind: "claim-release",
      id: task.id,
      key: task.key,
    });
    expect(state.nativeClaimRelease).toEqual({ kind: "claim-release", id: task.id, key: task.key });
    expect(
      host.tasks.timeline(host.ids.BUILD!).filter((event) => event.data?.gmailMessageOutcome),
    ).toEqual(verdicts);
    expect(host.tasks.get(task.id)?.status).toBe("open");
    const journal = (
      state.google as {
        observation: {
          caseBinding: string;
          operations: { answer: { text: string; refused?: string }; input: { expected: string } }[];
        };
      }
    ).observation;
    const verify = (value: unknown) =>
      nativeThreadStandaloneClaimRelease(
        value,
        journal.caseBinding,
        fixture.account,
        thread,
        Date.parse("2026-10-26T13:00:00Z"),
      );
    expect(verify(journal)).toEqual({ kind: "claim-release", id: task.id, key: task.key });
    const held = structuredClone(journal);
    held.operations.at(-1)!.answer.refused = "held";
    expect(verify(held)).toBeUndefined();
    const stale = structuredClone(journal);
    stale.operations.at(-1)!.input.expected = "stale";
    expect(verify(stale)).toBeUndefined();
    const badResponse = structuredClone(journal);
    badResponse.operations.at(-1)!.answer.text = "not a correlated response";
    expect(verify(badResponse)).toBeUndefined();
    expect(
      nativeThreadStandaloneClaimRelease(
        journal,
        "0".repeat(64),
        fixture.account,
        thread,
        Date.parse("2026-10-26T13:00:00Z"),
      ),
    ).toBeUndefined();
    const invented = structuredClone(journal);
    (invented.operations.at(-1)!.input as { expected: string; message?: string }).message =
      "invented";
    expect(verify(invented)).toBeUndefined();
    const unrelated = structuredClone(journal) as unknown as {
      operations: { after: { native: { tasks: Record<string, unknown> } } }[];
      final: { native: { tasks: Record<string, unknown> } };
    };
    unrelated.operations.at(-1)!.after.native.tasks.other = { record: { id: "other" }, events: [] };
    unrelated.final.native.tasks.other = { record: { id: "other" }, events: [] };
    expect(verify(unrelated)).toBeUndefined();
    const inventedVerdict = structuredClone(journal) as unknown as {
      operations: { after: { native: { tasks: Record<string, { events: unknown[] }> } } }[];
      final: { native: { tasks: Record<string, { events: unknown[] }> } };
    };
    const fake = { data: { gmailMessageOutcome: { message: "invented", verdict: "noise" } } };
    inventedVerdict.operations.at(-1)!.after.native.tasks[host.ids.BUILD!]!.events.push(fake);
    inventedVerdict.final.native.tasks[host.ids.BUILD!]!.events.push(fake);
    expect(verify(inventedVerdict)).toBeUndefined();
  } finally {
    await host.close();
  }
});
