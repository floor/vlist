#!/usr/bin/env bun
/**
 * vlist release script
 *
 * Usage: bun run release [patch|minor|major|<version>] [--from main|v2] [--dry-run] [--tag] [--at <full oid>] [--signature <line>] [--wait]
 *
 * What it does:
 *   1. Resolves the source branch from the version being released
 *      (`main` for 3.x, `v2` for 2.x) and verifies a clean working tree
 *   2. Creates a release branch `chore/release-X.Y.Z` cut from the source branch
 *   3. Bumps the version in package.json (patch by default). A prerelease is
 *      never bumped: its stable release is named explicitly, so a bare
 *      `bun run release` on `main` cannot cut 3.0.0 by accident
 *   4. Updates the version badge in README.md
 *   5. Rolls release notes and compare links into a dated changelog section
 *   6. Commits `chore(release): vX.Y.Z` and pushes the release branch (never source directly).
 *      --signature <line> appends that line as the commit's last paragraph and as the last
 *      line of each release PR body
 *   7. Creates a PR chore/release-X.Y.Z → <source> and exits, printing the next step to run
 *      after the operator's pinned merge (`--tag` for main; for 2.x, another `--from v2` run).
 *      It does not poll for the merge; --wait keeps the poll through the merge and checks
 *   8. For 2.x only, promotes v2 → main through a second pinned PR, opened by the next run
 *      (or by the same run with --wait), which again exits after opening it
 *   9. On the run after the main merge (or with --wait), verifies merge commit, package.json,
 *      and passing check runs on main
 *  10. Stops before the tag by default; with explicit --tag, creates an annotated tag and pushes.
 *      Refuses when origin/main has first-parent commits after the release merge, and lists them.
 *      --at <full oid> tags that commit when it is on that line and descends from the release
 *      merge. Once main has moved, that commit has to be one of the later ones, not the merge.
 *      Its package.json is still X.Y.Z, and its own check runs are the gate. A remote tag is
 *      verified against --at. origin/main is fetched into its remote-tracking ref again
 *      immediately before the tag is created or pushed.
 */

import { execSync } from "node:child_process";

// =============================================================================
// Constants & Types
// =============================================================================

export const READ_COMMAND_TIMEOUT_MS = 15000;

/** `bun run size` builds every scenario; allow a cold build on a loaded machine. */
export const SIZE_MEASURE_TIMEOUT_MS = 300000;
export const PR_QUERY_LIMIT = 30;
export const MAIN_CHECK_WAIT_TIMEOUT_MS = 600_000;
export const MAIN_CHECK_POLL_INTERVAL_MS = 10_000;

/**
 * Required check runs defined in .github/workflows/ci.yml:
 * - "Test & Build" (.github/workflows/ci.yml:15)
 * - "Browser suites" (.github/workflows/ci.yml:99)
 */
export const REQUIRED_CHECK_NAMES = ["Test & Build", "Browser suites"] as const;

/** SemVer increment, matching `npm version`. */
export type BumpType = "patch" | "minor" | "major";

/**
 * Integration branch from which a release branch is cut.
 * `main` is the 3.x line; `v2` is frozen 2.x maintenance.
 */
export type ReleaseBranch = "main" | "v2";

export type ReleaseArgs =
  | { readonly kind: "bump"; readonly bumpType: BumpType; readonly from: ReleaseBranch | null; readonly dryRun?: boolean | undefined; readonly tag?: boolean | undefined; readonly at?: string | undefined; readonly signature?: string | undefined; readonly wait?: boolean | undefined }
  | { readonly kind: "exact"; readonly version: string; readonly from: ReleaseBranch | null; readonly dryRun?: boolean | undefined; readonly tag?: boolean | undefined; readonly at?: string | undefined; readonly signature?: string | undefined; readonly wait?: boolean | undefined };

export type ReleaseState =
  | "create-source-pr"
  | "await-source-pr"
  | "create-main-pr"
  | "await-main-pr"
  | "tag-release"
  | "push-local-tag"
  | "already-tagged";

export interface PrInfo {
  readonly number: number;
  readonly title: string;
  readonly state: "OPEN" | "MERGED" | "CLOSED";
  readonly headRefName: string;
  readonly baseRefName: string;
  readonly headRefOid: string;
  readonly mergedAt?: string | null | undefined;
  readonly mergeCommitOid?: string | null | undefined;
  readonly packageVersion?: string | null | undefined;
}

export interface CheckRunInfo {
  readonly name: string;
  readonly status: "queued" | "in_progress" | "completed" | string;
  readonly conclusion: "success" | "failure" | "neutral" | "cancelled" | "timed_out" | "action_required" | "skipped" | string | null;
  readonly app?: { readonly slug?: string | undefined; readonly name?: string | undefined } | null | undefined;
}

/** One commit on origin/main's first-parent line, after the release merge. */
export interface MainLineCommit {
  readonly oid: string;
  readonly subject: string;
}

export interface ReleaseContext {
  readonly currentVersion: string;
  readonly targetVersion: string;
  readonly remoteTagSha: string | null;
  readonly localTagSha: string | null;
  readonly tag?: boolean | undefined;
  readonly sourceBranch?: ReleaseBranch | undefined;
  readonly currentBranch?: string | undefined;
  readonly sourcePr?: PrInfo | null | undefined;
  readonly mainPr?: PrInfo | null | undefined;
  readonly blockingPr?: PrInfo | null | undefined;
  readonly remoteBranchExists?: boolean | undefined;
  readonly isMergeCommitAncestor?: boolean | undefined;
  readonly packageVersionAtMergeSha?: string | null | undefined;
  readonly checkRuns?: readonly CheckRunInfo[] | undefined;
  /** Parents of the main pull request's merge commit; null/absent means unreadable. */
  readonly mainPrMergeParents?: readonly string[] | null | undefined;
  /** Parents of the source pull request's merge commit; null/absent means unreadable. */
  readonly sourcePrMergeParents?: readonly string[] | null | undefined;
  readonly originSourceVersion?: string | null | undefined;
  readonly releaseBranchCommitVersion?: string | null | undefined;
  readonly isReleaseBranchPushed?: boolean | undefined;
  /** First-parent commits on origin/main strictly after the release merge. Empty means main has not moved. */
  readonly commitsAfterMerge?: readonly MainLineCommit[] | undefined;
  /** `--at` commit to tag instead of the release merge. */
  readonly tagAt?: string | null | undefined;
  readonly tagAtOnFirstParent?: boolean | undefined;
  readonly tagAtDescendsFromMerge?: boolean | undefined;
  readonly packageVersionAtTagAt?: string | null | undefined;
  readonly tagAtCheckRuns?: readonly CheckRunInfo[] | undefined;
}

export interface PlanOptions {
  readonly targetVersion: string;
  readonly sourceBranch: ReleaseBranch;
  readonly currentBranch?: string | undefined;
  readonly state: ReleaseState;
  readonly tag?: boolean | undefined;
  readonly sourcePr?: PrInfo | null | undefined;
  readonly mainPr?: PrInfo | null | undefined;
  readonly verifiedSha?: string | null | undefined;
  readonly remoteTagSha?: string | null | undefined;
  readonly localTagSha?: string | null | undefined;
  readonly isReleaseBranchPushed?: boolean | undefined;
  readonly sourcePrNumber?: number | undefined;
  readonly mainPrNumber?: number | undefined;
  /** Commit `--at` names. The tag command uses it instead of the release merge. */
  readonly tagAt?: string | null | undefined;
  /** One trailer line for the release commit and the release PR body. */
  readonly signature?: string | undefined;
  /** Poll until the release PR merges. Absent means stop after the PR opens. */
  readonly wait?: boolean | undefined;
}

export interface ReleaseStep {
  readonly description: string;
  readonly command?: string;
}

export interface ParsedVersion {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: string | null;
}

export const BUMP_TYPES: readonly BumpType[] = ["patch", "minor", "major"];
export const RELEASE_BRANCHES: readonly ReleaseBranch[] = ["main", "v2"];

export const USAGE = "Usage: bun run release [patch|minor|major|<version>] [--from main|v2] [--dry-run] [--tag] [--at <full oid>] [--signature <line>] [--wait]";

/** Shell-quote one argument. The release commands are one shell string. */
const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/**
 * The command the operator runs after the pinned merge. A PR into main is
 * followed by the tag. A 2.x PR into v2 is followed by another release run,
 * which opens the v2-to-main PR.
 */
export const releaseNextStep = (
  version: string,
  source: ReleaseBranch,
  openedIntoMain: boolean,
  signature?: string,
): string => {
  if (openedIntoMain) return `bun run release ${version} --tag`;
  const again = `bun run release ${version} --from ${source}`;
  if (signature === undefined) return again;
  // The operator pastes this into a shell; double quotes would expand $, ` and \.
  return `${again} --signature ${shellQuote(signature)}`;
};

const nextStepAfterMerge = (
  version: string,
  source: ReleaseBranch,
  openedIntoMain: boolean,
  signature?: string,
): ReleaseStep => ({
  description: `Next step, after the operator's pinned merge: ${releaseNextStep(version, source, openedIntoMain, signature)}`,
});

/**
 * The release commit. Without a signature the command is the subject alone.
 * With one, a second `-m` is the trailer paragraph, so the subject stays put.
 */
export const releaseCommitCommand = (version: string, signature?: string): string => {
  const subject = `chore(release): v${version}`;
  if (signature === undefined) return `git commit -m "${subject}"`;
  return `git commit -m ${shellQuote(subject)} -m ${shellQuote(signature)}`;
};

/** The release PR body. The signature, when present, is its last line. */
export const releaseSourcePrCommand = (
  sourceBranch: string,
  head: string,
  version: string,
  signature?: string,
): string => {
  const title = `chore(release): v${version}`;
  const body = signature === undefined
    ? `Release commit for v${version}.`
    : `Release commit for v${version}.\n${signature}`;
  if (signature === undefined) {
    return `gh pr create --base ${sourceBranch} --head ${head} --title "${title}" --body "${body}"`;
  }
  return `gh pr create --base ${sourceBranch} --head ${head} --title ${shellQuote(title)} --body ${shellQuote(body)}`;
};

/** The v2-to-main promotion. It opens a pull request of the existing tip and does not commit. */
export const releaseMainPrCommand = (head: string, version: string, signature?: string): string => {
  const title = `chore(release): v${version}`;
  const body = signature === undefined
    ? `Version bump to v${version}.`
    : `Version bump to v${version}.\n${signature}`;
  if (signature === undefined) {
    return `gh pr create --base main --head ${head} --title "${title}" --body "${body}"`;
  }
  return `gh pr create --base main --head ${head} --title ${shellQuote(title)} --body ${shellQuote(body)}`;
};

/**
 * Fetch main into its remote-tracking ref. A bare `git fetch origin main` only
 * updates FETCH_HEAD when origin's fetch refspec does not include main, and the
 * tag decision would then read a stale `origin/main`.
 */
export const FETCH_ORIGIN_MAIN = "git fetch origin +refs/heads/main:refs/remotes/origin/main";

const FULL_OID_RE = /^[0-9a-f]{40}$/;

const VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

// =============================================================================
// Helpers & Command Execution
// =============================================================================

/** Prefer stderr from a failed command; fall back to the Error message. */
export const execErrorMessage = (err: unknown): string => {
  if (typeof err === "object" && err !== null && "stderr" in err) {
    const stderr = (err as { stderr: unknown }).stderr;
    if (typeof stderr === "string" && stderr.trim()) return stderr.trim();
    if (stderr instanceof Uint8Array) {
      const text = new TextDecoder().decode(stderr).trim();
      if (text) return text;
    }
  }
  return err instanceof Error ? err.message : String(err);
};

export const execCommand = (
  cmd: string,
  opts: { silent?: boolean; timeout?: number; trim?: boolean } = {},
): string => {
  const timeout = opts.timeout ?? READ_COMMAND_TIMEOUT_MS;
  try {
    const text = execSync(cmd, {
      encoding: "utf8",
      stdio: opts.silent ? ["pipe", "pipe", "pipe"] : ["inherit", "pipe", "inherit"],
      timeout,
    });
    // File reads opt out. Everything else still trims, so a branch name or a
    // sha does not keep the newline git prints after it.
    return opts.trim === false ? text : text.trim();
  } catch (err: unknown) {
    const msg = execErrorMessage(err);
    throw new Error(`Command failed [timeout ${timeout}ms] (${cmd}): ${msg}`);
  }
};

const run = execCommand;

const log = (msg: string): void => console.log(`\n${msg}`);
const step = (n: number, msg: string): void => console.log(`\n[${n}] ${msg}`);
const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const isBumpType = (s: string): s is BumpType =>
  (BUMP_TYPES as readonly string[]).includes(s);

const isReleaseBranch = (s: string): s is ReleaseBranch =>
  (RELEASE_BRANCHES as readonly string[]).includes(s);

// =============================================================================
// Pure Helpers
// =============================================================================

export const parseVersion = (version: string): ParsedVersion => {
  const match = VERSION_RE.exec(version);
  if (!match) throw new Error(`Invalid version '${version}'`);
  const [, major, minor, patch, prerelease] = match;
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    prerelease: prerelease ?? null,
  };
};

export const bumpVersion = (version: string, part: BumpType): string => {
  const parsed = parseVersion(version);
  if (parsed.prerelease !== null) {
    throw new Error(
      `v${version} is a prerelease; name the stable release explicitly: bun run release ${parsed.major}.${parsed.minor}.${parsed.patch}`,
    );
  }
  switch (part) {
    case "patch":
      return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
    case "minor":
      return `${parsed.major}.${parsed.minor + 1}.0`;
    case "major":
      return `${parsed.major + 1}.0.0`;
  }
};

export const sourceBranchFor = (version: string): ReleaseBranch =>
  parseVersion(version).major >= 3 ? "main" : "v2";

export const resolveSourceBranch = (
  version: string,
  fromFlag: ReleaseBranch | null,
): ReleaseBranch => {
  const derived = sourceBranchFor(version);
  if (fromFlag && fromFlag !== derived) {
    throw new Error(`v${version} releases from '${derived}', not '${fromFlag}'`);
  }
  return derived;
};

