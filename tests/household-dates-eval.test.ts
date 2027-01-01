import { expect, it } from "vitest";
import { householdInstant, shiftHouseholdCase } from "../scripts/evals/householdDates";
import { SHOOT_EVENT } from "./helpers/calendarStandIn";

it("moves case dates by whole weeks without changing their weekdays", () => {
  const fixture = {
    now: "2026-10-26T09:00",
    event: { subject: SHOOT_EVENT.summary, body: "Planning is {{2026-10-26|%A, %B %-d, %y}}." },
    seed: { calendar: [{ start: "2026-10-26T10:00", end: "2026-10-26T11:00" }] },
    expect: { calendar: { need: [{ date: "2026-10-26" }] } },
  };
  const shifted = shiftHouseholdCase(fixture, fixture.now, "2026-11-03");
  expect(shifted.now).toBe("2026-11-09T09:00");
  expect(shifted.event.body).toBe("Planning is Monday, November 9, 26.");
  expect(shifted.seed.calendar[0]?.start).toBe("2026-11-09T10:00");
  expect(shifted.expect.calendar.need[0]?.date).toBe("2026-11-09");
  expect(householdInstant(shifted.seed.calendar[0]!.start)).toBe("2026-11-09T15:00:00.000Z");
});
