import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { openModuleRunner, REPO_ROOT } from "../moduleRunner.ts";

const { values } = parseArgs({
  options: {
    repository: { type: "string" },
    tag: { type: "string" },
    commit: { type: "string" },
    "corpus-commit": { type: "string" },
    "prior-mapping": { type: "string" },
    today: { type: "string" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "Check household evaluation coverage without a model call or receipt.\n--repository DIR [--tag TAG] --commit FULL_COMMIT --corpus-commit FULL_COMMIT --today YYYY-MM-DD [--prior-mapping FILE]\nOnly aggregate diagnostics and the draft digest are printed; incomplete coverage exits with status 2.",
  );
} else {
  const runner = await openModuleRunner();
  try {
    if (
      !values.repository ||
      !values.commit ||
      !values["corpus-commit"] ||
      !values.today
    )
      throw new Error("Missing input");
    const { readHouseholdDraft, readHouseholdRelease } = await runner.import<typeof import("./householdRelease.ts")>(
      join(REPO_ROOT, "scripts/evals/householdRelease.ts"),
    );
    const { prepareHouseholdCases } = await runner.import<typeof import("./householdCases.ts")>(
      join(REPO_ROOT, "scripts/evals/householdCases.ts"),
    );
    const { householdPreflight } = await runner.import<typeof import("./householdPreflight.ts")>(
      join(REPO_ROOT, "scripts/evals/householdPreflight.ts"),
    );
    const input = values.tag !== undefined
      ? readHouseholdRelease(values.repository, values.tag, values.commit, values["corpus-commit"])
      : readHouseholdDraft(values.repository, values.commit, values["corpus-commit"]);
    let priorMapping: { mapped: number; unmatched: number; scorable: false } | undefined;
    if (values["prior-mapping"]) {
      const path = values["prior-mapping"];
      if (statSync(path).size > 1024 * 1024) throw new Error("Invalid mapping");
      const mapping: unknown = JSON.parse(readFileSync(path, "utf8"));
      const { inspectPriorMapping } = await runner.import<typeof import("./householdPriorMapping.ts")>(
        join(REPO_ROOT, "scripts/evals/householdPriorMapping.ts"),
      );
      const { mapped, unmatched, scorable } = inspectPriorMapping(
        mapping, input.cases, input.commit, input.corpusDigest,
      );
      priorMapping = { mapped, unmatched, scorable };
    }
    const result = householdPreflight(prepareHouseholdCases(input.cases, values.today), {
      releaseTools: input.tools.length > 0,
    });
    const gaps: Record<string, number> = {};
    for (const row of result.cases) for (const gap of row.gaps) gaps[gap] = (gaps[gap] ?? 0) + 1;
    console.log(
      JSON.stringify({
        complete: result.complete,
        cases: result.cases.length,
        unscorable: result.cases.length,
        gaps,
        modelCalls: 0,
        receiptCreated: false,
        ...(values.tag === undefined ? { rulesCommit: input.commit, corpusCommit: input.corpusCommit, corpusDigest: input.corpusDigest } : {}),
        ...(priorMapping ? { priorMapping } : {}),
      }),
    );
    process.exitCode = 2;
  } catch {
    console.error(
      "Household preflight could not verify its inputs; no model ran and no receipt was created.",
    );
    process.exitCode = 2;
  } finally {
    await runner.close();
  }
}
