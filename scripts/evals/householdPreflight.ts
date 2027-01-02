import { householdCaseAliases, type prepareHouseholdCases } from "./householdCases.ts";

type Prepared = ReturnType<typeof prepareHouseholdCases>[number];
type Gap =
  | "decision-and-effect-oracle"
  | "card-audit"
  | "forbidden-call-audit"
  | "native-message-verdict"
  | "rolling-thread-claims"
  | "native-thread-effects"
  | "prior-thread-fixture"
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
      const gaps: Gap[] = ["decision-and-effect-oracle", "native-message-verdict"];
      if (model.event.source === "gmail") gaps.push("rolling-thread-claims");
      if (["tell", "say", "ask"].some((key) => Object.hasOwn(scoring.expect, key)))
        gaps.push("card-audit");
      if (releaseTools) gaps.push("release-tools");
      if (
        scoring.expect.forbid !== undefined &&
        (!Array.isArray(scoring.expect.forbid) || scoring.expect.forbid.length > 0)
      )
        gaps.push("forbidden-call-audit");
      if (Object.hasOwn(seed, "threads") && (seed.threads === null || typeof seed.threads !== "object" || Array.isArray(seed.threads) || Object.keys(seed.threads).length > 0))
        gaps.push("prior-thread-fixture");
      const thread = scoring.expect.thread;
      if (typeof thread === "string" && thread !== "none")
        gaps.push("thread-store", "native-thread-effects");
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
