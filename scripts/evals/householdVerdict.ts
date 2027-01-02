export function householdVerdict(
  verdict: string,
  evidence: unknown,
): "consistent" | "inconsistent" | "unscorable" {
  if (
    evidence === null ||
    typeof evidence !== "object" ||
    Array.isArray(evidence) ||
    !("complete" in evidence) ||
    !("cards" in evidence) ||
    !("mutations" in evidence) ||
    !("claimReleases" in evidence) ||
    evidence.complete !== true ||
    typeof evidence.cards !== "number" ||
    typeof evidence.mutations !== "number" ||
    typeof evidence.claimReleases !== "number" ||
    !Number.isSafeInteger(evidence.cards) ||
    evidence.cards < 0 ||
    !Number.isSafeInteger(evidence.mutations) ||
    evidence.mutations < 0 ||
    !Number.isSafeInteger(evidence.claimReleases) ||
    evidence.claimReleases < 0 ||
    evidence.claimReleases > 0 ||
    evidence.claimReleases > evidence.mutations
  )
    return "unscorable";

  switch (verdict) {
    case "acted":
      return evidence.mutations > 0 ? "consistent" : "inconsistent";
    case "asked":
    case "relayed":
      return evidence.cards > 0 ? "consistent" : "inconsistent";
    case "noise":
      return evidence.cards === 0 && evidence.mutations === evidence.claimReleases
        ? "consistent"
        : "inconsistent";
    default:
      return "unscorable";
  }
}

export function recordedHouseholdVerdict(
  reports: unknown,
  afterEventId: number,
  expectedMessageKey: string | undefined,
): "acted" | "asked" | "relayed" | "noise" | undefined {
  if (
    !Array.isArray(reports) ||
    !Number.isSafeInteger(afterEventId) ||
    afterEventId < 0 ||
    typeof expectedMessageKey !== "string" ||
    !expectedMessageKey.trim()
  )
    return;
  const seen = new Set<number>();
  let verdict: "acted" | "asked" | "relayed" | "noise" | undefined;
  for (const report of reports) {
    if (
      report === null ||
      typeof report !== "object" ||
      Array.isArray(report) ||
      !Number.isSafeInteger(report.eventId) ||
      report.eventId <= 0 ||
      seen.has(report.eventId)
    )
      return;
    seen.add(report.eventId);
    if (report.eventId <= afterEventId || report.result === null) continue;
    if (
      report.actor !== "crewmate" ||
      verdict !== undefined ||
      report.result === null ||
      typeof report.result !== "object" ||
      Array.isArray(report.result)
    )
      return;
    if (report.result.messageKey !== expectedMessageKey) return;
    const candidate = report.result.verdict;
    if (
      candidate !== "acted" &&
      candidate !== "asked" &&
      candidate !== "relayed" &&
      candidate !== "noise"
    )
      return;
    verdict = candidate;
  }
  return verdict;
}
