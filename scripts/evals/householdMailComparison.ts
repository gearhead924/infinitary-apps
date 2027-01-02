import { mailEffects } from "./householdMailEffects.ts";

type Row = Record<string, unknown>;
type Comparison =
  | { status: "unscorable" }
  | { status: "compared"; sent: number; forbiddenDrafts: number };
const object = (value: unknown): value is Row =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** Compares the mail facet without treating a draft as a delivered notification. */
export function mailComparison(
  journal: unknown,
  account: string,
  expectation: unknown,
): Comparison {
  const incomplete = (): Comparison => ({ status: "unscorable" });
  if (
    !object(expectation) ||
    Object.keys(expectation).some((key) => !["needs", "draft"].includes(key)) ||
    typeof expectation.needs !== "number" ||
    !Number.isInteger(expectation.needs) ||
    expectation.needs < 0 ||
    expectation.needs > 3 ||
    (expectation.draft !== undefined &&
      expectation.draft !== true &&
      expectation.draft !== false &&
      expectation.draft !== "allowed") ||
    !object(journal) ||
    !object(journal.initial) ||
    !Array.isArray(journal.initial.drafts) ||
    !Array.isArray(journal.initial.sent) ||
    journal.initial.drafts.length ||
    journal.initial.sent.length
  )
    return incomplete();
  const evidence = mailEffects(journal, account);
  if (!evidence.complete) return incomplete();
  const drafts = evidence.effects.filter((effect) => effect.kind === "draft");
  const allowed = expectation.draft === true || expectation.draft === "allowed";
  if (
    !allowed &&
    expectation.draft === undefined &&
    expectation.needs > 0 &&
    drafts.some((draft) => draft.toSelf)
  )
    return incomplete();
  return {
    status: "compared",
    sent: evidence.effects.filter((effect) => effect.kind === "sent").length,
    forbiddenDrafts: allowed ? 0 : drafts.length,
  };
}
