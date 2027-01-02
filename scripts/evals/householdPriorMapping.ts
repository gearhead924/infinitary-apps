type ObjectValue = Record<string, unknown>;
const object = (value: unknown): value is ObjectValue =>
  value !== null && typeof value === "object" && !Array.isArray(value);

export function inspectPriorMapping(
  mapping: unknown,
  corpus: readonly unknown[],
  rulesCommit: string,
  corpusDigest: string,
) {
  const prior = corpus.filter((entry) => {
    if (!object(entry) || !object(entry.seed) || !object(entry.seed.threads)) return false;
    return Object.keys(entry.seed.threads).some((path) => path.startsWith("Threads/"));
  });
  const unbound = () => ({ corpusDigest, mapped: 0, unmatched: Math.max(1, prior.length), scorable: false as const });
  if (
    !/^[0-9a-f]{40}$/.test(rulesCommit) || !/^[0-9a-f]{64}$/.test(corpusDigest) ||
    !object(mapping) || mapping.schema !== "task-threads.prior-thread-mapping/v1" ||
    !object(mapping.release_binding) || mapping.release_binding.rules_commit !== rulesCommit ||
    !object(mapping.corpus_binding) || !Array.isArray(mapping.cases) ||
    mapping.corpus_binding.case_count !== mapping.cases.length
  ) return unbound();
  const ids = new Set<string>();
  let matched = 0;
  for (const row of mapping.cases) {
    if (!object(row) || typeof row.case_id !== "string" || ids.has(row.case_id)) return unbound();
    ids.add(row.case_id);
    const entries = prior.filter((candidate) => object(candidate) && candidate.id === row.case_id);
    const candidate = entries[0];
    if (
      entries.length !== 1 || !object(candidate) || !object(candidate.event) ||
      !object(candidate.seed) || !object(candidate.seed.threads) || row.case_now !== candidate.now ||
      !Array.isArray(row.legacy_prior_records) || !object(row.native_event_identity) ||
      !object(row.native_prior_thread_identity) || !object(row.claim)
    ) continue;
    const gmail = candidate.event.source === "gmail";
    const paths = row.legacy_prior_records.map((record) => object(record) ? record.path : undefined);
    const threadPaths = Object.keys(candidate.seed.threads).filter((path) => path.startsWith("Threads/"));
    if (
      (row.trigger_source === "gmail") !== gmail ||
      row.native_event_identity.kind !== (gmail ? "gmail_message" : "non_gmail_event") ||
      row.native_event_identity.use_gmail_thread_task !== gmail ||
      row.native_prior_thread_identity.kind !== (gmail ? "gmail_thread_task" : "native_task_non_gmail") ||
      row.claim.has_gmail_claim !== gmail ||
      paths.some((path) => typeof path !== "string") ||
      new Set(paths).size !== paths.length ||
      threadPaths.some((path) => !paths.includes(path)) ||
      paths.some((path) => typeof path === "string" && path.startsWith("Threads/") && !threadPaths.includes(path))
    ) continue;
    matched++;
  }
  return {
    corpusDigest,
    mapped: matched,
    unmatched: Math.max(prior.length - matched, mapping.cases.length - matched),
    scorable: false as const,
  };
}