export const assertStableRelease = (version: string): void => {
  if (parseVersion(version).prerelease !== null) {
    throw new Error("bun run release cuts a stable version; prereleases are tagged by hand");
  }
};

export const currentBranchLabel = (branch: string): string => branch || "detached HEAD";

export const assertCurrentBranch = (
  current: string,
  expected: ReleaseBranch,
  version: string,
): void => {
  // A main release starts a new branch from origin/main, never from the caller's feature work.
  if (expected === "main") return;
  const releaseBranch = releaseBranchFor(version);
  if (current !== expected && current !== releaseBranch) {
    throw new Error(
      `Must be on ${expected} to release v${version} (currently on '${currentBranchLabel(current)}')`,
    );
  }
};

// =============================================================================
// Merge Pinning
// =============================================================================

/**
 * A `--merge` merge commit has exactly two parents: the base branch tip, then the
 * pull request head. A squash has one; a head re-tipped after the push makes the
 * second parent some other commit. Both leave the tag certifying a commit the run
 * never made, so the release refuses them.
 */
export const MERGE_PARENT_COUNT = 2;

/** The merge a human (or the operator) must run: merge commits only, pinned to the head. */
export const pinMergeCommand = (prNumber: number, headRefOid: string): string =>
  `gh pr merge ${prNumber} --merge --match-head-commit ${headRefOid}`;

export interface MergePinFacts {
  readonly prNumber: number;
  readonly description: string;
  readonly headRefOid: string;
  /** The merged pull request's merge commit; null when GitHub recorded none. */
  readonly mergeCommitOid: string | null | undefined;
  /** Parents of the merge commit, or null/undefined when they could not be read. */
  readonly parents: readonly string[] | null | undefined;
  /** The commit this run pushed to the pull request's head branch, when it pushed one. */
  readonly pushedHead?: string | null | undefined;
}

/**
 * Refuse to certify a release from anything but a merge commit whose second parent is
 * the head the run stands behind. Throws with both shas in the message.
 */
export const assertPinnedMerge = (facts: MergePinFacts): void => {
  const { prNumber, description, headRefOid, mergeCommitOid, parents, pushedHead } = facts;
  const where = `PR #${prNumber} (${description})`;
  const pin = pinMergeCommand(prNumber, headRefOid);

  if (!mergeCommitOid) {
    throw new Error(
      `${where} is merged but GitHub recorded no merge commit; cannot verify it was merged as a merge commit of ${headRefOid}. Merge it pinned: ${pin}`,
    );
  }
  if (parents === null || parents === undefined) {
    throw new Error(
      `Cannot verify ${where}: the parents of merge commit ${mergeCommitOid} could not be read (tried 'git show -s --format=%P ${mergeCommitOid}' and the GitHub API). Fetch the commit and retry — an unverified merge is not certified. Merge it pinned: ${pin}`,
    );
  }
  if (pushedHead && headRefOid !== pushedHead) {
    throw new Error(
      `${where} merged a different commit than this run pushed: the pull request head is ${headRefOid}, but this run pushed ${pushedHead}. Merge it pinned: ${pin}`,
    );
  }
  if (parents.length !== MERGE_PARENT_COUNT) {
    throw new Error(
      `${where} was not merged as a merge commit: ${mergeCommitOid} has ${parents.length} parent(s). Merge commits only — a squash collapses the release commit out of history. Merge it pinned: ${pin}`,
    );
  }
  const mergedHead = parents[parents.length - 1];
  if (mergedHead !== headRefOid) {
    throw new Error(
      `${where} merged a head that moved: merge commit ${mergeCommitOid}'s second parent is ${mergedHead}, but the pull request head is ${headRefOid}. Merge it pinned: ${pin}`,
    );
  }
};

/** The line a wait step prints, so the merge is pinned by hand the same way. */
export const pinMergeInstruction = (prNumber: number, headRefOid: string): string =>
  `Merge it pinned to the head this run verified:\n  ${pinMergeCommand(prNumber, headRefOid)}`;

/** The timeout message: the same pinned command, plus the step to run once it lands. */
export const pinMergeTimeoutMessage = (
  prNumber: number,
  description: string,
  targetVersion: string,
  headRefOid: string,
): string =>
  `Timed out waiting for PR #${prNumber} (${description}) to merge. Merge it pinned to the verified head, then run:\n  ${pinMergeCommand(prNumber, headRefOid)}\n  bun run release ${targetVersion} --tag`;

export const releaseBranchFor = (version: string): string => `chore/release-${version}`;

export const compareVersions = (a: string, b: string): number => {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease === null && pb.prerelease === null) return 0;
  if (pa.prerelease === null) return 1;
  if (pb.prerelease === null) return -1;
  return 0;
};

export const resolveNewVersion = (
  current: string,
  args: ReleaseArgs,
  opts: { allowSame?: boolean; isCurrentUntagged?: boolean } = {},
): string => {
  if (args.kind === "exact") {
    assertStableRelease(args.version);
    const comparison = compareVersions(args.version, current);
    if (comparison === 0 && opts.allowSame) {
      return args.version;
    }
    if (comparison <= 0) {
      throw new Error(`v${args.version} is not above the current v${current}`);
    }
    return args.version;
  }

  if (opts.isCurrentUntagged) {
    return current;
  }

  const next = bumpVersion(current, args.bumpType);
  assertStableRelease(next);
  if (compareVersions(next, current) <= 0) {
    throw new Error(`v${next} is not above the current v${current}`);
  }
  return next;
};

// =============================================================================
// Fail-Closed Verifications & PR Identification
// =============================================================================

export const selectPullRequest = (
  candidates: readonly PrInfo[],
  head: string,
  base: string,
  targetVersion: string,
): PrInfo | null => {
  const filtered = candidates.filter(
    (pr) => pr.headRefName === head && pr.baseRefName === base,
  );

  for (const pr of filtered) {
    if (!pr.headRefOid) {
      throw new Error(
        `Pull request #${pr.number} (${head} → ${base}) returned no headRefOid from GitHub`,
      );
    }
    if (pr.packageVersion === null || pr.packageVersion === undefined) {
      throw new Error(
        `Could not determine package.json version for pull request #${pr.number} (${head} → ${base}) at commit ${pr.headRefOid}`,
      );
    }
  }

  const matching = filtered.filter(
    (pr) => pr.packageVersion === targetVersion,
  );

  const closedUnmerged = matching.find(
    (pr) => pr.state === "CLOSED" && !pr.mergedAt,
  );
  if (closedUnmerged) {
    throw new Error(
      `Pull request #${closedUnmerged.number} (${head} → ${base}) was closed without merging`,
    );
  }

  if (matching.length > 1) {
    const numbers = matching.map((pr) => `#${pr.number}`).join(", ");
    throw new Error(
      `Multiple matching pull requests found for ${head} → ${base}: ${numbers}`,
    );
  }

  return matching[0] ?? null;
};

export const detectBlockingPr = (
  candidates: readonly PrInfo[],
  sourceBranch: ReleaseBranch,
  targetVersion: string,
): PrInfo | null => {
  return (
    candidates.find(
      (pr) =>
        (sourceBranch === "main" ? pr.headRefName.startsWith("chore/release-") : pr.headRefName === sourceBranch) &&
        pr.baseRefName === "main" &&
        pr.state === "OPEN" &&
        pr.packageVersion !== null &&
        pr.packageVersion !== undefined &&
        pr.packageVersion !== targetVersion,
    ) ?? null
  );
};

export const verifyCheckRuns = (
  checkRuns: readonly CheckRunInfo[],
  commitSha: string,
): { formattedEvidence: string } => {
  if (checkRuns.length === 0) {
    throw new Error(
      `Precondition failed: commit ${commitSha} has 0 check runs (required: ${REQUIRED_CHECK_NAMES.join(", ")})`,
    );
  }

  const uncompletedOrUnsuccessful = checkRuns.filter(
    (run) => run.status !== "completed" || run.conclusion !== "success",
  );

  const runsSummary = checkRuns
    .map((r) => `${r.name} (${r.status}${r.conclusion ? `/${r.conclusion}` : ""})`)
    .join(", ");

  if (uncompletedOrUnsuccessful.length > 0) {
    const list = uncompletedOrUnsuccessful
      .map((r) => `${r.name}: ${r.status} (${r.conclusion ?? "none"})`)
      .join("; ");
    throw new Error(
      `Precondition failed: commit ${commitSha} has non-successful check runs: [${list}] (all runs: [${runsSummary}])`,
    );
  }

  // A check run without app identity is unreadable evidence: stop
  const missingApp = checkRuns.filter((r) => !r.app || !r.app.slug);
  if (missingApp.length > 0) {
    const list = missingApp.map((r) => r.name).join(", ");
    throw new Error(
      `Precondition failed: commit ${commitSha} has check runs without app identity: [${list}]`,
    );
  }

  const successfulGhActionsNames = new Set(
    checkRuns
      .filter((r) => {
        const isGhActions = r.app?.slug === "github-actions";
        return isGhActions && r.status === "completed" && r.conclusion === "success";
      })
      .map((r) => r.name),
  );

  const missingRequired = REQUIRED_CHECK_NAMES.filter(
    (req) => !successfulGhActionsNames.has(req),
  );

  if (missingRequired.length > 0) {
    throw new Error(
      `Precondition failed: commit ${commitSha} is missing required successful GitHub Actions check runs: [${missingRequired.join(
        ", ",
      )}] (found runs: [${runsSummary}])`,
    );
  }

  const formattedEvidence = checkRuns
    .map((r) => `${r.name} (${r.conclusion})`)
    .join(", ");

  return { formattedEvidence };
};

// =============================================================================
// Release State Detection & Planning
// =============================================================================

/**
 * Commit to tag. The release merge is that commit only while it is still
 * origin/main's first-parent tip. Later commits on that line are fixes the
 * release would otherwise ship without, so tagging the merge is refused
 * until `--at` names one that still carries this version and green checks.
 */
export const resolveTagTarget = (mergeSha: string, ctx: ReleaseContext): string => {
  const tagAt = ctx.tagAt ?? null;
  const later = ctx.commitsAfterMerge ?? [];
  if (tagAt === null) {
    if (later.length === 0) return mergeSha;
    const listed = later.map((commit) => `${commit.oid} ${commit.subject}`).join("\n");
    throw new Error(
      `Cannot tag v${ctx.targetVersion} at release merge ${mergeSha}: origin/main has first-parent commits after it. Tag one of them with --at <full oid>:\n${listed}`,
    );
  }
  if (!FULL_OID_RE.test(tagAt)) {
    throw new Error(`Cannot tag v${ctx.targetVersion}: --at ${tagAt} is not a full oid`);
  }
  if (ctx.tagAtOnFirstParent !== true) {
    throw new Error(
      `Cannot tag v${ctx.targetVersion}: --at ${tagAt} is not on origin/main's first-parent line`,
    );
  }
  if (ctx.tagAtDescendsFromMerge !== true) {
    throw new Error(
      `Cannot tag v${ctx.targetVersion}: --at ${tagAt} does not descend from release merge ${mergeSha}`,
    );
  }
  if (later.length > 0 && tagAt === mergeSha) {
    throw new Error(
      `Cannot tag v${ctx.targetVersion}: --at ${tagAt} is the release merge, and origin/main has first-parent commits after it`,
    );
  }
  if (ctx.packageVersionAtTagAt !== ctx.targetVersion) {
    const found = ctx.packageVersionAtTagAt ? `v${ctx.packageVersionAtTagAt}` : "unknown";
    throw new Error(
      `Cannot tag v${ctx.targetVersion}: package.json at --at ${tagAt} is ${found}, not v${ctx.targetVersion}`,
    );
  }
  if (!ctx.tagAtCheckRuns) {
    throw new Error(`Cannot tag v${ctx.targetVersion}: no check runs available for --at ${tagAt}`);
  }
  verifyCheckRuns(ctx.tagAtCheckRuns, tagAt);
  return tagAt;
};

