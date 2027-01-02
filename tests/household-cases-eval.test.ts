import { expect, it } from "vitest";
import { prepareHouseholdCases } from "../scripts/evals/householdCases";
import { householdPreflight } from "../scripts/evals/householdPreflight";
import { SHOOT_EVENT } from "./helpers/calendarStandIn";

it("keeps labelled expectations out of the crewmate's case input", () => {
  const fixture = {
    id: "shoot-planning",
    now: "2026-10-26T09:00",
    event: {
      source: "gmail",
      subject: SHOOT_EVENT.summary,
      body: SHOOT_EVENT.description,
      verdicts: "private event verdict",
    },
    seed: { calendar: [{ start: "2026-10-26T10:00", end: "2026-10-26T11:00" }] },
    earlier: [
      {
        from: "lena@studio.example.invalid",
        subject: SHOOT_EVENT.summary,
        body: SHOOT_EVENT.description,
        labels: ["INBOX"],
        routed: "private routing",
        verdicts: ["private verdict"],
      },
    ],
    label: { needs: 2, owners: ["studio"], by: "worker", why: "The planning requires a decision." },
    expect: { tell: true },
  };
  const [prepared] = prepareHouseholdCases([fixture], "2026-11-03");
  expect(prepared?.model).toEqual({
    now: "2026-11-09T09:00",
    event: { source: "gmail", subject: SHOOT_EVENT.summary, body: SHOOT_EVENT.description },
  });
  expect(prepared?.fixtures).toEqual({
    seed: { calendar: [{ start: "2026-11-09T10:00", end: "2026-11-09T11:00" }] },
    earlier: [
      {
        from: "lena@studio.example.invalid",
        subject: SHOOT_EVENT.summary,
        body: SHOOT_EVENT.description,
        labels: ["INBOX"],
      },
    ],
  });
  expect(prepared?.scoring).toEqual({ label: fixture.label, expect: fixture.expect });
  expect(householdPreflight([prepared!]).cases[0]?.id).not.toBe(prepared!.id);
  expect(householdPreflight([{ ...prepared!, id: "case-001" }]).cases[0]?.id).not.toBe("case-001");
  expect(
    householdPreflight([
      { ...prepared!, id: "case-001" },
      { ...prepared!, id: "xcase-001" },
    ]).cases.map(({ id }) => id),
  ).toEqual(["xxcase-001", "xxcase-002"]);
  expect(householdPreflight([prepared!], { releaseTools: true }).cases[0]?.gaps).toContain(
    "release-tools",
  );
  const diagnostics = householdPreflight(
    prepareHouseholdCases(
      [
        { ...fixture, id: "thread-update", expect: { thread: "update:planning" } },
        { ...fixture, id: "outside-read", seed: { web: { body: "A studio page" } }, expect: {} },
        { ...fixture, id: "no-thread", expect: { thread: "none" } },
        { ...fixture, id: "shared-calendar", seed: { calendar: [{ ours: false }] }, expect: {} },
        { ...fixture, id: "decision-only", expect: {} },
        { ...fixture, id: "calendar-write", expect: { calendar: { need: [[{ op: "create" }]] } } },
        { ...fixture, id: "native-trigger", event: { source: "famly" }, expect: {} },
      ],
      "2026-11-03",
    ),
  );
  expect(diagnostics.complete).toBe(false);
  expect(diagnostics.cases).toEqual([
    {
      id: "case-001",
      status: "unscorable",
      gaps: [
        "decision-and-effect-oracle",
        "native-message-verdict",
        "rolling-thread-claims",
        "thread-store",
        "native-thread-effects",
      ],
    },
    {
      id: "case-002",
      status: "unscorable",
      gaps: [
        "decision-and-effect-oracle",
        "native-message-verdict",
        "rolling-thread-claims",
        "outside-source-read",
      ],
    },
    {
      id: "case-003",
      status: "unscorable",
      gaps: [
        "decision-and-effect-oracle",
        "native-message-verdict",
        "rolling-thread-claims",
        "thread-negative-audit",
      ],
    },
    {
      id: "case-004",
      status: "unscorable",
      gaps: [
        "decision-and-effect-oracle",
        "native-message-verdict",
        "rolling-thread-claims",
        "calendar-ownership",
      ],
    },
    {
      id: "case-005",
      status: "unscorable",
      gaps: ["decision-and-effect-oracle", "native-message-verdict", "rolling-thread-claims"],
    },
    {
      id: "case-006",
      status: "unscorable",
      gaps: [
        "decision-and-effect-oracle",
        "native-message-verdict",
        "rolling-thread-claims",
        "calendar-write-evidence",
      ],
    },
    {
      id: "case-007",
      status: "unscorable",
      gaps: ["decision-and-effect-oracle", "native-message-verdict", "native-trigger"],
    },
  ]);
  expect(() => prepareHouseholdCases([fixture, fixture], "2026-11-03")).toThrow("unique safe ID");
});

it("flags seeded calendar identities the host cannot reproduce", () => {
  const make = (calendar: unknown[]) =>
    prepareHouseholdCases(
      [
        {
          id: "fixture",
          now: "2026-10-26T09:00",
          event: { source: "gmail" },
          label: { needs: 0, owners: [] },
          expect: {},
          seed: { calendar },
        },
      ],
      "2026-10-26",
    );
  for (const event of [{ ours: true }, { cal: "family-calendar" }]) {
    expect(householdPreflight(make([event])).cases[0]?.gaps).toContain("calendar-ownership");
  }
});

it("names the missing native verdict and rolling-claim evidence", () => {
  const fixture = {
    id: "native-message",
    now: "2026-10-26T09:00",
    event: { source: "gmail", subject: "Example", body: "Example" },
    label: { needs: 1, owners: [] },
    expect: { thread: "update:example" },
  };
  const [result] = householdPreflight(prepareHouseholdCases([fixture], "2026-10-26")).cases;
  expect(result?.status).toBe("unscorable");
  expect(result?.gaps).toContain("native-message-verdict");
  expect(result?.gaps).toContain("rolling-thread-claims");
  expect(result?.gaps).toContain("native-thread-effects");
});

it("flags card expectations until the negative card audit is complete", () => {
  const fixture = {
    id: "no-card",
    now: "2026-10-26T09:00",
    event: { source: "gmail", subject: "Fixture", body: "Example" },
    label: { needs: 0, owners: [] },
    expect: { tell: false, ask: false },
  };
  const result = householdPreflight(prepareHouseholdCases([fixture], "2026-10-26"));
  expect(result.cases[0]?.status).toBe("unscorable");
  expect(result.cases[0]?.gaps).toContain("card-audit");
});

it("flags unsupported prior thread fixtures even for no-thread cases", () => {
  const base = {
    id: "prior-thread",
    now: "2026-10-26T09:00",
    event: { source: "gmail", subject: "Fixture", body: "Example" },
    label: { needs: 0, owners: [] },
    expect: { thread: "none" },
  };
  for (const threads of [{ "Threads/example.md": "Synthetic prior fixture" }, [], null]) {
    const [prepared] = prepareHouseholdCases([{ ...base, seed: { threads } }], "2026-10-26");
    expect(householdPreflight([prepared!]).cases[0]?.gaps).toContain("prior-thread-fixture");
  }
  const [empty] = prepareHouseholdCases([{ ...base, seed: { threads: {} } }], "2026-10-26");
  expect(householdPreflight([empty!]).cases[0]?.gaps).not.toContain("prior-thread-fixture");
});
