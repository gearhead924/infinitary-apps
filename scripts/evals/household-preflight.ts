import { join } from "node:path";
import { parseArgs } from "node:util";
import { openModuleRunner, REPO_ROOT } from "../moduleRunner.ts";

const { values } = parseArgs({
  options: {
    repository: { type: "string" },
    tag: { type: "string" },
    commit: { type: "string" },
    "corpus-commit": { type: "string" },
    today: { type: "string" },
    help: { type: "boolean" },
  },
});
if (values.help) {
  console.log(
    "Check household evaluation coverage without a model call or receipt.\n--repository DIR --tag TAG --commit FULL_COMMIT --corpus-commit FULL_COMMIT --today YYYY-MM-DD\nOnly aggregate gaps are printed; incomplete coverage exits with status 2.",
  );
} else {
  const runner = await openModuleRunner();
  try {
    if (
      !values.repository ||
      !values.tag ||
      !values.commit ||
      !values["corpus-commit"] ||
      !values.today
    )
      throw new Error("Missing input");
    const { readHouseholdRelease } = await runner.import<typeof import("./householdRelease.ts")>(
      join(REPO_ROOT, "scripts/evals/householdRelease.ts"),
    );
    const { prepareHouseholdCases } = await runner.import<typeof import("./householdCases.ts")>(
      join(REPO_ROOT, "scripts/evals/householdCases.ts"),
    );
    const { householdPreflight } = await runner.import<typeof import("./householdPreflight.ts")>(
      join(REPO_ROOT, "scripts/evals/householdPreflight.ts"),
    );
    const input = readHouseholdRelease(
      values.repository,
      values.tag,
      values.commit,
      values["corpus-commit"],
    );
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