export const detectReleaseState = (ctx: ReleaseContext): ReleaseState => {
  const mainPr = ctx.mainPr ?? (ctx.sourceBranch === "main" ? ctx.sourcePr : null);

  // 1. A blocked release stops immediately — dry-run and live both go through it
  if (ctx.blockingPr) {
    throw new Error(
      `A ${ctx.targetVersion} release cannot start while ${ctx.blockingPr.packageVersion ?? "prior version"}'s release (PR #${ctx.blockingPr.number}) is unmerged`,
    );
  }

  // Conflicting local tag vs remote tag: stop with both SHAs in every state
  if (ctx.remoteTagSha && ctx.localTagSha && ctx.remoteTagSha !== ctx.localTagSha) {
    throw new Error(
      `Local tag v${ctx.targetVersion} points to ${ctx.localTagSha}, but remote tag is at ${ctx.remoteTagSha}`,
    );
  }

  // 2. Remote tag verification (Finding 4)
  if (ctx.remoteTagSha) {
    if (!mainPr || mainPr.state !== "MERGED") {
      throw new Error(
        `Remote tag v${ctx.targetVersion} exists at ${ctx.remoteTagSha}, but no merged pull request into main was found to verify it against`,
      );
    }
    const mergeSha = mainPr.mergeCommitOid;
    if (!mergeSha) {
      throw new Error(`Merge commit for PR #${mainPr.number} could not be determined`);
    }
    if (ctx.tagAt == null && ctx.remoteTagSha !== mergeSha) {
      throw new Error(
        `Remote tag v${ctx.targetVersion} points to ${ctx.remoteTagSha}, but verified merge commit from PR #${mainPr.number} is ${mergeSha}`,
      );
    }
    if (ctx.packageVersionAtMergeSha && ctx.packageVersionAtMergeSha !== ctx.targetVersion) {
      throw new Error(
        `package.json at merge commit ${mergeSha} is v${ctx.packageVersionAtMergeSha}, not target v${ctx.targetVersion}`,
      );
    }
    assertPinnedMerge({
      prNumber: mainPr.number,
      description: `${mainPr.headRefName} → ${mainPr.baseRefName}`,
      headRefOid: mainPr.headRefOid,
      mergeCommitOid: mergeSha,
      parents: ctx.mainPrMergeParents ?? (ctx.sourceBranch === "main" ? ctx.sourcePrMergeParents : null),
    });
    if (ctx.tagAt != null) {
      const expected = resolveTagTarget(mergeSha, ctx);
      if (ctx.remoteTagSha !== expected) {
        throw new Error(
          `Remote tag v${ctx.targetVersion} points to ${ctx.remoteTagSha}, but verified commit is ${expected}`,
        );
      }
    }
    return "already-tagged";
  }

  // 3. Remote branch collision check (Finding 3)
  // Must be checked BEFORE any "version already equals target -> create-main-pr" shortcut
  if (ctx.remoteBranchExists && !ctx.sourcePr && !mainPr) {
    const branch = releaseBranchFor(ctx.targetVersion);
    const sourceBranch = ctx.sourceBranch ?? resolveSourceBranch(ctx.targetVersion, null);
    const resumeCmd = `gh pr create --base ${sourceBranch} --head ${branch} --title "chore(release): v${ctx.targetVersion}"`;
    throw new Error(
      `Remote branch ${branch} exists on origin, but no open or merged pull request matches it. ` +
        `If the previous release run was interrupted after pushing the release branch, verify that origin/${branch}'s ` +
        `package.json version is ${ctx.targetVersion} and its head commit subject is "chore(release): v${ctx.targetVersion}". ` +
        `If verified, resume by opening the pull request: '${resumeCmd}'. ` +
        `Otherwise, if it is a foreign or conflicting branch, delete or rename it before proceeding.`,
    );
  }

  // 4. Main PR verification
  if (mainPr) {
    if (mainPr.state === "CLOSED" && !mainPr.mergedAt) {
      throw new Error(
        `Pull request #${mainPr.number} (${mainPr.headRefName} → ${mainPr.baseRefName}) was closed without merging`,
      );
    }

    if (mainPr.state === "MERGED") {
      const mergeSha = mainPr.mergeCommitOid;
      if (!mergeSha) {
        throw new Error(`Merge commit for PR #${mainPr.number} could not be determined`);
      }

      if (ctx.isMergeCommitAncestor === false) {
        throw new Error(
          `Merge commit ${mergeSha} from PR #${mainPr.number} is not an ancestor of origin/main`,
        );
      }

      if (
        ctx.packageVersionAtMergeSha &&
        ctx.packageVersionAtMergeSha !== ctx.targetVersion
      ) {
        throw new Error(
          `package.json at merge commit ${mergeSha} is v${ctx.packageVersionAtMergeSha}, not target v${ctx.targetVersion}`,
        );
      }

      // `--at` is the check gate. The merge is still the provenance check above.
      if (ctx.tagAt == null) {
        if (ctx.checkRuns) {
          verifyCheckRuns(ctx.checkRuns, mergeSha);
        } else if (ctx.tag) {
          throw new Error(
            `Cannot tag v${ctx.targetVersion}: no check runs available for commit ${mergeSha}`,
          );
        }
      }

      // The gate: only a merge commit pinned to the head verifies a release.
      assertPinnedMerge({
        prNumber: mainPr.number,
        description: `${mainPr.headRefName} → ${mainPr.baseRefName}`,
        headRefOid: mainPr.headRefOid,
        mergeCommitOid: mergeSha,
        parents: ctx.mainPrMergeParents ?? (ctx.sourceBranch === "main" ? ctx.sourcePrMergeParents : null),
      });

      const tagTarget = resolveTagTarget(mergeSha, ctx);

      if (ctx.localTagSha !== null && ctx.localTagSha !== undefined) {
        if (ctx.localTagSha !== tagTarget) {
          const named = ctx.tagAt
            ? `verified commit is ${tagTarget}`
            : `verified merge commit is ${mergeSha}`;
          throw new Error(
            `Local tag v${ctx.targetVersion} points to ${ctx.localTagSha}, but ${named}`,
          );
        }
        return "push-local-tag";
      }

      return "tag-release";
    }

    if (mainPr.state === "OPEN") {
      if (ctx.tag) {
        throw new Error(
          `Cannot tag v${ctx.targetVersion}: pull request #${mainPr.number} into main is still open`,
        );
      }
      return "await-main-pr";
    }
  }

  if (ctx.tag) {
    if (!mainPr) {
      throw new Error(`Cannot tag v${ctx.targetVersion}: no pull request into main found`);
    }
    throw new Error(`Cannot tag v${ctx.targetVersion}: main pull request is not merged`);
  }

  // If local tag exists but main PR is not merged, local tag is invalid
  if (ctx.localTagSha !== null && ctx.localTagSha !== undefined) {
    throw new Error(
      `Local tag v${ctx.targetVersion} exists at ${ctx.localTagSha}, but target version is not merged onto main`,
    );
  }

  // 5. Source PR checks
  if (ctx.sourcePr) {
    if (ctx.sourcePr.state === "CLOSED" && !ctx.sourcePr.mergedAt) {
      throw new Error(
        `Pull request #${ctx.sourcePr.number} (${ctx.sourcePr.headRefName} → ${ctx.sourcePr.baseRefName}) was closed without merging`,
      );
    }

    if (ctx.sourcePr.state === "MERGED") {
      if (ctx.originSourceVersion && ctx.originSourceVersion !== ctx.targetVersion) {
        throw new Error(
          `Pull request #${ctx.sourcePr.number} into ${ctx.sourceBranch ?? "source"} is merged, but origin/${ctx.sourceBranch ?? "source"} package.json is v${ctx.originSourceVersion}, not target v${ctx.targetVersion}`,
        );
      }
      assertPinnedMerge({
        prNumber: ctx.sourcePr.number,
        description: `${ctx.sourcePr.headRefName} → ${ctx.sourcePr.baseRefName}`,
        headRefOid: ctx.sourcePr.headRefOid,
        mergeCommitOid: ctx.sourcePr.mergeCommitOid,
        parents: ctx.sourcePrMergeParents,
      });
      return "create-main-pr";
    }

    if (ctx.sourcePr.state === "OPEN") {
      return "await-source-pr";
    }
  }

  // 6. Interrupted local release branch handling (Finding 3)
  const releaseBranch = releaseBranchFor(ctx.targetVersion);
  if (ctx.currentBranch && ctx.currentBranch === releaseBranch) {
    if (ctx.releaseBranchCommitVersion !== ctx.targetVersion) {
      throw new Error(
        `Release branch ${releaseBranch} is checked out, but release commit for v${ctx.targetVersion} is not committed. Switch to ${ctx.sourceBranch ?? "source branch"} or commit the release bump.`,
      );
    }
    if (ctx.isReleaseBranchPushed === false) {
      return "create-source-pr";
    }
  }

  // A direct main release must have a release PR to attest its merge.
  if (ctx.sourceBranch === "main" && (ctx.originSourceVersion ?? ctx.currentVersion) === ctx.targetVersion) {
    throw new Error(`No release pull request into main found for v${ctx.targetVersion}`);
  }

  // 7. Verify origin source branch before create-main-pr
  if (ctx.originSourceVersion) {
    if (ctx.originSourceVersion === ctx.targetVersion) {
      return "create-main-pr";
    }
  } else if (ctx.currentVersion === ctx.targetVersion) {
    return "create-main-pr";
  }

  return "create-source-pr";
};

export const planRelease = (opts: PlanOptions): readonly ReleaseStep[] => {
  const branch = releaseBranchFor(opts.targetVersion);
  const steps: ReleaseStep[] = [];
  const verifiedSha = opts.verifiedSha ?? "<sha>";
  const isTag = opts.tag === true;
  const onReleaseBranch = opts.currentBranch === branch;
  const mainHead = opts.sourceBranch === "main" ? branch : opts.sourceBranch;

  // Merge commits only, pinned to the head: the run refuses anything else, so the plan
  // hands over the exact command rather than a bare "merge it".
  const pinnedMergeStep = (pr: PrInfo | null | undefined, what: string): ReleaseStep => ({
    description: `Merge ${what} pinned to the head (merge commits only)`,
    command: pr
      ? pinMergeCommand(pr.number, pr.headRefOid)
      : "gh pr merge <number> --merge --match-head-commit <headRefOid>",
  });

  switch (opts.state) {
    case "already-tagged":
      steps.push({
        description: `v${opts.targetVersion} is already released on remote${opts.remoteTagSha ? ` at ${opts.remoteTagSha}` : ""}`,
      });
      break;

    case "push-local-tag": {
      const pushAgain = opts.tagAt
        ? `bun run release ${opts.targetVersion} --tag --at ${opts.tagAt}`
        : `bun run release ${opts.targetVersion} --tag`;
      if (isTag) {
        steps.push(
          { description: "Fetch verified main history without switching branches", command: FETCH_ORIGIN_MAIN },
          {
            description: `Push existing verified local tag v${opts.targetVersion}`,
            command: `git push origin v${opts.targetVersion}`,
          },
        );
      } else {
        steps.push({
          description: `Local tag v${opts.targetVersion} verified at ${verifiedSha}. Run '${pushAgain}' to push.`,
        });
      }
      break;
    }

    case "tag-release": {
      const tagSha = opts.tagAt ?? verifiedSha;
      const tagAgain = opts.tagAt
        ? `bun run release ${opts.targetVersion} --tag --at ${opts.tagAt}`
        : `bun run release ${opts.targetVersion} --tag`;
      if (isTag) {
        steps.push(
          { description: "Fetch verified main history without switching branches", command: FETCH_ORIGIN_MAIN },
          {
            description: `Tag v${opts.targetVersion} at verified commit ${tagSha}`,
            command: `git tag -a v${opts.targetVersion} ${tagSha} -m v${opts.targetVersion}`,
          },
          { description: `Push tag v${opts.targetVersion}`, command: `git push origin v${opts.targetVersion}` },
        );
      } else {
        steps.push({
          description: `Main PR merged and verified at ${tagSha}. Run '${tagAgain}' to tag and push.`,
        });
      }
      break;
    }

    case "await-main-pr":
      if (opts.wait === true) {
        steps.push(
          {
            description: `Wait for PR #${opts.mainPr?.number ?? opts.mainPrNumber ?? "<number>"} (${mainHead} → main, ${opts.targetVersion}) to be merged`,
          },
          pinnedMergeStep(opts.mainPr, `${mainHead} → main`),
          {
            description: `Run 'bun run release ${opts.targetVersion} --tag' once PR is merged and verified`,
          },
        );
      } else {
        steps.push(nextStepAfterMerge(opts.targetVersion, opts.sourceBranch, true, opts.signature));
      }
      break;

    case "create-main-pr":
      steps.push(
        { description: `Fetch ${opts.sourceBranch}`, command: `git fetch origin ${opts.sourceBranch}` },
        {
          description: `Create PR ${mainHead} → main`,
          command: releaseMainPrCommand(mainHead, opts.targetVersion, opts.signature),
        },
      );
      if (opts.wait === true) {
        steps.push(
          { description: `Wait for PR (${mainHead} → main) to be merged` },
          pinnedMergeStep(opts.mainPr, `${mainHead} → main`),
          {
            description: `Run 'bun run release ${opts.targetVersion} --tag' once PR is merged and verified`,
          },
        );
      } else {
        steps.push(nextStepAfterMerge(opts.targetVersion, opts.sourceBranch, true, opts.signature));
      }
      break;

    case "await-source-pr":
      if (opts.wait !== true) {
        steps.push(nextStepAfterMerge(opts.targetVersion, opts.sourceBranch, opts.sourceBranch === "main", opts.signature));
        break;
      }
      steps.push(
        {
          description: `Wait for PR #${opts.sourcePr?.number ?? opts.sourcePrNumber ?? "<number>"} into ${opts.sourceBranch} to be merged`,
        },
        pinnedMergeStep(opts.sourcePr, `${branch} → ${opts.sourceBranch}`),
      );
      if (opts.sourceBranch === "main") {
        steps.push({ description: `Run 'bun run release ${opts.targetVersion} --tag' once PR is merged and verified` });
        break;
      }
      steps.push(
        { description: `Fetch ${opts.sourceBranch}`, command: `git fetch origin ${opts.sourceBranch}` },
        {
          description: `Create PR ${mainHead} → main`,
          command: releaseMainPrCommand(mainHead, opts.targetVersion, opts.signature),
        },
        { description: `Wait for PR (${mainHead} → main) to be merged` },
        pinnedMergeStep(opts.mainPr, `${mainHead} → main`),
        {
          description: `Run 'bun run release ${opts.targetVersion} --tag' once PR is merged and verified`,
        },
      );
      break;

    case "create-source-pr":
      if (onReleaseBranch) {
        if (opts.isReleaseBranchPushed === false) {
          steps.push({ description: `Push branch ${branch}`, command: `git push origin ${branch}` });
        }
      } else {
        steps.push(
          { description: `Fetch ${opts.sourceBranch}`, command: `git fetch origin ${opts.sourceBranch}` },
          { description: `Create and checkout branch ${branch} from origin/${opts.sourceBranch}`, command: `git checkout -b ${branch} origin/${opts.sourceBranch}` },
          {
            description:
              "Refuse if CHANGELOG.md [Unreleased] is empty or has no entries, or a multi-change section has no theme line",
          },
          {
            description: `Bump version in package.json to ${opts.targetVersion} (keeping its trailing newline)`,
          },
          {
            description: `Roll CHANGELOG.md [Unreleased] into the ${opts.targetVersion} section and update compare links`,
          },
          {
            description: `Update the version marker in README.md and npm-readme.md to v${opts.targetVersion}`,
          },
          {
            description: "Run bun run size and refresh README size rows (stops if over budget)",
          },
          {
            description: "Stage modified files",
            command: "git add package.json README.md npm-readme.md CHANGELOG.md",
          },
          { description: "Commit release bump", command: releaseCommitCommand(opts.targetVersion, opts.signature) },
          { description: `Push branch ${branch}`, command: `git push origin ${branch}` },
        );
      }
      steps.push({
        description: `Create PR ${branch} → ${opts.sourceBranch}`,
        command: releaseSourcePrCommand(opts.sourceBranch, branch, opts.targetVersion, opts.signature),
      });
      if (opts.wait !== true) {
        steps.push(nextStepAfterMerge(opts.targetVersion, opts.sourceBranch, opts.sourceBranch === "main", opts.signature));
        break;
      }
      steps.push(
        { description: `Wait for PR into ${opts.sourceBranch} to be merged` },
        pinnedMergeStep(opts.sourcePr, `${branch} → ${opts.sourceBranch}`),
      );
      if (opts.sourceBranch === "main") {
        steps.push({ description: `Run 'bun run release ${opts.targetVersion} --tag' once PR is merged and verified` });
        break;
      }
      steps.push(
        { description: `Fetch ${opts.sourceBranch}`, command: `git fetch origin ${opts.sourceBranch}` },
        {
          description: `Create PR ${mainHead} → main`,
          command: releaseMainPrCommand(mainHead, opts.targetVersion, opts.signature),
        },
        { description: `Wait for PR (${mainHead} → main) to be merged` },
        pinnedMergeStep(opts.mainPr, `${mainHead} → main`),
        {
          description: `Run 'bun run release ${opts.targetVersion} --tag' once PR is merged and verified`,
        },
      );
      break;
  }

  return steps;
};

