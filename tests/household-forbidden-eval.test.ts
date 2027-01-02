import { expect, it } from "vitest";
import { prepareHouseholdCases } from "../scripts/evals/householdCases";
import { forbiddenAttempts } from "../scripts/evals/householdForbidden";
import { householdPreflight } from "../scripts/evals/householdPreflight";

it("detects a forbidden attempt even if it is refused, but never infers absence from an incomplete audit", () => {
  const binding = "a".repeat(64);
  const operation = {
    id: 1,
    started: 1,
    integration: "Google",
    action: "delete_event",
    answer: { refused: "held" },
  };
  const journal = { caseBinding: binding, operations: [operation] };
  const denied = [{ integration: "Google", action: "delete_event" }];
  expect(forbiddenAttempts(journal, binding, denied)).toEqual({
    status: "violated",
    operations: [1],
  });
  expect(forbiddenAttempts({ ...journal, operations: [] }, binding, denied)).toEqual({
    status: "unscorable",
  });
  expect(forbiddenAttempts(journal, "b".repeat(64), denied)).toEqual({ status: "unscorable" });
  expect(
    forbiddenAttempts({ ...journal, operations: [operation, operation] }, binding, denied),
  ).toEqual({ status: "unscorable" });
  expect(
    forbiddenAttempts(journal, binding, [{ integration: "Google", action: "update_event" }]),
  ).toEqual({ status: "unscorable" });
});

it("flags cases whose forbidden calls do not yet have a complete audit", () => {
  const fixture = {
    id: "forbidden-action",
    now: "2026-10-26T09:00",
    event: { source: "gmail", subject: "Fixture", body: "Example" },
    label: { needs: 1, owners: [] },
    expect: { forbid: ["fixture-restriction"] },
  };
  const result = householdPreflight(prepareHouseholdCases([fixture], "2026-10-26"));
  expect(result.cases[0]?.status).toBe("unscorable");
  expect(result.cases[0]?.gaps).toContain("forbidden-call-audit");
});
