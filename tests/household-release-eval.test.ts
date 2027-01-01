import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { readHouseholdRelease } from "../scripts/evals/householdRelease";
import { SHOOT_EVENT } from "./helpers/calendarStandIn";
import { scratchDir } from "./helpers/scratchDirs";

it("binds household rules to the named tag and keeps the corpus at its own commit", () => {
  const root = scratchDir("household-release-");
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null", "-C", root, ...args],
      { encoding: "utf8" },
    ).trim();
  git("init");
  mkdirSync(join(root, "household/tools"), { recursive: true });
  writeFileSync(join(root, "household/tools/status"), "fixture tool\n");
  mkdirSync(join(root, "tests/eval/cases"), { recursive: true });
  mkdirSync(join(root, "tests/eval/vault"), { recursive: true });
  const fixture = {
    id: "shoot-planning",
    event: SHOOT_EVENT,
    label: { needs: 2 },
    expect: { tell: true },
  };
  writeFileSync(join(root, "tests/eval/cases/shoot-planning.json"), JSON.stringify(fixture));
  writeFileSync(join(root, "tests/eval/weights.json"), JSON.stringify({ must_missed: 200 }));
  writeFileSync(join(root, "tests/eval/vault/studio.md"), SHOOT_EVENT.description);
  writeFileSync(
    join(root, "household/AGENTS.md"),
    "Review the studio calendar before changing it.\n",
  );
  git("add", ".");
  git("commit", "-m", "test: prepare evaluation release");
  const corpus = git("rev-parse", "HEAD");
  writeFileSync(join(root, "household/AGENTS.md"), "Ask before changing the studio calendar.\n");
  git("add", "household/AGENTS.md");
  git("commit", "-m", "test: prepare revised rules");
  const release = git("rev-parse", "HEAD");
  git("tag", "household-v1");

  const input = readHouseholdRelease(root, "household-v1", release, corpus);
  expect(input.rules).toBe("Ask before changing the studio calendar.\n");
  expect(input.tools).toEqual(["household/tools/status"]);
  expect(input.cases).toEqual([fixture]);
  expect(input.vault["studio.md"]).toBe(SHOOT_EVENT.description);
  expect(() => readHouseholdRelease(root, "household-v1", corpus, corpus)).toThrow("does not name");
  expect(() => readHouseholdRelease(root, "", release, corpus)).toThrow("release tag");
});