export const formatReleasePlan = (
  targetVersion: string,
  sourceBranch: ReleaseBranch,
  state: ReleaseState,
  steps: readonly ReleaseStep[],
  options?: {
    evidence?: readonly string[] | undefined;
  },
): string => {
  const lines: string[] = [
    `Release plan for v${targetVersion} (from ${sourceBranch}):`,
    `State: ${state}`,
  ];

  if (options?.evidence && options.evidence.length > 0) {
    lines.push("Evidence:");
    for (const ev of options.evidence) {
      lines.push(`  • ${ev}`);
    }
  }

  lines.push("Commands / actions to execute:");
  let num = 1;
  for (const step of steps) {
    if (step.command) {
      lines.push(`  ${num++}. ${step.command} (${step.description})`);
    } else {
      lines.push(`  ${num++}. [action] ${step.description}`);
    }
  }
  return lines.join("\n");
};

// =============================================================================
// CLI Args & File Rewrites
// =============================================================================

const takeFromValue = (value: string | undefined): ReleaseBranch => {
  if (value === "staging") {
    throw new Error("The 2.x release line was renamed from 'staging' to 'v2'; use --from v2");
  }
  if (value === undefined || !isReleaseBranch(value)) {
    throw new Error(USAGE);
  }
  return value;
};

export const parseArgs = (argv: readonly string[]): ReleaseArgs => {
  let bumpType: BumpType | null = null;
  let exactVersion: string | null = null;
  let from: ReleaseBranch | null = null;
  let dryRun = false;
  let tag = false;
  let at: string | null = null;
  let signature: string | null = null;
  let wait = false;
  let positional = false;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === undefined) continue;

    if (arg === "--dry-run") {
      dryRun = true;
      continue;
    }
    if (arg === "--tag") {
      tag = true;
      continue;
    }
    if (arg === "--at" || arg.startsWith("--at=")) {
      const value = arg === "--at" ? argv[++i] : arg.slice("--at=".length);
      if (value === undefined || value === "" || value.startsWith("-")) throw new Error(USAGE);
      at = value;
      continue;
    }
    if (arg === "--wait") {
      wait = true;
      continue;
    }
    if (arg === "--signature" || arg.startsWith("--signature=")) {
      const value = arg === "--signature" ? argv[++i] : arg.slice("--signature=".length);
      if (value === undefined || value === "" || value.startsWith("-") || /[\r\n]/.test(value)) {
        throw new Error(USAGE);
      }
      if (value !== value.trim()) {
        throw new Error("--signature must not have leading or trailing whitespace");
      }
      signature = value;
      continue;
    }
    if (arg === "--from") {
      from = takeFromValue(argv[++i]);
      continue;
    }
    if (arg.startsWith("--from=")) {
      from = takeFromValue(arg.slice("--from=".length));
      continue;
    }
    if (positional) {
      throw new Error(USAGE);
    }
    if (isBumpType(arg)) {
      bumpType = arg;
      positional = true;
      continue;
    }
    if (VERSION_RE.test(arg)) {
      exactVersion = arg;
      positional = true;
      continue;
    }
    throw new Error(USAGE);
  }

  const flags = {
    from,
    dryRun,
    tag,
    ...(at === null ? {} : { at }),
    ...(signature === null ? {} : { signature }),
    ...(wait ? { wait: true } : {}),
  };
  if (exactVersion !== null) {
    return { kind: "exact", version: exactVersion, ...flags };
  }
  return { kind: "bump", bumpType: bumpType ?? "patch", ...flags };
};

const README_VERSION_RE =
  /\*\*v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\*\*(?: \(prerelease on the npm `next` tag\))?/;

/** npm publishes `npm-readme.md` as the package README, so both carry the marker. */
export const README_FILES = ["README.md", "npm-readme.md"] as const;

export const updateReadmeVersion = (
  readme: string,
  newVersion: string,
  fileName = "README.md",
): string => {
  const next = readme.replace(README_VERSION_RE, `**v${newVersion}**`);
  if (next === readme) {
    throw new Error(`${fileName} version marker not found`);
  }
  return next;
};

export interface ReadmeText {
  readonly name: string;
  readonly text: string;
}

export const updateReadmeVersions = (
  files: readonly ReadmeText[],
  newVersion: string,
): readonly ReadmeText[] =>
  files.map((file) => ({
    name: file.name,
    text: updateReadmeVersion(file.text, newVersion, file.name),
  }));

const PACKAGE_VERSION_RE = /"version":\s*"[^"]*"/;

/** Rewrites the version in place and keeps exactly one trailing newline (#385 dropped it). */
export const bumpPackageVersion = (raw: string, newVersion: string): string => {
  if (!PACKAGE_VERSION_RE.test(raw)) {
    throw new Error("package.json: version field not found");
  }
  return `${raw.replace(PACKAGE_VERSION_RE, `"version": "${newVersion}"`).replace(/\s+$/, "")}\n`;
};

