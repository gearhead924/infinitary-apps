import { householdCaseAliases, type prepareHouseholdCases } from "./householdCases.ts";

type Prepared = ReturnType<typeof prepareHouseholdCases>[number];
type Gap =
  | "decision-and-effect-oracle"
  | "release-tools"
  | "thread-store"
  | "thread-negative-audit"
  | "outside-source-read"
  | "calendar-ownership"
  | "calendar-write-evidence"
  | "native-trigger";

export function householdPreflight(
  cases: readonly Prepared[],
  { releaseTools = false }: { releaseTools?: boolean } = {},
) {
  const aliases = householdCaseAliases(cases.map(({ id }) => id));
  return {
    complete: false as const,
    cases: cases.map(({ model, fixtures, scoring }, index) => {
      const seed =
        fixtures.seed && typeof fixtures.seed === "object" && !Array.isArray(fixtures.seed)
          ? (fixtures.seed as Record<string, unknown>)
          : {};
      const gaps: Gap[] = ["decision-and-effect-oracle"];
      if (releaseTools) gaps.push("release-tools");
      const thread = scoring.expect.thread;
      if (typeof thread === "string" && thread !== "none") gaps.push("thread-store");
      if (thread === "none") gaps.push("thread-negative-audit");
      if (seed.web || seed.famly) gaps.push("outside-source-read");
      if (model.event.source !== "gmail") gaps.push("native-trigger");
      const calendar = scoring.expect.calendar;
      if (
        calendar &&
        typeof calendar === "object" &&
        "need" in calendar &&
        Array.isArray(calendar.need) &&
        calendar.need.length > 0
      )
        gaps.push("calendar-write-evidence");
      if (
        Array.isArray(seed.calendar) &&
        seed.calendar.some(
          (event) => event && typeof event === "object" && (event.ours !== undefined || event.cal !== undefined),
        )
      )
        gaps.push("calendar-ownership");
      return { id: aliases[index]!, status: "unscorable" as const, gaps };
    }),
  };
}
