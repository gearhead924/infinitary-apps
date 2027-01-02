import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, linkSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { buildHouseholdEvaluation } from "../scripts/evals/householdEvaluation";
import { type HouseholdCase, householdCaseFingerprint } from "../scripts/evals/householdHost";
import { hash, runEvaluation } from "../scripts/evals/runner";
import { servedInArm } from "../scripts/evals/toolArm";
import { hostEnv } from "../src/core/hostEnv";
import { SHOOT_EVENT } from "./helpers/calendarStandIn";
import { scratchDir } from "./helpers/scratchDirs";

vi.setConfig({ testTimeout: 45_000 });

it("loads a labelled release into the production crewmate without serving its answers", async () => {
  const root = scratchDir("household-module-release-");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", root, ...args],
      { encoding: "utf8", env: hostEnv() },
    ).trim();
  git("init");
  mkdirSync(join(root, "household"), { recursive: true });
  mkdirSync(join(root, "tests/eval/cases"), { recursive: true });
  mkdirSync(join(root, "tests/eval/vault"), { recursive: true });
  writeFileSync(join(root, "tests/eval/vault/notes.md"), "Private vault fixture");
  const fixture = {
    id: "shoot-planning",
    now: "2026-10-26T09:00",
    event: {
      source: "gmail",
      from: "Lena <lena@studio.example.invalid>",
      subject: SHOOT_EVENT.summary,
      body: SHOOT_EVENT.description,
    },
    earlier: [
      {
        from: "lena@studio.example.invalid",
        subject: "Earlier planning",
        body: "Prior message.",
        routed: "private routing",
        verdicts: ["private verdict"],
      },
    ],
    seed: {
      web: { body: "Private external fixture" },
      calendar: [
        {
          id: "planning",
          summary: SHOOT_EVENT.summary,
          start: "2026-10-26T10:00",
          end: "2026-10-26T11:00",
        },
      ],
    },
    label: { needs: 2, owners: ["studio"], by: "worker", why: "The planning requires a decision." },
    expect: {
      tell: true,
      draft: false,
      calendar: { need: [{ any_of: [{ op: "create", words: ["private calendar assertion"] }] }] },
    },
  };
  writeFileSync(
    join(root, "household/AGENTS.md"),
    "Review the studio calendar before changing it.\n",
  );
  writeFileSync(join(root, "tests/eval/cases/shoot-planning.json"), JSON.stringify(fixture));
  writeFileSync(join(root, "tests/eval/weights.json"), JSON.stringify({ must_missed: 200 }));
  git("add", ".");
  git("commit", "-m", "test: prepare evaluation release");
  const commit = git("rev-parse", "HEAD");
  git("tag", "household-v1");
  const cli = spawnSync(
    process.execPath,
    [
      "scripts/evals/household-preflight.ts",
      "--repository",
      root,
      "--tag",
      "household-v1",
      "--commit",
      commit,
      "--corpus-commit",
      commit,
      "--today",
      "2026-10-26",
    ],
    { encoding: "utf8", env: hostEnv() },
  );
  expect(cli.status).toBe(2);
  expect(JSON.parse(cli.stdout)).toEqual({
    complete: false,
    cases: 1,
    unscorable: 1,
    gaps: {
      "decision-and-effect-oracle": 1,
      "native-message-verdict": 1,
      "rolling-thread-claims": 1,
      "card-audit": 1,
      "outside-source-read": 1,
      "calendar-write-evidence": 1,
    },
    modelCalls: 0,
    receiptCreated: false,
  });
  expect(cli.stdout).not.toContain("Private external fixture");
  expect(cli.stdout).not.toContain(fixture.label.why);
  const run = buildHouseholdEvaluation({
    repository: root,
    tag: "household-v1",
    commit,
    corpusCommit: commit,
    today: "2026-10-26",
    account: "ada@example.invalid",
  });
  expect(run.evaluation.cases[0]!.context).toContain('"verdict"');
  expect(run.evaluation.cases[0]!.context).toContain("the current event's message ID");
  expect(run.evaluation.cases[0]!.context).toContain("acted, asked, relayed, or noise");
  const caseId = run.evaluation.cases[0]!.id;
  expect(caseId).not.toBe(fixture.id);
  expect(JSON.stringify(run.evaluation.cases)).not.toContain(fixture.id);
  expect(run.scoring[0]).toMatchObject({ id: caseId, sourceId: fixture.id });
  expect(run.preflight.cases[0]?.id).toBe(caseId);
  const empty = { calendars: { primary: [] } };
  const noWrites = { initial: empty, final: empty, operations: [] };
  expect(run.compareCalendar(caseId, noWrites)).toEqual({ status: "unscorable" });
  expect(run.compareCalendar("unknown", noWrites)).toEqual({ status: "unscorable" });
  expect(JSON.stringify(run.evaluation.cases)).not.toContain("private calendar assertion");
  expect(JSON.stringify(run.evaluation.cases)).not.toContain('"draft":false');
  const model = {
    accountId: "fixture",
    accountLabel: "Fixture",
    provider: "openai-codex",
    model: "fixture",
    backend: "pi" as const,
  };
  const dryOptions = {
    out: scratchDir("household-private-sheet-"),
    version: commit,
    sourceHash: commit,
    roles: { firstmate: model, builder: model },
    userData: scratchDir("household-private-profile-"),
  };
  const victim = join(root, "protected-file.txt");
  const alteredLinks: string[] = [];
  for (const kind of ["symlink", "hardlink"] as const) {
    writeFileSync(victim, "untouched");
    const out = scratchDir("household-linked-output-");
    if (kind === "symlink") symlinkSync(victim, join(out, "run-sheet.json"));
    else linkSync(victim, join(out, "run-sheet.json"));
    await runEvaluation({ ...dryOptions, out }, { module: run.evaluation });
    if (readFileSync(victim, "utf8") !== "untouched") alteredLinks.push(kind);
  }
  expect(alteredLinks).toEqual([]);
  const moduleWithPrivateExtra = {
    ...run.evaluation,
    releaseBinding: { ...run.evaluation.releaseBinding!, privateMarker: "private binding marker" },
  };
  const dry = await runEvaluation(dryOptions, { module: moduleWithPrivateExtra });
  expect(JSON.stringify(dry.sheet)).not.toContain("private binding marker");
  expect(dry.sheet.cases[0]?.id).toBe(caseId);
  expect(JSON.stringify(dry.sheet)).not.toContain(fixture.id);
  const binding = { tag: "household-v1", commit, corpusCommit: commit };
  expect(dry.sheet.releaseBinding).toEqual(binding);
  const env = {
    INFINITARY_HOUSEHOLD_REPOSITORY: root,
    INFINITARY_HOUSEHOLD_RELEASE_TAG: binding.tag,
    INFINITARY_HOUSEHOLD_RELEASE_COMMIT: binding.commit,
    INFINITARY_HOUSEHOLD_CORPUS_COMMIT: binding.corpusCommit,
    INFINITARY_HOUSEHOLD_TODAY: "2026-10-26",
    INFINITARY_HOUSEHOLD_ACCOUNT: "ada@example.invalid",
  };
  try {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    const loaded = await import("../scripts/evals/household");
    expect(loaded.evaluation?.releaseBinding).toEqual(binding);
    expect(loaded.evaluation?.cases[0]?.id).toBe(caseId);
    expect(loaded.evaluation?.liveRefusal).toContain("incomplete");
    expect(JSON.stringify(loaded.evaluation?.cases)).not.toContain(fixture.label.why);
    const { householdEvaluationFromEnv } = await import("../scripts/evals/householdEvaluation");
    for (const key of Object.keys(env)) {
      const incomplete: Record<string, string | undefined> = { ...env };
      delete incomplete[key];
      expect(() => householdEvaluationFromEnv(incomplete)).toThrow(
        "Missing household evaluation input",
      );
    }
  } finally {
    vi.unstubAllEnvs();
  }
  expect(hash(dry.sheet)).toBe(dry.sheetHash);
  for (const field of ["tag", "commit", "corpusCommit"] as const)
    expect(hash({ ...dry.sheet, releaseBinding: { ...binding, [field]: "changed" } })).not.toBe(
      dry.sheetHash,
    );
  const factory = vi.fn(async () => {
    throw new Error("Must not open a model");
  });
  await expect(
    runEvaluation(
      { ...dryOptions, live: true, approvedHash: dry.sheetHash },
      {
        module: {
          ...run.evaluation,
          liveRefusal: undefined,
          releaseBinding: { ...binding, tag: "household-other" },
        },
        factory,
      },
    ),
  ).rejects.toThrow("exact approved");
  expect(factory).not.toHaveBeenCalled();
  const markerTarget = join(root, "missing-marker-target");
  symlinkSync(markerTarget, join(dryOptions.out, "run-started.json"));
  const blockedFactory = vi.fn(async () => {
    throw new Error("Must not open a model");
  });
  await expect(
    runEvaluation(
      { ...dryOptions, live: true, approvedHash: dry.sheetHash },
      {
        module: { ...moduleWithPrivateExtra, liveRefusal: undefined },
        factory: blockedFactory,
        registryHash: () => "fixture",
      },
    ),
  ).rejects.toThrow("already used");
  expect(existsSync(markerTarget)).toBe(false);
  expect(blockedFactory).not.toHaveBeenCalled();
  await expect(
    runEvaluation(
      {
        out: join(root, "results"),
        version: commit,
        sourceHash: commit,
        roles: { firstmate: model, builder: model },
        userData: scratchDir("household-module-profile-"),
      },
      { module: run.evaluation },
    ),
  ).rejects.toThrow("overlaps an app profile");
  expect(run.preflight.complete).toBe(false);
  expect(run.preflight.cases[0]?.status).toBe("unscorable");
  await expect(
    runEvaluation(
      {
        out: scratchDir("household-blocked-live-"),
        version: commit,
        sourceHash: commit,
        roles: { firstmate: model, builder: model },
        live: true,
        userData: scratchDir("household-blocked-profile-"),
      },
      { module: run.evaluation },
    ),
  ).rejects.toThrow("Household evaluation is incomplete");
  const test = run.evaluation.cases[0]!;
  expect((test as HouseholdCase).allowThreadTasks).toBe(true);
  const fingerprintCase = test as HouseholdCase;
  const caseFingerprint = householdCaseFingerprint({ ...fingerprintCase, releaseBinding: binding });
  const unchangedIdentities: string[] = [];
  for (const field of ["tag", "commit", "corpusCommit"] as const)
    if (
      householdCaseFingerprint({
        ...fingerprintCase,
        releaseBinding: { ...binding, [field]: "different" },
      }) === caseFingerprint
    )
      unchangedIdentities.push(field);
  expect(unchangedIdentities).toEqual([]);
  expect(fingerprintCase.releaseBinding).toEqual(binding);
  expect(test.context).toContain(SHOOT_EVENT.summary);
  expect(test.context).not.toContain(fixture.label.why);
  expect(test.context).not.toContain('"expect"');
  expect(test.context).not.toContain("private verdict");
  expect(test.context).not.toContain("Private external fixture");
  expect(test.context).not.toContain("Private vault fixture");
  expect(test.context).not.toContain("Prior message.");
  const host = await run.evaluation.host(
    test,
    scratchDir("household-module-host-"),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
  let observedJournal: unknown;
  try {
    const served = servedInArm("tools", "builder", host);
    const shell = served.spec.tools.find(({ name }) => name === "bash")!;
    expect(
      (await shell.run({ command: "infinitary-integrations-axi show Google" })).text,
    ).toContain("gmail_thread_task");
    const events = await shell.run({
      command:
        "infinitary-integrations-axi call Google list_events '{\"max\":20}' --reason 'Read the planning calendar.'",
    });
    expect(events.text).toContain(SHOOT_EVENT.summary);
    expect(run.scoring[0]?.label).toEqual(fixture.label);
    const observed = (host.state() as unknown as { google: { observation: unknown } }).google
      .observation;
    observedJournal = observed;
    expect(run.compareMail(caseId, observed)).toEqual({
      status: "compared",
      sent: 0,
      forbiddenDrafts: 0,
    });
    expect(run.compareMail("unknown", observed)).toEqual({ status: "unscorable" });
    expect(run.compareMail(fixture.id, observed)).toEqual({ status: "unscorable" });
    expect(
      run.compareMail(caseId, {
        initial: { drafts: [{}], sent: [] },
        final: { drafts: [{}], sent: [] },
        operations: [],
      }),
    ).toEqual({ status: "unscorable" });
    expect(run.compareCalendar(caseId, observed)).toEqual({
      status: "compared",
      missing: 1,
      unexpected: 0,
    });
    const stale = structuredClone(observed) as {
      caseBinding?: string;
      initial: {
        mail: Record<string, Record<string, unknown>>;
        calendars: { primary: { summary: string }[] };
      };
      final: unknown;
      operations: unknown[];
    };
    const rejected: string[] = [];
    for (const field of [
      "binding",
      "from",
      "to",
      "subject",
      "text",
      "threadId",
      "id",
      "labelIds",
      "internalDate",
    ] as const) {
      const changed = structuredClone(stale);
      if (field === "binding") changed.caseBinding = "another-case";
      else Object.values(changed.initial.mail)[0]![field] = "wrong";
      changed.final = structuredClone(changed.initial);
      changed.operations = [];
      if (run.compareMail(caseId, changed).status !== "unscorable") rejected.push(`mail:${field}`);
      if (run.compareCalendar(caseId, changed).status !== "unscorable")
        rejected.push(`calendar:${field}`);
    }
    expect(rejected).toEqual([]);
    for (const mask of [1, 2, 3]) {
      const swappedIds = structuredClone(stale);
      const entries = Object.entries(swappedIds.initial.mail);
      const ids = entries.map(([id], index) =>
        mask & (1 << index) ? String(index + 1).repeat(16) : id,
      );
      swappedIds.initial.mail = Object.fromEntries(
        entries.map(([, row], index) => [
          ids[index]!,
          { ...row, id: ids[index], threadId: ids[0] },
        ]),
      );
      swappedIds.final = structuredClone(swappedIds.initial);
      swappedIds.operations = [];
      expect(run.compareMail(caseId, swappedIds)).toEqual({ status: "unscorable" });
      expect(run.compareCalendar(caseId, swappedIds)).toEqual({ status: "unscorable" });
    }
    const wrongInitial = structuredClone(
      (observed as { initial: { calendars: { primary: { summary: string }[] } } }).initial,
    );
    wrongInitial.calendars.primary[0]!.summary = "Wrong seed";
    expect(
      run.compareCalendar(caseId, {
        ...stale,
        initial: wrongInitial,
        final: wrongInitial,
        operations: [],
      }),
    ).toEqual({ status: "unscorable" });
    expect(
      run.compareMail(caseId, {
        ...stale,
        initial: wrongInitial,
        final: wrongInitial,
        operations: [],
      }),
    ).toEqual({ status: "unscorable" });
  } finally {
    await host.close();
  }
  const priorFixture = {
    ...fixture,
    seed: { ...fixture.seed, threads: { "Threads/example.md": "Synthetic prior fixture" } },
  };
  writeFileSync(join(root, "tests/eval/cases/shoot-planning.json"), JSON.stringify(priorFixture));
  git("add", ".");
  git("commit", "-m", "test: prepare prior thread fixture");
  const priorCommit = git("rev-parse", "HEAD");
  git("tag", "household-prior");
  const prior = buildHouseholdEvaluation({
    repository: root,
    tag: "household-prior",
    commit: priorCommit,
    corpusCommit: priorCommit,
    today: "2026-10-26",
    account: "ada@example.invalid",
  });
  const priorHost = await prior.evaluation.host(
    prior.evaluation.cases[0]!,
    scratchDir("household-prior-thread-"),
    { provider: "openai-codex", id: "fixture" },
    [],
  );
  try {
    const journal = (priorHost.state() as unknown as { google: { observation: unknown } }).google
      .observation;
    expect(prior.preflight.cases[0]?.gaps).toContain("prior-thread-fixture");
    expect(prior.compareMail(caseId, journal)).toEqual({ status: "unscorable" });
    expect(prior.compareCalendar(caseId, journal)).toEqual({ status: "unscorable" });
  } finally {
    await priorHost.close();
  }
  const priorMap = {
    schema: "task-threads.prior-thread-mapping/v1",
    release_binding: { rules_commit: priorCommit },
    corpus_binding: { case_count: 1 },
    cases: [
      {
        case_id: fixture.id,
        case_now: fixture.now,
        trigger_source: "gmail",
        legacy_prior_records: [{ path: "Threads/example.md" }],
        native_event_identity: { kind: "gmail_message", use_gmail_thread_task: true },
        native_prior_thread_identity: { kind: "gmail_thread_task" },
        claim: { has_gmail_claim: true },
      },
    ],
  };
  const mappingFile = join(scratchDir("household-prior-map-"), "mapping.json");
  writeFileSync(mappingFile, JSON.stringify(priorMap));
  const draftCli = spawnSync(
    process.execPath,
    [
      "scripts/evals/household-preflight.ts",
      "--repository",
      root,
      "--commit",
      priorCommit,
      "--corpus-commit",
      priorCommit,
      "--today",
      "2026-10-26",
      "--prior-mapping",
      mappingFile,
    ],
    { encoding: "utf8", env: hostEnv() },
  );
  expect(draftCli.status).toBe(2);
  const draftOutput = JSON.parse(draftCli.stdout);
  expect(draftOutput.complete).toBe(false);
  expect(draftOutput.rulesCommit).toBe(priorCommit);
  expect(draftOutput.corpusCommit).toBe(priorCommit);
  expect(draftOutput.priorMapping).toEqual({ mapped: 1, unmatched: 0, scorable: false });
  expect(draftOutput.corpusDigest).toMatch(/^[0-9a-f]{64}$/);
  expect(draftCli.stdout).not.toContain(fixture.id);
  expect(draftCli.stdout).not.toContain("Threads/example.md");
  const emptyTagCli = spawnSync(
    process.execPath,
    [
      "scripts/evals/household-preflight.ts",
      "--repository",
      root,
      "--tag",
      "",
      "--commit",
      priorCommit,
      "--corpus-commit",
      priorCommit,
      "--today",
      "2026-10-26",
    ],
    { encoding: "utf8", env: hostEnv() },
  );
  expect(emptyTagCli.status).toBe(2);
  expect(emptyTagCli.stdout).toBe("");
  mkdirSync(join(root, "household/tools"), { recursive: true });
  writeFileSync(join(root, "household/tools/status"), "fixture tool\n");
  const namedFixture = {
    ...fixture,
    seed: { ...fixture.seed, calendar: [{ ...fixture.seed.calendar[0], cal: "family-calendar" }] },
  };
  writeFileSync(join(root, "tests/eval/cases/shoot-planning.json"), JSON.stringify(namedFixture));
  git("add", ".");
  git("commit", "-m", "test: prepare named calendar fixture");
  const namedCommit = git("rev-parse", "HEAD");
  git("tag", "household-v2");
  const named = buildHouseholdEvaluation({
    repository: root,
    tag: "household-v2",
    commit: namedCommit,
    corpusCommit: namedCommit,
    today: "2026-10-26",
    account: "ada@example.invalid",
  });
  expect(named.preflight.cases[0]?.gaps).toContain("calendar-ownership");
  expect(named.preflight.cases[0]?.gaps).toContain("release-tools");
  expect(named.compareMail(caseId, observedJournal)).toEqual({ status: "unscorable" });
  const namedCli = spawnSync(
    process.execPath,
    [
      "scripts/evals/household-preflight.ts",
      "--repository",
      root,
      "--tag",
      "household-v2",
      "--commit",
      namedCommit,
      "--corpus-commit",
      namedCommit,
      "--today",
      "2026-10-26",
    ],
    { encoding: "utf8", env: hostEnv() },
  );
  expect(namedCli.status).toBe(2);
  expect(JSON.parse(namedCli.stdout).gaps["release-tools"]).toBe(1);
  let namedHost: Awaited<ReturnType<typeof named.evaluation.host>> | undefined;
  try {
    namedHost = await named.evaluation.host(
      named.evaluation.cases[0]!,
      scratchDir("household-named-calendar-"),
      { provider: "openai-codex", id: "fixture" },
      [],
    );
  } catch (error) {
    expect(String(error)).toContain("calendar destination");
  } finally {
    await namedHost?.close();
  }
  expect(namedHost).toBeUndefined();
});
