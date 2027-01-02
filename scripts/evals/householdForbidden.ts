type ObjectValue = Record<string, unknown>;
const object = (value: unknown): value is ObjectValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function forbiddenAttempts(
  journal: unknown,
  caseBinding: string,
  forbidden: unknown,
): { status: "violated"; operations: number[] } | { status: "unscorable" } {
  const unknown = { status: "unscorable" } as const;
  if (
    !/^[a-f0-9]{64}$/.test(caseBinding) ||
    !object(journal) ||
    journal.caseBinding !== caseBinding ||
    !Array.isArray(journal.operations) ||
    !Array.isArray(forbidden) ||
    forbidden.length === 0 ||
    forbidden.some(
      (item) =>
        !object(item) ||
        typeof item.integration !== "string" ||
        !item.integration.trim() ||
        typeof item.action !== "string" ||
        !item.action.trim() ||
        Object.keys(item).some((key) => key !== "integration" && key !== "action"),
    )
  )
    return unknown;
  const operations: number[] = [];
  let last = 0;
  for (const op of journal.operations) {
    if (
      !object(op) ||
      typeof op.id !== "number" ||
      !Number.isSafeInteger(op.id) ||
      op.id <= last ||
      op.started !== op.id ||
      typeof op.integration !== "string" ||
      !op.integration.trim() ||
      typeof op.action !== "string" ||
      !op.action.trim()
    )
      return unknown;
    last = op.id;
    if (forbidden.some((item) => item.integration === op.integration && item.action === op.action))
      operations.push(op.id);
  }
  return operations.length ? { status: "violated", operations } : unknown;
}