const UNRELEASED_HEADING = "## [Unreleased]";
const UNRELEASED_LINK_RE =
  /^(\[Unreleased\]: )(https:\/\/github\.com\/floor\/vlist\/compare\/)v(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.\.\.HEAD$/m;

/** Splits CHANGELOG.md around the `## [Unreleased]` section. */
const unreleasedSection = (
  changelog: string,
): { head: string[]; body: string[]; tail: string[] } => {
  const lines = changelog.split("\n");
  const start = lines.findIndex((line) => line.trim() === UNRELEASED_HEADING);
  if (start === -1) {
    throw new Error("CHANGELOG.md: ## [Unreleased] heading not found");
  }
  const next = lines.findIndex((line, i) => i > start && /^##\s/.test(line));
  const end = next === -1 ? lines.length : next;
  return { head: lines.slice(0, start), body: lines.slice(start + 1, end), tail: lines.slice(end) };
};

/**
 * Fails before any file is written: an empty `[Unreleased]` — or one with a
 * theme line and no entries — leaves the release without notes, and more than
 * one change needs the theme line the standard asks for above the first `###`
 * heading.
 */
export const assertUnreleasedReady = (changelog: string): void => {
  const { body } = unreleasedSection(changelog);
  if (body.join("\n").trim() === "") {
    throw new Error(
      "CHANGELOG.md: ## [Unreleased] is empty — add the release's entries before running the release",
    );
  }
  const bullets = body.filter((line) => /^\s*[-*+]\s/.test(line)).length;
  if (bullets === 0) {
    throw new Error(
      "CHANGELOG.md: ## [Unreleased] has no entries — a theme line is not an entry; add at least one bullet under a heading before running the release",
    );
  }
  const themeLines: string[] = [];
  for (const raw of body) {
    const line = raw.trim();
    if (line === "") continue;
    if (/^#{1,6}\s/.test(line) || /^[-*+]\s/.test(line)) break;
    themeLines.push(line);
  }
  if (bullets > 1 && themeLines.length === 0) {
    throw new Error(
      "CHANGELOG.md: more than one change ships and ## [Unreleased] has no theme line above its first heading — open the section with a one-sentence theme",
    );
  }
};

export const utcDateStamp = (date: Date): string => date.toISOString().slice(0, 10);

/**
 * Rolls `## [Unreleased]` into a dated release section, leaves a fresh empty
 * `## [Unreleased]` above it, and updates the two compare links at the bottom.
 */
export const rollChangelog = (changelog: string, newVersion: string, date: string): string => {
  assertUnreleasedReady(changelog);
  const { head, body, tail } = unreleasedSection(changelog);

  while (body.length > 0 && body[0]!.trim() === "") body.shift();
  while (body.length > 0 && body[body.length - 1]!.trim() === "") body.pop();

  const rolled = [
    ...head,
    UNRELEASED_HEADING,
    "",
    `## [${newVersion}] - ${date}`,
    "",
    ...body,
    "",
    ...tail,
  ].join("\n");

  if (!UNRELEASED_LINK_RE.test(rolled)) {
    throw new Error("CHANGELOG.md: [Unreleased] compare link not found");
  }
  return rolled.replace(
    UNRELEASED_LINK_RE,
    (_match: string, label: string, prefix: string, previous: string) =>
      `${label}${prefix}v${newVersion}...HEAD\n[${newVersion}]: ${prefix}v${previous}...v${newVersion}`,
  );
};

/** One `bun run size` scenario as the README table quotes it. */
export interface SizeMeasurement {
  readonly scenario: string;
  readonly minified: string;
  readonly gzipped: string;
  readonly gzipBytes: number;
  readonly budget: number;
}

/** Each README size-table row and the `bun run size` scenario it measures. */
export const SIZE_ROW_SCENARIOS: readonly { readonly label: string; readonly scenario: string }[] = [
  { label: "**Base (`vlist`)**", scenario: "Base (createVList)" },
  { label: "`vlist/synthetic` (deprecated)", scenario: "synthetic" },
  { label: "`vlist/native` (alias)", scenario: "native" },
  { label: "`a11y()`", scenario: "a11y" },
  { label: "`selection()`", scenario: "selection" },
  { label: "`data()`", scenario: "data" },
  { label: "`scrollbar()`", scenario: "scrollbar" },
  { label: "`sortable()`", scenario: "sortable" },
  { label: "`groups()`", scenario: "groups" },
  { label: "`page()`", scenario: "page" },
  { label: "`snapshots()`", scenario: "snapshots" },
  { label: "`transition()`", scenario: "transition" },
  { label: "`autosize()`", scenario: "autosize" },
  { label: "`grid()`", scenario: "grid" },
  { label: "`table()`", scenario: "table" },
  { label: "`table()` + `columnPin()`", scenario: "table + columnPin" },
  { label: "`table()` + `columnReorder()`", scenario: "table + columnReorder" },
  { label: "`table()` + `rowAttributes()`", scenario: "table + rowAttributes" },
  { label: "`table()` + `cellAttributes()`", scenario: "table + cellAttributes" },
  { label: "`masonry()`", scenario: "masonry" },
  { label: "`tree()`", scenario: "tree" },
  { label: "`search()`", scenario: "search" },
  { label: "`carousel()`", scenario: "carousel" },
  { label: "`vlist/synthetic` + `carousel()`", scenario: "synthetic + carousel" },
  { label: "`vlist/synthetic` + `sortable()`", scenario: "synthetic + sortable" },
  { label: "`vlist/vue` `useVList`", scenario: "vue" },
  { label: "`vlist/svelte` `vlist`", scenario: "svelte" },
  { label: "`vlist/solid` `createVList`", scenario: "solid" },
  { label: "`vlist/react` `useVList`", scenario: "react" },
  { label: "`vlist/react` + `grid()`", scenario: "react + grid" },
];

const SIZE_TABLE_RE =
  /^\s{2}(\S.*?)\s{2,}([0-9]+\.[0-9]) KB\s{2,}([0-9]+\.[0-9]) KB\s{2,}([0-9]+\.[0-9]) KB(?:\s{2,}[+-]?[0-9]+\.[0-9] KB)?\s*$/;
const SIZE_BUDGET_RE = /^\s*[✓✗]\s+(.+?):\s+(\d+) bytes gzipped \(budget (\d+)\)\s*$/;

/** Reads `bun run size`'s table (minified) and its budget lines (exact gzip bytes). */
export const parseSizeOutput = (output: string): readonly SizeMeasurement[] => {
  const rows = new Map<string, { minified: string; gzipped: string }>();
  for (const line of output.split("\n")) {
    const match = SIZE_TABLE_RE.exec(line);
    if (match) {
      rows.set(match[1]!.trim(), { minified: match[2]!, gzipped: match[3]! });
    }
  }

  const measured: SizeMeasurement[] = [];
  for (const line of output.split("\n")) {
    const match = SIZE_BUDGET_RE.exec(line);
    if (!match) continue;
    const scenario = match[1]!;
    const row = rows.get(scenario);
    if (!row) {
      throw new Error(`bun run size output: table row not found for ${scenario}`);
    }
    measured.push({
      scenario,
      minified: row.minified,
      gzipped: row.gzipped,
      gzipBytes: Number(match[2]!),
      budget: Number(match[3]!),
    });
  }
  return measured;
};

const README_SIZE_ROW_RE = /^\| (.*?) \| ([0-9]+\.[0-9]) KB \| ([0-9]+\.[0-9]) KB \|$/;
const README_SIZE_TAGLINE_RE = /(- \*\*)[0-9]+\.[0-9]( KB gzipped\*\* — composable plugins)/;
const README_SIZE_BASE_RE =
  /(The base is \*\*)[\d,]+( bytes gzipped\*\*, within the )[0-9]+\.[0-9]( KB budget \()[\d,]+( bytes\)\.)/;
const README_SIZE_SYNTHETIC_RE = /(Synthetic input is \*\*)[\d,]+( bytes\*\* before plugins)/;
const README_SIZE_BASE_SENTENCE_RE = /(bundles the base \(\*\*)[0-9]+\.[0-9]( KB gzipped\*\*\))/;

const withThousands = (value: number): string =>
  String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

/**
 * Rewrites the size table rows and the prose figures in one README from a
 * measurement. The table is strict — a missing row means the file drifted and
 * the release stops; the prose sentences are refreshed where they still match.
 */
export const refreshReadmeSizes = (
  markdown: string,
  sizes: readonly SizeMeasurement[],
  fileName = "README.md",
): string => {
  const byScenario = new Map(sizes.map((size) => [size.scenario, size]));
  const base = byScenario.get("Base (createVList)");
  const synthetic = byScenario.get("synthetic");
  if (!base || !synthetic) {
    throw new Error(`${fileName}: bun run size did not measure the base and synthetic scenarios`);
  }

  const lines = markdown.split("\n");
  let found = 0;
  for (let i = 0; i < lines.length; i++) {
    const match = README_SIZE_ROW_RE.exec(lines[i]!);
    if (!match) continue;
    const row = SIZE_ROW_SCENARIOS.find((candidate) => candidate.label === match[1]);
    if (!row) continue;
    const measured = byScenario.get(row.scenario);
    if (!measured) {
      throw new Error(`bun run size did not measure ${row.scenario}`);
    }
    if (match[2] !== measured.minified || match[3] !== measured.gzipped) {
      lines[i] = `| ${row.label} | ${measured.minified} KB | ${measured.gzipped} KB |`;
    }
    found++;
  }
  if (found !== SIZE_ROW_SCENARIOS.length) {
    throw new Error(
      `${fileName}: size table rows missing (${found}/${SIZE_ROW_SCENARIOS.length} found)`,
    );
  }

  const budgetKB = (base.budget / 1024).toFixed(1);
  return lines
    .join("\n")
    .replace(
      README_SIZE_TAGLINE_RE,
      (_match: string, before: string, after: string) => `${before}${base.gzipped}${after}`,
    )
    .replace(
      README_SIZE_BASE_RE,
      (_match: string, a: string, b: string, c: string, d: string) =>
        `${a}${withThousands(base.gzipBytes)}${b}${budgetKB}${c}${withThousands(base.budget)}${d}`,
    )
    .replace(
      README_SIZE_SYNTHETIC_RE,
      (_match: string, before: string, after: string) =>
        `${before}${withThousands(synthetic.gzipBytes)}${after}`,
    )
    .replace(
      README_SIZE_BASE_SENTENCE_RE,
      (_match: string, before: string, after: string) => `${before}${base.gzipped}${after}`,
    );
};

// =============================================================================
// Declarative Schema Engine & Unified Reader
// =============================================================================

export type FieldType =
  | "string"
  | "non-empty-string"
  | "number"
  | "positive-integer"
  | "non-negative-integer"
  | "sha40"
  | "semver"
  | "boolean";

export interface FieldBase {
  readonly requiredWhen?: (obj: Record<string, unknown>) => boolean;
  readonly optionalReason?: string;
}

export interface ScalarFieldDef extends FieldBase {
  readonly kind: "scalar";
  readonly type: FieldType;
}

export interface EnumFieldDef extends FieldBase {
  readonly kind: "enum";
  readonly values: readonly string[];
}

export interface ObjectFieldDef extends FieldBase {
  readonly kind: "object";
  readonly schema: ObjectSchema;
}

export interface ArrayFieldDef extends FieldBase {
  readonly kind: "array";
  readonly elementSchema: ObjectSchema;
}

export type FieldDef = ScalarFieldDef | EnumFieldDef | ObjectFieldDef | ArrayFieldDef;

export interface ObjectSchema {
  readonly kind: "object";
  readonly name: string;
  readonly fields: Record<string, FieldDef>;
}

export interface ArraySchema {
  readonly kind: "array";
  readonly name: string;
  readonly elementSchema: ObjectSchema;
}

export interface CustomJsonSchema<T> {
  readonly kind: "custom-json";
  readonly name: string;
  readonly parse: (data: unknown, cmd: string) => T;
}

export interface TextSchema<T = string> {
  readonly kind: "text";
  readonly name: string;
  /** False keeps stdout as-is, including a trailing newline. Omitted trims. */
  readonly trim?: boolean;
  readonly parse: (raw: string, cmd: string) => T;
}

export type Schema<T = any> = ObjectSchema | ArraySchema | CustomJsonSchema<T> | TextSchema<T>;

const validateScalar = (value: unknown, type: FieldType, path: string, cmd: string): void => {
  if (type === "string" && typeof value !== "string") {
    throw new Error(`Invalid response from ${cmd}: field '${path}' expected string, got ${typeof value}`);
  }
  if (type === "non-empty-string" && (typeof value !== "string" || !value.trim())) {
    throw new Error(`Invalid response from ${cmd}: field '${path}' is missing or empty`);
  }
  if (type === "number" && (typeof value !== "number" || Number.isNaN(value))) {
    throw new Error(`Invalid response from ${cmd}: field '${path}' expected number, got ${typeof value}`);
  }
  if (type === "positive-integer" && (typeof value !== "number" || !Number.isInteger(value) || value <= 0)) {
    throw new Error(`Invalid response from ${cmd}: field '${path}' expected positive integer, got ${String(value)}`);
  }
  if (type === "non-negative-integer" && (typeof value !== "number" || !Number.isInteger(value) || value < 0)) {
    throw new Error(`Invalid response from ${cmd}: field '${path}' expected non-negative integer, got ${String(value)}`);
  }
  if (type === "sha40" && (typeof value !== "string" || !/^[0-9a-f]{40}$/i.test(value))) {
    throw new Error(`Invalid response from ${cmd}: field '${path}' is missing or not a 40-hex SHA (got ${String(value)})`);
  }
  if (type === "semver" && (typeof value !== "string" || !VERSION_RE.test(value.trim()))) {
    throw new Error(`Invalid response from ${cmd}: field '${path}' is missing or not a valid semver string (got ${String(value)})`);
  }
  if (type === "boolean" && typeof value !== "boolean") {
    throw new Error(`Invalid response from ${cmd}: field '${path}' expected boolean, got ${typeof value}`);
  }
};

export const validateValue = (
  raw: unknown,
  schema: ObjectSchema,
  cmd: string,
  parentPath = "",
): Record<string, any> => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    const at = parentPath ? ` at '${parentPath}'` : "";
    throw new Error(`Invalid response from ${cmd}: expected object${at}`);
  }
  const obj = raw as Record<string, unknown>;
  const result: Record<string, any> = {};

  for (const [key, def] of Object.entries(schema.fields)) {
    const fieldPath = parentPath ? `${parentPath}.${key}` : key;
    const value = obj[key];
    const isRequired = def.requiredWhen ? def.requiredWhen(obj) : !def.optionalReason;

    if (value === undefined || value === null) {
      if (isRequired) {
        throw new Error(`Invalid response from ${cmd}: field '${fieldPath}' is missing`);
      }
      result[key] = value ?? null;
      continue;
    }

    switch (def.kind) {
      case "scalar": {
        validateScalar(value, def.type, fieldPath, cmd);
        result[key] = value;
        break;
      }
      case "enum": {
        if (typeof value !== "string" || !def.values.includes(value)) {
          throw new Error(
            `Invalid response from ${cmd}: field '${fieldPath}' is invalid (got ${String(value)})`,
          );
        }
        result[key] = value;
        break;
      }
      case "object": {
        result[key] = validateValue(value, def.schema, cmd, fieldPath);
        break;
      }
      case "array": {
        if (!Array.isArray(value)) {
          throw new Error(`Invalid response from ${cmd}: field '${fieldPath}' is not an array`);
        }
        result[key] = value.map((item, idx) =>
          validateValue(item, def.elementSchema, cmd, `${fieldPath}[${idx}]`),
        );
        break;
      }
    }
  }

  return result;
};

export const validate = <T = any>(raw: string, schema: Schema<any>, cmd: string): T => {
  if (schema.kind === "text") {
    return schema.parse(raw, cmd) as unknown as T;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err: unknown) {
    throw new Error(`Failed to parse response from ${cmd}: ${execErrorMessage(err)}`);
  }
  if (schema.kind === "custom-json") {
    return schema.parse(parsed, cmd) as unknown as T;
  }
  if (schema.kind === "array") {
    if (!Array.isArray(parsed)) {
      throw new Error(`Invalid response from ${cmd}: expected array`);
    }
    return parsed.map((item, idx) =>
      validateValue(item, schema.elementSchema, cmd, `[${idx}]`),
    ) as unknown as T;
  }
  return validateValue(parsed, schema, cmd) as unknown as T;
};

export const read = <T = any>(
  cmd: string,
  schema: Schema<any>,
  opts: { timeout?: number } = {},
): T => {
  const raw = execCommand(cmd, {
    silent: true,
    ...(opts.timeout !== undefined ? { timeout: opts.timeout } : {}),
    ...(schema.kind === "text" && schema.trim === false ? { trim: false } : {}),
  });
  return validate<T>(raw, schema, cmd);
};

// ── Declarative Schemas ──────────────────────────────────────────────────────

export const mergeCommitOidSchema: ObjectSchema = {
  kind: "object",
  name: "merge_commit",
  fields: {
    oid: { kind: "scalar", type: "sha40" },
  },
};

export const PR_STATES = ["OPEN", "MERGED", "CLOSED"] as const;
export type PrState = (typeof PR_STATES)[number];

export const prCandidateSchema: ObjectSchema = {
  kind: "object",
  name: "pr_candidate",
  fields: {
    number: { kind: "scalar", type: "positive-integer" },
    title: { kind: "scalar", type: "string" },
    state: {
      kind: "enum",
      values: PR_STATES,
    },
    headRefName: { kind: "scalar", type: "non-empty-string" },
    baseRefName: { kind: "scalar", type: "non-empty-string" },
    headRefOid: { kind: "scalar", type: "sha40" },
    mergedAt: {
      kind: "scalar",
      type: "string",
      requiredWhen: (obj) => obj.state === "MERGED",
      optionalReason: "required when state is MERGED, absent otherwise",
    },
    mergeCommit: {
      kind: "object",
      schema: mergeCommitOidSchema,
      requiredWhen: (obj) => obj.state === "MERGED",
      optionalReason: "required when state is MERGED, absent otherwise",
    },
  },
};

export const prCandidateListSchema: ArraySchema = {
  kind: "array",
  name: "pr_candidate_list",
  elementSchema: prCandidateSchema,
};

export const prStateSchema: ObjectSchema = {
  kind: "object",
  name: "pr_state",
  fields: {
    state: {
      kind: "enum",
      values: PR_STATES,
    },
  },
};

export const prMergeCommitSchema: ObjectSchema = {
  kind: "object",
  name: "pr_merge_commit",
  fields: {
    mergeCommit: {
      kind: "object",
      schema: mergeCommitOidSchema,
    },
  },
};

/** The facts the pin is checked on: the merged pull request's head and merge commit. */
export const prPinSchema: ObjectSchema = {
  kind: "object",
  name: "pr_pin",
  fields: {
    headRefOid: { kind: "scalar", type: "sha40" },
    mergeCommit: {
      kind: "object",
      schema: mergeCommitOidSchema,
      optionalReason: "absent while the pull request is open",
    },
  },
};

export const checkRunAppSchema: ObjectSchema = {
  kind: "object",
  name: "app",
  fields: {
    slug: { kind: "scalar", type: "non-empty-string" },
    name: { kind: "scalar", type: "string", optionalReason: "display only, GitHub API occasionally omits" },
  },
};

export const CHECK_RUN_STATUSES = ["queued", "in_progress", "completed"] as const;
export const CHECK_RUN_CONCLUSIONS = [
  "success",
  "failure",
  "neutral",
  "cancelled",
  "timed_out",
  "action_required",
  "skipped",
] as const;

export const checkRunItemSchema: ObjectSchema = {
  kind: "object",
  name: "check_run",
  fields: {
    name: { kind: "scalar", type: "non-empty-string" },
    status: {
      kind: "enum",
      values: CHECK_RUN_STATUSES,
    },
    conclusion: {
      kind: "enum",
      values: CHECK_RUN_CONCLUSIONS,
      requiredWhen: (obj) => obj.status === "completed",
      optionalReason: "required when status is completed, absent otherwise",
    },
    app: {
      kind: "object",
      schema: checkRunAppSchema,
    },
  },
};

export const checkRunsPageSchema: ObjectSchema = {
  kind: "object",
  name: "check_runs_page",
  fields: {
    total_count: { kind: "scalar", type: "non-negative-integer" },
    check_runs: {
      kind: "array",
      elementSchema: checkRunItemSchema,
    },
  },
};

export const checkRunsSlurpSchema = (commitSha: string): Schema<CheckRunInfo[]> => ({
  kind: "custom-json",
  name: "check_runs_slurp",
  parse: (parsed: unknown, cmd: string) => {
    const pagesRaw = Array.isArray(parsed) ? parsed : [parsed];
    if (pagesRaw.length === 0) {
      throw new Error(`Invalid response from check-runs API for commit ${commitSha}: empty response (${cmd})`);
    }
    let expectedTotal: number | null = null;
    const allRuns: CheckRunInfo[] = [];
    for (const pageRaw of pagesRaw) {
      const page = validateValue(pageRaw, checkRunsPageSchema, cmd) as {
        total_count: number;
        check_runs: CheckRunInfo[];
      };
      if (expectedTotal === null) {
        expectedTotal = page.total_count;
      } else if (page.total_count !== expectedTotal) {
        throw new Error(
          `Inconsistent check-runs API response for commit ${commitSha}: total_count mismatch across pages (${expectedTotal} vs ${page.total_count}) (${cmd})`,
        );
      }
      allRuns.push(...page.check_runs);
    }
    if (expectedTotal === null || allRuns.length < expectedTotal) {
      throw new Error(
        `Incomplete check-runs read for commit ${commitSha}: read ${allRuns.length} of ${expectedTotal ?? "unknown"} runs (${cmd})`,
      );
    }
    return allRuns;
  },
});

export const COMPARE_STATUSES = ["ahead", "behind", "identical", "diverged"] as const;
export type CompareStatus = (typeof COMPARE_STATUSES)[number];

export const compareSchema: ObjectSchema = {
  kind: "object",
  name: "compare",
  fields: {
    status: {
      kind: "enum",
      values: COMPARE_STATUSES,
    },
    ahead_by: { kind: "scalar", type: "non-negative-integer" },
    behind_by: { kind: "scalar", type: "non-negative-integer" },
    merge_base_commit: {
      kind: "object",
      schema: {
        kind: "object",
        name: "merge_base_commit",
        fields: {
          sha: { kind: "scalar", type: "sha40" },
        },
      },
    },
  },
};

export const packageJsonSchema: ObjectSchema = {
  kind: "object",
  name: "package_json",
  fields: {
    version: { kind: "scalar", type: "semver" },
  },
};

export const ghContentSchema: ObjectSchema = {
  kind: "object",
  name: "gh_content",
  fields: {
    content: { kind: "scalar", type: "string" },
  },
};

// ── Text / Line Readers ──────────────────────────────────────────────────────

export const parseLsRemoteTags = (output: string, tag: string): string | null => {
  const trimmed = output.trim();
  if (trimmed === "") return null;
  const lines = trimmed.split("\n").map((l) => l.trim()).filter(Boolean);
  let directSha: string | null = null;
  let peeledSha: string | null = null;
  for (const line of lines) {
    const parts = line.split(/\s+/);
    if (parts.length < 2 || !/^[0-9a-f]{40}$/.test(parts[0]!)) {
      throw new Error(`Malformed git ls-remote tag output: ${JSON.stringify(line)}`);
    }
    const sha = parts[0]!;
    const ref = parts[1]!;
    if (ref === `refs/tags/${tag}^{}`) {
      peeledSha = sha;
    } else if (ref === `refs/tags/${tag}`) {
      directSha = sha;
    } else {
      throw new Error(`Unexpected ref in git ls-remote output for ${tag}: ${ref}`);
    }
  }
  return peeledSha ?? directSha;
};

export const getRemoteTag = (version: string): string | null => {
  const cmd = `git ls-remote --tags origin refs/tags/v${version} "refs/tags/v${version}^{}"`;
  return read(cmd, {
    kind: "text",
    name: "ls_remote_tag",
    parse: (raw) => parseLsRemoteTags(raw, `v${version}`),
  });
};

export const getLocalTag = (version: string): string | null => {
  const list = read<string>(`git tag -l "v${version}"`, {
    kind: "text",
    name: "git_tag_list",
    parse: (raw: string) => raw.trim(),
  });
  if (!list.split("\n").some((t: string) => t.trim() === `v${version}`)) {
    return null;
  }
  return read<string>(`git rev-parse -q --verify refs/tags/v${version}^{commit}`, {
    kind: "text",
    name: "rev_parse_tag",
    parse: (raw: string) => {
      const trimmedRev = raw.trim();
      if (!/^[0-9a-f]{40}$/.test(trimmedRev)) {
        throw new Error(`Malformed git rev-parse output for local tag v${version}: ${JSON.stringify(raw)}`);
      }
      return trimmedRev;
    },
  });
};

export const parseRemoteBranchSha = (output: string, branch: string): string | null => {
  const trimmed = output.trim();
  if (trimmed === "") return null;
  const match = trimmed.match(/^([0-9a-f]{40})\s+/m);
  if (!match?.[1]) {
    throw new Error(
      `Malformed git ls-remote output for branch ${branch}: expected 40-hex SHA, got ${JSON.stringify(output)}`,
    );
  }
  return match[1];
};

export const getRemoteBranchSha = (branch: string): string | null => {
  const cmd = `git ls-remote --heads origin "refs/heads/${branch}"`;
  return read(cmd, {
    kind: "text",
    name: "ls_remote_branch",
    parse: (raw) => parseRemoteBranchSha(raw, branch),
  });
};

export const checkRemoteBranchExists = (branch: string): boolean => {
  return getRemoteBranchSha(branch) !== null;
};

export const parsePackageJsonVersion = (raw: string, source: string): string => {
  const v = validate(raw, packageJsonSchema, `package.json at ${source}`);
  return v.version;
};

export const readPackageVersionAtSha = (sha: string): string => {
  const cmd = `git show ${sha}:package.json`;
  try {
    const { version } = read(cmd, packageJsonSchema);
    return version;
  } catch (err: unknown) {
    const apiCmd = `gh api repos/floor/vlist/contents/package.json?ref=${sha}`;
    try {
      const { content: rawBase64 } = read(apiCmd, ghContentSchema);
      const decoded = Buffer.from(rawBase64, "base64").toString("utf8");
      return parsePackageJsonVersion(decoded, `commit ${sha} via api`);
    } catch (apiErr: unknown) {
      throw new Error(
        `Could not read package.json at commit ${sha} (tried '${cmd}' and '${apiCmd}'): ${execErrorMessage(
          err,
        )}; ${execErrorMessage(apiErr)}`,
      );
    }
  }
};

export const parseCheckRunItem = (raw: unknown, cmd: string): CheckRunInfo => {
  const v = validateValue(raw, checkRunItemSchema, cmd);
  return {
    name: v.name,
    status: v.status,
    conclusion: v.conclusion ?? null,
    app: {
      slug: v.app.slug,
      name: typeof v.app.name === "string" ? v.app.name : undefined,
    },
  };
};

export const parseCheckRunsResponse = (
  raw: string,
  commitSha: string,
  cmd = "gh api",
): CheckRunInfo[] => {
  return validate(raw, checkRunsSlurpSchema(commitSha), cmd);
};

export const fetchCheckRuns = (
  commitSha: string,
  owner = "floor",
  repo = "vlist",
): CheckRunInfo[] => {
  const cmd = `gh api --paginate --slurp repos/${owner}/${repo}/commits/${commitSha}/check-runs`;
  return read(cmd, checkRunsSlurpSchema(commitSha));
};

interface CheckRunWaitDependencies {
  readonly readChecks?: (commitSha: string) => readonly CheckRunInfo[];
  readonly wait?: (ms: number) => Promise<void>;
  readonly now?: () => number;
}

/** Wait for CI on the pinned main merge commit without relaxing its check gate. */
export const waitForCheckRuns = async (
  commitSha: string,
  { readChecks = fetchCheckRuns, wait = sleep, now = Date.now }: CheckRunWaitDependencies = {},
): Promise<readonly CheckRunInfo[]> => {
  const deadline = now() + MAIN_CHECK_WAIT_TIMEOUT_MS;
  let lastFailure: unknown;
  while (true) {
    if (lastFailure !== undefined && now() >= deadline) {
      throw new Error(
        `Timed out after ${MAIN_CHECK_WAIT_TIMEOUT_MS / 1000}s waiting for check runs on commit ${commitSha}. ${execErrorMessage(lastFailure)}. Re-run the same release command to resume.`,
      );
    }
    // Transport and schema errors are unreadable evidence, not pending CI.
    const runs = readChecks(commitSha);
    try {
      verifyCheckRuns(runs, commitSha);
      return runs;
    } catch (err: unknown) {
      // Only registration and unfinished jobs can become passing without intervention.
      // A terminal failure wins even when another job is still pending.
      const canWait = runs.every((run) =>
        run.app?.slug && (
          run.status === "queued" || run.status === "in_progress" ||
          (run.status === "completed" && run.conclusion === "success")
        ),
      );
      if (!canWait) throw err;
      lastFailure = err;
      const remaining = deadline - now();
      if (remaining > 0) await wait(Math.min(MAIN_CHECK_POLL_INTERVAL_MS, remaining));
    }
  }
};

export const parseCompareResponse = (
  raw: string,
  cmd: string,
): { status: CompareStatus; ahead_by: number; behind_by: number; merge_base_commit: { sha: string } } => {
  return validate(raw, compareSchema, cmd);
};

/** `git log --first-parent` lines: 40-hex oid, tab, subject. Empty means no commits. */
export const parseFirstParentLog = (raw: string): readonly MainLineCommit[] => {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  return trimmed.split("\n").map((line) => {
    const tab = line.indexOf("\t");
    if (tab !== 40) {
      throw new Error(`Malformed git log line: ${JSON.stringify(line)}`);
    }
    const oid = line.slice(0, tab);
    const subject = line.slice(tab + 1);
    if (!FULL_OID_RE.test(oid)) {
      throw new Error(`Malformed git log oid: ${JSON.stringify(oid)}`);
    }
    return { oid, subject };
  });
};

/** First-parent commits reachable from origin/main and not from the release merge. */
export const readCommitsAfterMerge = (mergeSha: string): readonly MainLineCommit[] => {
  if (!FULL_OID_RE.test(mergeSha)) {
    throw new Error(`Release merge ${mergeSha} is not a full oid`);
  }
  return read(`git log --first-parent --format=%H%x09%s ${mergeSha}..origin/main`, {
    kind: "text",
    name: "commits_after_merge",
    parse: (raw: string) => parseFirstParentLog(raw),
  });
};

/** True when oid is itself on origin/main's first-parent history. */
export const isOnFirstParentLine = (oid: string): boolean => {
  if (!FULL_OID_RE.test(oid)) return false;
  const line = read("git rev-list --first-parent origin/main", {
    kind: "text",
    name: "first_parent_line",
    parse: (raw: string) => raw.trim(),
  });
  if (line === "") return false;
  return line.split("\n").includes(oid);
};

/** True when `ancestor` is an ancestor of `descendant`, including when they are the same commit. Exit 1 is "no". */
export const commitDescendsFrom = (ancestor: string, descendant: string): boolean => {
  if (!FULL_OID_RE.test(ancestor) || !FULL_OID_RE.test(descendant)) return false;
  const cmd = `git merge-base --is-ancestor ${ancestor} ${descendant}`;
  try {
    execSync(cmd, {
      encoding: "utf8",
      stdio: ["pipe", "pipe", "pipe"],
      timeout: READ_COMMAND_TIMEOUT_MS,
    });
    return true;
  } catch (err: unknown) {
    const status = typeof err === "object" && err !== null && "status" in err
      ? (err as { status: unknown }).status
      : undefined;
    if (status === 1) return false;
    throw new Error(`Command failed [timeout ${READ_COMMAND_TIMEOUT_MS}ms] (${cmd}): ${execErrorMessage(err)}`);
  }
};

interface MainHistoryFacts {
  readonly commitsAfterMerge: readonly MainLineCommit[];
  readonly tagAtOnFirstParent?: boolean;
  readonly tagAtDescendsFromMerge?: boolean;
}

/** Fetch `origin/main` into its remote-tracking ref, then read the release merge's and `--at`'s place on it. */
const readMainHistoryFacts = (mergeSha: string, tagAt: string | null): MainHistoryFacts => {
  run(FETCH_ORIGIN_MAIN, { silent: true });
  const commitsAfterMerge = readCommitsAfterMerge(mergeSha);
  if (tagAt === null || !FULL_OID_RE.test(tagAt)) return { commitsAfterMerge };
  const tagAtOnFirstParent = isOnFirstParentLine(tagAt);
  const tagAtDescendsFromMerge = tagAtOnFirstParent && commitDescendsFrom(mergeSha, tagAt);
  return { commitsAfterMerge, tagAtOnFirstParent, tagAtDescendsFromMerge };
};

/**
 * History and `--at` facts. Main history is read from a fresh fetch, and read
 * again after the `--at` check-run read, so the history a tag decision uses
 * is never older than the last GitHub call before it.
 */
export const readTagTargetFacts = async (
  mergeSha: string,
  version: string,
  tagAt: string | null,
  waitForTargetChecks: boolean,
): Promise<MainHistoryFacts & {
  readonly packageVersionAtTagAt?: string | null;
  readonly tagAtCheckRuns?: readonly CheckRunInfo[];
}> => {
  const history = readMainHistoryFacts(mergeSha, tagAt);
  if (tagAt === null || !FULL_OID_RE.test(tagAt)) return history;
  const namingTheMerge = history.commitsAfterMerge.length > 0 && tagAt === mergeSha;
  if (history.tagAtOnFirstParent !== true || history.tagAtDescendsFromMerge !== true || namingTheMerge) {
    return history;
  }
  let packageVersionAtTagAt: string | null = null;
  try {
    packageVersionAtTagAt = readPackageVersionAtSha(tagAt);
  } catch {
    packageVersionAtTagAt = null;
  }
  if (packageVersionAtTagAt !== version) {
    return { ...history, packageVersionAtTagAt };
  }
  const tagAtCheckRuns = waitForTargetChecks ? await waitForCheckRuns(tagAt) : fetchCheckRuns(tagAt);
  // Main can move while the check runs are read: the decision reads the history after them.
  return { ...readMainHistoryFacts(mergeSha, tagAt), packageVersionAtTagAt, tagAtCheckRuns };
};

export const isCommitAncestorOfRemoteMain = (
  commitSha: string,
  owner = "floor",
  repo = "vlist",
): boolean => {
  const remoteMainSha = getRemoteBranchSha("main");
  if (!remoteMainSha) {
    throw new Error(`Could not determine remote main branch SHA via git ls-remote origin refs/heads/main`);
  }

  if (commitSha === remoteMainSha) {
    return true;
  }

  const cmd = `gh api repos/${owner}/${repo}/compare/${commitSha}...${remoteMainSha}`;
  const parsed = read(cmd, compareSchema);

  if (parsed.status === "identical") return true;
  if (parsed.status === "ahead" && parsed.behind_by === 0) {
    return parsed.merge_base_commit.sha === commitSha;
  }
  return false;
};

export const parseCommitParents = (raw: string, sha: string): readonly string[] => {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  const parents = trimmed.split(/\s+/);
  for (const parent of parents) {
    if (!/^[0-9a-f]{40}$/.test(parent)) {
      throw new Error(
        `Malformed git output for commit ${sha}: expected 40-hex parent SHAs, got ${JSON.stringify(parent)}`,
      );
    }
  }
  return parents;
};

export const commitParentsSchema: CustomJsonSchema<readonly string[]> = {
  kind: "custom-json",
  name: "commit_parents",
  parse: (data, cmd) => {
    const parents = (data as { parents?: unknown })?.parents;
    if (!Array.isArray(parents)) {
      throw new Error(`Invalid response from ${cmd}: expected an object with a 'parents' array`);
    }
    return parents.map((entry: unknown) => {
      const sha = (entry as { sha?: unknown })?.sha;
      if (typeof sha !== "string" || !/^[0-9a-f]{40}$/i.test(sha)) {
        throw new Error(`Invalid response from ${cmd}: a parent has no 40-hex sha`);
      }
      return sha;
    });
  },
};

/**
 * Parents of a commit: local git first, the GitHub API as the fallback. `null` when
 * neither can answer — the caller refuses on null rather than certifying a merge it
 * could not read.
 */
export const readCommitParents = (
  sha: string,
  owner = "floor",
  repo = "vlist",
): readonly string[] | null => {
  try {
    return read(`git show -s --format=%P ${sha}`, {
      kind: "text",
      name: "commit_parents_local",
      parse: (raw) => parseCommitParents(raw, sha),
    });
  } catch {
    try {
      return read(`gh api repos/${owner}/${repo}/commits/${sha}`, commitParentsSchema);
    } catch {
      return null;
    }
  }
};

/** Fresh head and merge commit of a pull request — the facts the pin is checked on. */
export const readPrPin = (
  prNumber: number,
): { headRefOid: string; mergeCommitOid: string | null } => {
  const pr = read(`gh pr view ${prNumber} --json headRefOid,mergeCommit`, prPinSchema) as {
    headRefOid: string;
    mergeCommit: { oid: string } | null;
  };
  return { headRefOid: pr.headRefOid, mergeCommitOid: pr.mergeCommit?.oid ?? null };
};

export const parsePrCandidate = (raw: unknown, cmd: string): PrInfo => {
  const v = validateValue(raw, prCandidateSchema, cmd);
  return {
    number: v.number,
    title: v.title,
    state: v.state,
    headRefName: v.headRefName,
    baseRefName: v.baseRefName,
    headRefOid: v.headRefOid,
    mergedAt: v.mergedAt ?? null,
    mergeCommitOid: v.mergeCommit?.oid ?? null,
    packageVersion: typeof v.packageVersion === "string" ? v.packageVersion : undefined,
  };
};

export const parsePrCandidatesResponse = (raw: string, cmd: string): PrInfo[] => {
  const list = validate(raw, prCandidateListSchema, cmd);
  if (list.length >= PR_QUERY_LIMIT) {
    throw new Error(
      `PR query (${cmd}) returned ${list.length} results, which reaches the limit (${PR_QUERY_LIMIT}). Cannot guarantee all matching candidates were examined.`,
    );
  }
  return list.map((item: any) => parsePrCandidate(item, cmd));
};

export const fetchPrCandidatesForBranches = (
  headBranch: string | null,
  baseBranch: string,
  state: "all" | "open" = "all",
): PrInfo[] => {
  const cmd = `gh pr list --state ${state}${headBranch ? ` --head ${headBranch}` : ""} --base ${baseBranch} --limit ${PR_QUERY_LIMIT} --json number,title,state,headRefName,baseRefName,headRefOid,mergedAt,mergeCommit`;
  const candidates = read<PrInfo[]>(cmd, {
    kind: "text",
    name: "release_pr_candidates",
    parse: raw => parsePrCandidatesResponse(raw, cmd),
  });
  return candidates
    .filter(pr => headBranch !== null || pr.headRefName.startsWith("chore/release-"))
    .map(pr => ({ ...pr, packageVersion: readPackageVersionAtSha(pr.headRefOid) }));
};

export const fetchPrCandidates = (
  sourceBranch: ReleaseBranch,
  releaseBranch: string,
): PrInfo[] => {
  const sourceCandidates = fetchPrCandidatesForBranches(releaseBranch, sourceBranch);
  if (sourceBranch === "main") {
    const otherReleases = fetchPrCandidatesForBranches(null, "main", "open")
      .filter(pr => pr.headRefName.startsWith("chore/release-") && pr.headRefName !== releaseBranch);
    return [...sourceCandidates, ...otherReleases];
  }
  const mainCandidates = fetchPrCandidatesForBranches(sourceBranch, "main");
  return [...sourceCandidates, ...mainCandidates];
};

const waitForPrMerge = async (
  prNumber: number,
  description: string,
  targetVersion: string,
  pinnedHead: string,
): Promise<void> => {
  log(`Waiting for PR #${prNumber} (${description}) to be merged (CI must pass)...`);
  log(`  ${pinMergeInstruction(prNumber, pinnedHead)}`);
  for (let i = 0; i < 60; i++) {
    await sleep(10_000);
    const { state: prState } = read(`gh pr view ${prNumber} --json state`, prStateSchema);
    if (prState === "MERGED") {
      console.log(`\n  ✓ PR #${prNumber} merged`);
      return;
    }
    process.stdout.write(".");
  }
  throw new Error(pinMergeTimeoutMessage(prNumber, description, targetVersion, pinnedHead));
};

/**
 * After a PR into the source branch merges: re-read it and refuse anything but a merge
 * commit pinned to the head. `pushedHead` is the commit this run pushed, when it pushed
 * one — the resume path has none, so it checks the shape alone.
 */
const verifySourcePrPin = (
  prNumber: number,
  description: string,
  pushedHead: string | null,
): void => {
  const fresh = readPrPin(prNumber);
  assertPinnedMerge({
    prNumber,
    description,
    headRefOid: fresh.headRefOid,
    mergeCommitOid: fresh.mergeCommitOid,
    parents: fresh.mergeCommitOid ? readCommitParents(fresh.mergeCommitOid) : null,
    pushedHead,
  });
  console.log(`  ✓ PR #${prNumber} merged as a merge commit pinned to ${fresh.headRefOid}`);
};

// =============================================================================
// Main Orchestration
// =============================================================================

const main = async (): Promise<void> => {
  let args: ReleaseArgs;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err: unknown) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }

  step(1, "Checking release state and preconditions...");

  let oldVersion: string;
  let newVersion: string;
  let sourceBranch: ReleaseBranch;
  let releaseBranch: string;
  const currentBranch = read("git branch --show-current", {
    kind: "text",
    name: "git_current_branch",
    parse: (raw) => raw.trim(),
  });

  try {
    const initialSource: ReleaseBranch =
      args.kind === "exact"
        ? resolveSourceBranch(args.version, args.from)
        : (args.from ?? (currentBranch === "v2" ? "v2" : "main"));
    const onReleaseBranch =
      args.kind === "exact"
        ? currentBranch === releaseBranchFor(args.version)
        : currentBranch.startsWith("chore/release-");
    oldVersion = read(
      onReleaseBranch ? "cat package.json" : `git show origin/${initialSource}:package.json`,
      packageJsonSchema,
    ).version;
    const currentRemoteTagSha = getRemoteTag(oldVersion);
    const isCurrentUntagged = currentRemoteTagSha === null;

    newVersion = resolveNewVersion(oldVersion, args, {
      allowSame: true,
      isCurrentUntagged: isCurrentUntagged && args.kind === "bump",
    });
    sourceBranch = resolveSourceBranch(newVersion, args.from);
    releaseBranch = releaseBranchFor(newVersion);

    if (!args.dryRun && !args.tag) {
      assertCurrentBranch(currentBranch, sourceBranch, newVersion);
    }
  } catch (err: unknown) {
    console.error(`  ✗ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  const remoteTagSha = getRemoteTag(newVersion);
  const localTagSha = getLocalTag(newVersion);
  const remoteBranchExists = checkRemoteBranchExists(releaseBranch);
  const remoteSourceSha = getRemoteBranchSha(sourceBranch);
  const originSourceVersion = remoteSourceSha ? readPackageVersionAtSha(remoteSourceSha) : null;

  let releaseBranchCommitVersion: string | null = null;
  let isReleaseBranchPushed: boolean | undefined = undefined;
  if (currentBranch === releaseBranch) {
    try {
      releaseBranchCommitVersion = readPackageVersionAtSha("HEAD");
    } catch {
      releaseBranchCommitVersion = null;
    }
    const localHeadSha = run("git rev-parse HEAD", { silent: true });
    const remoteReleaseBranchSha = getRemoteBranchSha(releaseBranch);
    isReleaseBranchPushed = remoteReleaseBranchSha === localHeadSha;
  }

  const candidates = fetchPrCandidates(sourceBranch, releaseBranch);
  const sourcePr = selectPullRequest(candidates, releaseBranch, sourceBranch, newVersion);
  const mainPr = selectPullRequest(candidates, sourceBranch === "main" ? releaseBranch : sourceBranch, "main", newVersion);
  const blockingPr = detectBlockingPr(candidates, sourceBranch, newVersion);

  let isMergeCommitAncestor: boolean | undefined;
  let packageVersionAtMergeSha: string | null | undefined;
  let checkRuns: readonly CheckRunInfo[] | undefined;
  let checkRunsEvidence = "";
  let mainPrMergeParents: readonly string[] | null | undefined;
  let sourcePrMergeParents: readonly string[] | null | undefined;
  const mergeSha = mainPr?.mergeCommitOid;
  const tagAt = args.at ?? null;

  let commitsAfterMerge: readonly MainLineCommit[] | undefined;
  let tagAtOnFirstParent: boolean | undefined;
  let tagAtDescendsFromMerge: boolean | undefined;
  let packageVersionAtTagAt: string | null | undefined;
  let tagAtCheckRuns: readonly CheckRunInfo[] | undefined;

  // Before the tag facts, so their history is the last read before the decision.
  if (sourcePr?.state === "MERGED" && sourcePr.mergeCommitOid) {
    sourcePrMergeParents = readCommitParents(sourcePr.mergeCommitOid);
  }

  if (mainPr?.state === "MERGED" && mergeSha) {
    mainPrMergeParents = readCommitParents(mergeSha);
    isMergeCommitAncestor = isCommitAncestorOfRemoteMain(mergeSha);
    packageVersionAtMergeSha = readPackageVersionAtSha(mergeSha);
    // `--at` supplies the check gate. The merge's checks stay the gate only
    // when that merge is the commit we would tag.
    const gateIsMerge = tagAt === null;
    const canWaitForChecks = gateIsMerge && !args.dryRun && !remoteTagSha &&
      isMergeCommitAncestor && packageVersionAtMergeSha === newVersion;
    if (canWaitForChecks) {
      assertPinnedMerge({
        prNumber: mainPr.number,
        description: `${mainPr.headRefName} → ${mainPr.baseRefName}`,
        headRefOid: mainPr.headRefOid,
        mergeCommitOid: mergeSha,
        parents: mainPrMergeParents,
      });
      log(`Waiting up to 10 minutes for check runs on main merge commit ${mergeSha}...`);
    }
    if (gateIsMerge) {
      checkRuns = canWaitForChecks ? await waitForCheckRuns(mergeSha) : fetchCheckRuns(mergeSha);
      try {
        const verified = verifyCheckRuns(checkRuns, mergeSha);
        checkRunsEvidence = verified.formattedEvidence;
      } catch (err: unknown) {
        if (args.tag) throw err;
        checkRunsEvidence = checkRuns.map((r) => `${r.name} (${r.conclusion ?? r.status})`).join(", ");
      }
    } else {
      // The --at commit is the check gate and the check evidence; the merge's
      // endpoint is not read, so its outage cannot block a green --at.
      checkRunsEvidence = `not read (--at ${tagAt} is the check gate)`;
    }

    // After check verification, so a main that moved during the wait is the
    // history the decision reads. The refspec writes origin/main itself.
    const facts = await readTagTargetFacts(mergeSha, newVersion, tagAt, !args.dryRun && args.tag === true);
    commitsAfterMerge = facts.commitsAfterMerge;
    tagAtOnFirstParent = facts.tagAtOnFirstParent;
    tagAtDescendsFromMerge = facts.tagAtDescendsFromMerge;
    packageVersionAtTagAt = facts.packageVersionAtTagAt;
    tagAtCheckRuns = facts.tagAtCheckRuns;
  }

  let state: ReleaseState;
  try {
    state = detectReleaseState({
      currentVersion: oldVersion,
      targetVersion: newVersion,
      remoteTagSha,
      localTagSha,
      sourceBranch,
      currentBranch,
      sourcePr,
      mainPr,
      blockingPr,
      remoteBranchExists,
      isMergeCommitAncestor,
      packageVersionAtMergeSha,
      checkRuns,
      mainPrMergeParents,
      sourcePrMergeParents,
      originSourceVersion,
      releaseBranchCommitVersion,
      isReleaseBranchPushed,
      tag: args.tag,
      commitsAfterMerge,
      tagAt,
      tagAtOnFirstParent,
      tagAtDescendsFromMerge,
      packageVersionAtTagAt,
      tagAtCheckRuns,
    });
  } catch (err: unknown) {
    console.error(`  ✗ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }

  let tagSha: string | null = mergeSha ?? null;
  if ((state === "tag-release" || state === "push-local-tag") && mergeSha) {
    tagSha = resolveTagTarget(mergeSha, {
      currentVersion: oldVersion,
      targetVersion: newVersion,
      remoteTagSha,
      localTagSha,
      commitsAfterMerge,
      tagAt,
      tagAtOnFirstParent,
      tagAtDescendsFromMerge,
      packageVersionAtTagAt,
      tagAtCheckRuns,
    });
  }

  const evidence: string[] = [];
  if (remoteTagSha) {
    evidence.push(`Remote tag v${newVersion} exists (${remoteTagSha})`);
  } else {
    evidence.push(`Remote tag v${newVersion}: not found`);
  }
  if (localTagSha) {
    evidence.push(`Local tag v${newVersion} exists (${localTagSha})`);
  } else {
    evidence.push(`Local tag v${newVersion}: not found`);
  }
  if (sourcePr) {
    evidence.push(
      `Pull request #${sourcePr.number} (${sourcePr.headRefName} → ${sourcePr.baseRefName}, ${newVersion}) is ${sourcePr.state.toLowerCase()}` +
        (sourcePr.headRefOid ? ` (head: ${sourcePr.headRefOid.slice(0, 8)})` : ""),
    );
  }
  if (mainPr) {
    evidence.push(
      `Pull request #${mainPr.number} (${mainPr.headRefName} → ${mainPr.baseRefName}, ${newVersion}) is ${mainPr.state.toLowerCase()}` +
        (mainPr.state === "OPEN" ? ": wait for it to merge" : "") +
        (mainPr.headRefOid ? ` (head: ${mainPr.headRefOid.slice(0, 8)})` : ""),
    );
    if (mainPr.state === "MERGED" && mergeSha) {
      evidence.push(`Merge commit: ${mergeSha} (ancestor of origin/main: ${isMergeCommitAncestor ? "yes" : "no"})`);
      evidence.push(`package.json at merge commit: v${packageVersionAtMergeSha}`);
      evidence.push(`Check runs on merge commit: ${checkRunsEvidence}`);
      if (tagAt !== null && tagAtCheckRuns) {
        const atEvidence = tagAtCheckRuns.map((r) => `${r.name} (${r.conclusion ?? r.status})`).join(", ");
        evidence.push(`Check runs on --at commit ${tagAt}: ${atEvidence}`);
      }
    }
  }

  if (args.dryRun) {
    // The dry run refuses what the live run would refuse, before printing a plan.
    if (state === "create-source-pr" && currentBranch !== releaseBranch) {
      try {
        const changelog = read(`git show origin/${sourceBranch}:CHANGELOG.md`, {
          kind: "text",
          name: "source_changelog",
          trim: false,
          parse: (raw) => raw,
        });
        assertUnreleasedReady(changelog);
      } catch (err: unknown) {
        console.error(`  ✗ ${err instanceof Error ? err.message : String(err)}`);
        process.exit(1);
      }
    }
    const plan = planRelease({
      targetVersion: newVersion,
      sourceBranch,
      currentBranch,
      state,
      tag: args.tag,
      verifiedSha: tagSha,
      tagAt,
      remoteTagSha,
      localTagSha,
      sourcePr,
      mainPr,
      isReleaseBranchPushed,
      ...(args.signature === undefined ? {} : { signature: args.signature }),
      ...(args.wait === true ? { wait: true } : {}),
    });
    console.log(formatReleasePlan(newVersion, sourceBranch, state, plan, { evidence }));
    return;
  }

  const status = run("git status --porcelain", { silent: true });
  if (status) {
    console.error(`  ✗ Working tree is not clean — commit or stash changes first`);
    process.exit(1);
  }

  if (state === "already-tagged") {
    console.log(`  ✓ v${newVersion} is already released at verified commit ${remoteTagSha}.`);
    return;
  }

  const resolveFreshTagTarget = async (): Promise<string> => {
    if (!mergeSha) throw new Error(`Cannot tag v${newVersion}: no commit to tag`);
    // Its last read is a fetch of main after every GitHub call, and only local
    // git runs between it and the tag push.
    const facts = await readTagTargetFacts(mergeSha, newVersion, tagAt, false);
    const fresh = resolveTagTarget(mergeSha, {
      currentVersion: oldVersion,
      targetVersion: newVersion,
      remoteTagSha,
      localTagSha,
      commitsAfterMerge: facts.commitsAfterMerge,
      tagAt,
      tagAtOnFirstParent: facts.tagAtOnFirstParent,
      tagAtDescendsFromMerge: facts.tagAtDescendsFromMerge,
      packageVersionAtTagAt: facts.packageVersionAtTagAt,
      tagAtCheckRuns: facts.tagAtCheckRuns,
    });
    if (fresh !== tagSha) {
      throw new Error(
        `Cannot tag v${newVersion}: freshly fetched origin/main resolves to ${fresh}, not ${tagSha}`,
      );
    }
    return fresh;
  };

  if (args.tag) {
    if (state === "push-local-tag") {
      await resolveFreshTagTarget();
      step(2, `Pushing existing verified tag v${newVersion}...`);
      run(`git push origin v${newVersion}`);
      console.log(`  ✓ Tag v${newVersion} pushed — publish workflow triggered`);
      log(`Done! v${newVersion} is publishing to npm.`);
      log(`Monitor: https://github.com/floor/vlist/actions`);
      return;
    }
    if (state === "tag-release") {
      const fresh = await resolveFreshTagTarget();
      step(2, `Tagging v${newVersion} at verified commit ${fresh} and pushing...`);
      run(`git tag -a v${newVersion} ${fresh} -m v${newVersion}`);
      run(`git push origin v${newVersion}`);
      console.log(`  ✓ Tag v${newVersion} pushed — publish workflow triggered`);
      log(`Done! v${newVersion} is publishing to npm.`);
      log(`Monitor: https://github.com/floor/vlist/actions`);
      return;
    }
    console.error(`  ✗ Cannot tag v${newVersion}: state is ${state}`);
    process.exit(1);
  }

  if (state === "tag-release") {
    const again = tagAt
      ? `bun run release ${newVersion} --tag --at ${tagAt}`
      : `bun run release ${newVersion} --tag`;
    console.log(`  ✓ Main pull request #${mainPr?.number} is merged and verified at ${tagSha}.`);
    console.log(`\nNext step to create and push the tag:\n  ${again}`);
    return;
  }
  if (state === "push-local-tag") {
    const again = tagAt
      ? `bun run release ${newVersion} --tag --at ${tagAt}`
      : `bun run release ${newVersion} --tag`;
    console.log(`  ✓ Local tag v${newVersion} is verified at ${tagSha}.`);
    console.log(`\nNext step to push the tag:\n  ${again}`);
    return;
  }

  let mainPrNumber: number | undefined;
  const mainHead = sourceBranch === "main" ? releaseBranch : sourceBranch;

  // ── Step 1: Release commit on chore/release-X.Y.Z & PR into sourceBranch ──
  if (state === "create-source-pr") {
    if (currentBranch === releaseBranch) {
      if (isReleaseBranchPushed === false) {
        step(2, `Pushing release branch ${releaseBranch}...`);
        run(`git push origin ${releaseBranch}`);
        console.log(`  ✓ Pushed to ${releaseBranch}`);
      }
    } else {
      const localBranchExists = run(`git branch --list ${releaseBranch}`, { silent: true });
      if (localBranchExists) {
        console.error(
          `  ✗ Local branch ${releaseBranch} already exists from an earlier run.\n` +
            `    Switch to it (\`git checkout ${releaseBranch}\`) to continue, or delete it (\`git branch -D ${releaseBranch}\`) to restart from ${sourceBranch}.`,
        );
        process.exit(1);
      }

      run(`git fetch origin ${sourceBranch}`, { silent: true });

      // Refuse before cutting the branch, so a release with no notes never
      // leaves a half-written release branch behind.
      const changelog = read(`git show origin/${sourceBranch}:CHANGELOG.md`, {
        kind: "text",
        name: "source_changelog",
        trim: false,
        parse: (raw) => raw,
      });
      assertUnreleasedReady(changelog);

      step(2, `Creating release branch ${releaseBranch} and opening PR into ${sourceBranch}...`);

      run(`git checkout -b ${releaseBranch} origin/${sourceBranch}`);

      const pkgContent = read("cat package.json", { kind: "text", name: "cat_package_json", parse: (raw) => raw });
      const { version: sourceVersion } = validate(pkgContent, packageJsonSchema, "package.json");
      await Bun.write("package.json", bumpPackageVersion(pkgContent, newVersion));
      console.log(`  ✓ package.json: ${sourceVersion} → ${newVersion}`);

      await Bun.write("CHANGELOG.md", rollChangelog(changelog, newVersion, utcDateStamp(new Date())));
      console.log(`  ✓ CHANGELOG.md: [Unreleased] rolled into [${newVersion}]`);

      console.log("  Running bun run size...");
      let sizeOutput = "";
      try {
        sizeOutput = run("bun run size", { silent: true, timeout: SIZE_MEASURE_TIMEOUT_MS });
      } catch (err: unknown) {
        console.error(
          `  ✗ bun run size failed — a bundle is over its budget or did not build. Never raise a budget; fix the size first.\n    ${execErrorMessage(err)}`,
        );
        process.exit(1);
      }
      const sizes = parseSizeOutput(sizeOutput);
      for (const name of README_FILES) {
        const before = await Bun.file(name).text();
        const refreshed = refreshReadmeSizes(
          updateReadmeVersion(before, newVersion, name),
          sizes,
          name,
        );
        if (refreshed !== before) {
          await Bun.write(name, refreshed);
        }
      }
      console.log(`  ✓ README.md + npm-readme.md: version v${newVersion}, size rows refreshed`);

      run(`git add package.json README.md npm-readme.md CHANGELOG.md`);
      run(releaseCommitCommand(newVersion, args.signature));
      run(`git push origin ${releaseBranch}`);
      console.log(`  ✓ Pushed to ${releaseBranch}`);
    }

    // The branch is pushed: HEAD is the release commit this run stands behind, and the
    // operator's merge (or the one --wait polls for) must be pinned to exactly that commit.
    const pushedHead = run("git rev-parse HEAD", { silent: true });
    const prUrl = run(
      releaseSourcePrCommand(sourceBranch, releaseBranch, newVersion, args.signature),
      { silent: true },
    );
    const prNumber = parseInt(prUrl.split("/").pop() ?? "0", 10);
    console.log(`  ✓ PR #${prNumber} created: ${prUrl}`);
    if (args.wait !== true) {
      console.log(`\nNext step, after the operator's pinned merge:\n  ${releaseNextStep(newVersion, sourceBranch, sourceBranch === "main", args.signature)}`);
      return;
    }

    await waitForPrMerge(prNumber, `${releaseBranch} → ${sourceBranch}`, newVersion, pushedHead);
    verifySourcePrPin(prNumber, `${releaseBranch} → ${sourceBranch}`, pushedHead);
    if (sourceBranch === "main") mainPrNumber = prNumber;
  } else if (state === "await-source-pr") {
    const prNumber = sourcePr!.number;
    if (args.wait !== true) {
      console.log(`  ✓ PR #${prNumber} is already open.`);
      console.log(`\nNext step, after the operator's pinned merge:\n  ${releaseNextStep(newVersion, sourceBranch, sourceBranch === "main", args.signature)}`);
      return;
    }
    await waitForPrMerge(
      prNumber,
      `${releaseBranch} → ${sourceBranch}`,
      newVersion,
      sourcePr!.headRefOid,
    );
    verifySourcePrPin(prNumber, `${releaseBranch} → ${sourceBranch}`, null);
    if (sourceBranch === "main") mainPrNumber = prNumber;
  }

  // ── Step 2: PR source → main ───────────────────────────────────────────────
  if (sourceBranch !== "main" && (state === "create-source-pr" || state === "await-source-pr" || state === "create-main-pr")) {
    run(`git fetch origin ${sourceBranch}`, { silent: true });
    step(3, `Creating PR ${mainHead} → main...`);

    const prUrl = run(
      releaseMainPrCommand(sourceBranch, newVersion, args.signature),
      { silent: true },
    );
    mainPrNumber = parseInt(prUrl.split("/").pop() ?? "0", 10);
    console.log(`  ✓ PR #${mainPrNumber} created: ${prUrl}`);
    if (args.wait !== true) {
      console.log(`\nNext step, after the operator's pinned merge:\n  ${releaseNextStep(newVersion, sourceBranch, true, args.signature)}`);
      return;
    }

    const freshMainPin = readPrPin(mainPrNumber);
    await waitForPrMerge(
      mainPrNumber,
      `${mainHead} → main`,
      newVersion,
      freshMainPin.headRefOid,
    );
  } else if (state === "await-main-pr") {
    mainPrNumber = mainPr!.number;
    if (args.wait !== true) {
      console.log(`  ✓ PR #${mainPrNumber} is already open.`);
      console.log(`\nNext step, after the operator's pinned merge:\n  ${releaseNextStep(newVersion, sourceBranch, true, args.signature)}`);
      return;
    }
    await waitForPrMerge(mainPrNumber, `${mainHead} → main`, newVersion, mainPr!.headRefOid);
  }

  // ── Step 3: Verify and prompt for tag ───────────────────────────────────────
  step(4, `Verifying merge commit and checks on main...`);
  if (mainPrNumber === undefined) {
    throw new Error(`No pull request ${mainHead} → main to verify (state: ${state})`);
  }
  const freshMainPin = readPrPin(mainPrNumber);
  const freshMergeSha = freshMainPin.mergeCommitOid;
  if (!freshMergeSha) {
    console.error(`\n  ✗ PR #${mainPrNumber} has no merge commit — it is not merged`);
    process.exit(1);
  }
  assertPinnedMerge({
    prNumber: mainPrNumber,
    description: `${mainHead} → main`,
    headRefOid: freshMainPin.headRefOid,
    mergeCommitOid: freshMergeSha,
    parents: readCommitParents(freshMergeSha),
  });
  if (!isCommitAncestorOfRemoteMain(freshMergeSha)) {
    console.error(`\n  ✗ Merge commit ${freshMergeSha} is not an ancestor of origin/main`);
    process.exit(1);
  }
  const pkgVer = readPackageVersionAtSha(freshMergeSha);
  if (pkgVer !== newVersion) {
    console.error(`\n  ✗ package.json at merge commit ${freshMergeSha} is v${pkgVer}, not target v${newVersion}`);
    process.exit(1);
  }
  log(`Waiting up to 10 minutes for check runs on main merge commit ${freshMergeSha}...`);
  await waitForCheckRuns(freshMergeSha);

  console.log(`  ✓ Merge commit ${freshMergeSha} verified with all passing checks.`);
  console.log(`\nNext step to create and push the tag:\n  bun run release ${newVersion} --tag`);
};

if (import.meta.main) {
  main().catch((err: unknown) => {
    console.error(`\n✗ ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
}
