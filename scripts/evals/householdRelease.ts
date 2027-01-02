import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { hostEnv } from "../../src/core/hostEnv.ts";

const COMMIT = /^[0-9a-f]{40}$/;
const TAG = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const MAX_FILE = 1024 * 1024;

type TreeEntry = { mode: string; path: string };

function git(repository: string, args: string[], maxBuffer = MAX_FILE): string {
  try {
    return execFileSync("git", ["-C", repository, ...args], {
      encoding: "utf8",
      env: hostEnv(),
      maxBuffer,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw new Error("Could not read the named evaluation release or corpus");
  }
}

function tree(repository: string, commit: string, path: string): TreeEntry[] {
  return git(repository, ["ls-tree", "-rz", "--full-tree", commit, "--", path])
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const match = /^(\d{6}) blob [0-9a-f]{40}\t(.+)$/.exec(line);
      if (!match || !["100644", "100755"].includes(match[1]!))
        throw new Error("Evaluation input must be regular files");
      return { mode: match[1]!, path: match[2]! };
    });
}

function file(repository: string, commit: string, path: string): string {
  return git(repository, ["show", `${commit}:${path}`]);
}

function jsonFile(repository: string, commit: string, path: string): unknown {
  const contents = file(repository, commit, path);
  try {
    return JSON.parse(contents) as unknown;
  } catch {
    throw new Error("Evaluation input is not valid JSON");
  }
}

export function readHouseholdDraft(repository: string, commit: string, corpusCommit: string) {
  if (!COMMIT.test(commit) || !COMMIT.test(corpusCommit))
    throw new Error("Name full rules and corpus commit IDs");
  git(repository, ["cat-file", "-e", `${commit}^{commit}`]);
  git(repository, ["cat-file", "-e", `${corpusCommit}^{commit}`]);
  const corpusFiles = tree(repository, corpusCommit, "tests/eval").sort((a, b) =>
    Buffer.compare(Buffer.from(a.path, "utf8"), Buffer.from(b.path, "utf8")),
  );
  const digest = createHash("sha256");
  for (const entry of corpusFiles) {
    let bytes: Buffer;
    try {
      bytes = execFileSync("git", ["-C", repository, "show", `${corpusCommit}:${entry.path}`], {
        env: hostEnv(), maxBuffer: MAX_FILE, stdio: ["ignore", "pipe", "pipe"],
      });
    } catch {
      throw new Error("Could not read the named evaluation release or corpus");
    }
    const name = Buffer.from(entry.path, "utf8");
    const lengths = Buffer.alloc(8);
    lengths.writeUInt32BE(name.length, 0);
    lengths.writeUInt32BE(bytes.length, 4);
    digest.update(lengths).update(name).update(bytes);
  }
  const rules = tree(repository, commit, "household/AGENTS.md");
  if (rules.length !== 1 || rules[0]!.path !== "household/AGENTS.md")
    throw new Error("The rules commit has no regular household rules file");
  const tools = tree(repository, commit, "household/tools");
  if (tools.some(({ path }) => !path.startsWith("household/tools/")))
    throw new Error("The tagged tools must be regular files in the tools directory");
  const cases = tree(repository, corpusCommit, "tests/eval/cases");
  if (
    cases.length === 0 ||
    cases.some(({ path }) => !/^tests\/eval\/cases\/[a-z0-9][a-z0-9-]*\.json$/.test(path))
  )
    throw new Error("The corpus must contain labelled case files");
  const vault = tree(repository, corpusCommit, "tests/eval/vault");
  const weights = tree(repository, corpusCommit, "tests/eval/weights.json");
  if (weights.length !== 1 || weights[0]!.path !== "tests/eval/weights.json")
    throw new Error("The corpus has no regular weights file");
  return {
    commit,
    corpusCommit,
    corpusDigest: digest.digest("hex"),
    rules: file(repository, commit, rules[0]!.path),
    tools: tools.map(({ path }) => path),
    cases: cases.map(({ path }) => jsonFile(repository, corpusCommit, path)),
    vault: Object.fromEntries(
      vault.map(({ path }) => [
        path.slice("tests/eval/vault/".length),
        file(repository, corpusCommit, path),
      ]),
    ),
    weights: jsonFile(repository, corpusCommit, weights[0]!.path),
  };
}

export function readHouseholdRelease(
  repository: string,
  tag: string,
  commit: string,
  corpusCommit: string,
) {
  if (!COMMIT.test(commit) || !COMMIT.test(corpusCommit) || !TAG.test(tag))
    throw new Error("Name a release tag and full release and corpus commit IDs");
  git(repository, ["check-ref-format", `refs/tags/${tag}`]);
  const actual = git(repository, ["rev-parse", "--verify", `refs/tags/${tag}^{commit}`]).trim();
  if (actual !== commit) throw new Error("The release tag does not name the evaluated commit");
  return { tag, ...readHouseholdDraft(repository, commit, corpusCommit) };
}
