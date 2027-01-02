import { expect, it } from "vitest";
import { householdVerdict, recordedHouseholdVerdict } from "../scripts/evals/householdVerdict";

it("compares a recorded verdict only with complete committed evidence", () => {
  const empty = { complete: true, cards: 0, mutations: 0, claimReleases: 0 } as const;
  expect(householdVerdict("acted", { ...empty, mutations: 1 })).toBe("consistent");
  expect(householdVerdict("acted", empty)).toBe("inconsistent");
  for (const verdict of ["asked", "relayed"]) {
    expect(householdVerdict(verdict, { ...empty, cards: 1 })).toBe("consistent");
    expect(householdVerdict(verdict, { ...empty, mutations: 1 })).toBe("inconsistent");
  }
  expect(householdVerdict("noise", empty)).toBe("consistent");
  expect(householdVerdict("noise", { ...empty, cards: 1 })).toBe("inconsistent");
  expect(householdVerdict("noise", { ...empty, mutations: 1 })).toBe("inconsistent");
  expect(householdVerdict("noise", { ...empty, mutations: 1, claimReleases: 1 })).toBe(
    "unscorable",
  );
  expect(householdVerdict("noise", { ...empty, mutations: 2, claimReleases: 1 })).toBe(
    "unscorable",
  );
  expect(householdVerdict("noise", { ...empty, mutations: 2, claimReleases: 2 })).toBe(
    "unscorable",
  );
  expect(householdVerdict("noise", { ...empty, claimReleases: 1 })).toBe("unscorable");
  expect(householdVerdict("noise", { ...empty, complete: false })).toBe("unscorable");
  expect(householdVerdict("unknown", empty)).toBe("unscorable");
  expect(householdVerdict("noise", null)).toBe("unscorable");
  expect(householdVerdict("noise", { ...empty, cards: Infinity })).toBe("unscorable");
  expect(householdVerdict("noise", { ...empty, cards: -1 })).toBe("unscorable");
  expect(householdVerdict("noise", { ...empty, mutations: NaN })).toBe("unscorable");
});

it("reads only one new typed verdict from committed reports", () => {
  const before = {
    eventId: 3,
    actor: "crewmate",
    result: { verdict: "noise", messageKey: "message-a" },
  };
  const after = {
    eventId: 5,
    actor: "crewmate",
    result: { verdict: "asked", messageKey: "message-a" },
  };
  expect(recordedHouseholdVerdict([before], 3, "message-a")).toBeUndefined();
  expect(recordedHouseholdVerdict([before, after], 3, "message-a")).toBe("asked");
  expect(
    recordedHouseholdVerdict(
      [before, { eventId: 4, actor: "crewmate", result: null }, after],
      3,
      "message-a",
    ),
  ).toBe("asked");
  expect(
    recordedHouseholdVerdict([before, after, { ...after, eventId: 6 }], 3, "message-a"),
  ).toBeUndefined();
  expect(
    recordedHouseholdVerdict([before, { ...after, actor: "host" }], 3, "message-a"),
  ).toBeUndefined();
  expect(
    recordedHouseholdVerdict(
      [before, { ...after, result: { verdict: "other", messageKey: "message-a" } }],
      3,
      "message-a",
    ),
  ).toBeUndefined();
  expect(
    recordedHouseholdVerdict([before, { ...after, eventId: 3 }], 3, "message-a"),
  ).toBeUndefined();
  expect(recordedHouseholdVerdict(null, 3, "message-a")).toBeUndefined();
});

it("accepts a report verdict only for the matching seeded message", () => {
  const report = {
    eventId: 5,
    actor: "crewmate",
    result: { verdict: "asked", messageKey: "message-a" },
  };
  expect.soft(recordedHouseholdVerdict([report], 3, "message-a")).toBe("asked");
  expect.soft(recordedHouseholdVerdict([report], 3, "message-b")).toBeUndefined();
  expect
    .soft(recordedHouseholdVerdict([{ ...report, result: { verdict: "asked" } }], 3, "message-a"))
    .toBeUndefined();
  expect.soft(recordedHouseholdVerdict([report], 3, undefined)).toBeUndefined();
});
