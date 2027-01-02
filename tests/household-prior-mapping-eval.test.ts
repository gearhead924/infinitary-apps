import { expect, it } from "vitest";
import { inspectPriorMapping } from "../scripts/evals/householdPriorMapping";

it("binds prior mapping metadata to the named rules and exact corpus without scoring", () => {
  const commit = "a".repeat(40);
  const digest = "b".repeat(64);
  const cases = [
    {
      id: "synthetic-case",
      now: "2026-01-15T14:00:00",
      event: { source: "gmail" },
      seed: { threads: { "Threads/example.md": "Synthetic fixture" } },
    },
  ];
  const mapping = {
    schema: "task-threads.prior-thread-mapping/v1",
    release_binding: { rules_commit: commit },
    corpus_binding: { case_count: 1 },
    cases: [
      {
        case_id: "synthetic-case",
        case_now: "2026-01-15T14:00:00",
        trigger_source: "gmail",
        legacy_prior_records: [{ path: "Threads/example.md" }],
        native_event_identity: { kind: "gmail_message", use_gmail_thread_task: true },
        native_prior_thread_identity: { kind: "gmail_thread_task" },
        claim: { has_gmail_claim: true },
      },
    ],
  };
  const nonGmailCase = [{ ...cases[0], event: { source: "chat" } }];
  const nonGmail = structuredClone(mapping);
  nonGmail.cases[0]!.trigger_source = "chat";
  nonGmail.cases[0]!.native_event_identity = {
    kind: "non_gmail_event",
    use_gmail_thread_task: false,
  };
  nonGmail.cases[0]!.native_prior_thread_identity.kind = "native_task_non_gmail";
  nonGmail.cases[0]!.claim.has_gmail_claim = false;
  expect(inspectPriorMapping(nonGmail, nonGmailCase, commit, digest).mapped).toBe(1);
  nonGmail.cases[0]!.native_event_identity.use_gmail_thread_task = true;
  expect(inspectPriorMapping(nonGmail, nonGmailCase, commit, digest).unmatched).toBe(1);
  expect(inspectPriorMapping(mapping, cases, commit, digest)).toEqual({
    corpusDigest: digest,
    mapped: 1,
    unmatched: 0,
    scorable: false,
  });
  expect(inspectPriorMapping(mapping, cases, "c".repeat(40), digest).unmatched).toBe(1);
  expect(inspectPriorMapping(mapping, cases, commit, "bad").unmatched).toBe(1);
  expect(
    inspectPriorMapping(mapping, [{ ...cases[0], now: "2026-01-16T14:00:00" }], commit, digest)
      .unmatched,
  ).toBe(1);
  const wrongPath = structuredClone(mapping);
  wrongPath.cases[0]!.legacy_prior_records[0]!.path = "Threads/other.md";
  expect(inspectPriorMapping(wrongPath, cases, commit, digest).unmatched).toBe(1);
  const wrongTrigger = structuredClone(mapping);
  wrongTrigger.cases[0]!.native_event_identity.use_gmail_thread_task = false;
  expect(inspectPriorMapping(wrongTrigger, cases, commit, digest).unmatched).toBe(1);
  expect(
    inspectPriorMapping(
      { ...mapping, cases: [mapping.cases[0], mapping.cases[0]] },
      cases,
      commit,
      digest,
    ).unmatched,
  ).toBeGreaterThan(0);
});
