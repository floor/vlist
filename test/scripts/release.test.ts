/**
 * vlist — Release script
 *
 * The 3.x line releases from `main` and the 2.x line stays on `v2`.
 * These tests pin the branch derivation, the explicit stable release of a
 * prerelease, and the README rewrite — so cutting 3.0.0 cannot fail at the
 * first guard again, and cannot happen by a bare `bun run release` either.
 */

import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  USAGE,
  assertCurrentBranch,
  assertPinnedMerge,
  assertStableRelease,
  bumpVersion,
  compareVersions,
  currentBranchLabel,
  detectBlockingPr,
  detectReleaseState,
  execErrorMessage,
  formatReleasePlan,
  parseArgs,
  parseLsRemoteTags,
  parseVersion,
  pinMergeCommand,
  pinMergeInstruction,
  pinMergeTimeoutMessage,
  planRelease,
  releaseBranchFor,
  resolveNewVersion,
  resolveSourceBranch,
  selectPullRequest,
  sourceBranchFor,
  SIZE_ROW_SCENARIOS,
  bumpPackageVersion,
  parseSizeOutput,
  refreshReadmeSizes,
  rollChangelog,
  releaseCommitCommand,
  releaseSourcePrCommand,
  updateReadmeVersion,
  updateReadmeVersions,
  utcDateStamp,
  verifyCheckRuns,
  waitForCheckRuns,
  MAIN_CHECK_WAIT_TIMEOUT_MS,
  MAIN_CHECK_POLL_INTERVAL_MS,
  validate,
  validateValue,
  read,
  mergeCommitOidSchema,
  prCandidateSchema,
  prCandidateListSchema,
  prStateSchema,
  prMergeCommitSchema,
  checkRunAppSchema,
  checkRunItemSchema,
  checkRunsPageSchema,
  compareSchema,
  packageJsonSchema,
  ghContentSchema,
} from "../../scripts/release";
import * as releaseMod from "../../scripts/release";
import type { CheckRunInfo } from "../../scripts/release";

const parseCheckRunsResponse: any = (releaseMod as any).parseCheckRunsResponse;
const parseCheckRunItem: any = (releaseMod as any).parseCheckRunItem;
const parseRemoteBranchSha: any = (releaseMod as any).parseRemoteBranchSha;
const parsePrCandidate: any = (releaseMod as any).parsePrCandidate;
const parsePrCandidatesResponse: any = (releaseMod as any).parsePrCandidatesResponse;
const parseCompareResponse: any = (releaseMod as any).parseCompareResponse;
const parsePackageJsonVersion: any = (releaseMod as any).parsePackageJsonVersion;

describe("parseVersion", () => {
  it("parses a stable version", () => {
    expect(parseVersion("2.8.1")).toEqual({
      major: 2,
      minor: 8,
      patch: 1,
      prerelease: null,
    });
  });

  it("parses a prerelease suffix", () => {
    expect(parseVersion("3.0.0-next.2")).toEqual({
      major: 3,
      minor: 0,
      patch: 0,
      prerelease: "next.2",
    });
  });

  it("rejects a non-semver string", () => {
    expect(() => parseVersion("v3.0.0")).toThrow("Invalid version 'v3.0.0'");
    expect(() => parseVersion("3")).toThrow("Invalid version '3'");
  });
});

describe("bumpVersion", () => {
  it("increments a stable patch, minor, and major", () => {
    expect(bumpVersion("2.8.1", "patch")).toBe("2.8.2");
    expect(bumpVersion("2.8.1", "minor")).toBe("2.9.0");
    expect(bumpVersion("2.8.1", "major")).toBe("3.0.0");
  });

  it("refuses to bump a prerelease and names the explicit command", () => {
    for (const part of ["patch", "minor", "major"] as const) {
      expect(() => bumpVersion("3.0.0-next.2", part)).toThrow(
        "v3.0.0-next.2 is a prerelease; name the stable release explicitly: bun run release 3.0.0",
      );
    }
  });
});

describe("compareVersions", () => {
  it("orders by major, minor, then patch", () => {
    expect(compareVersions("3.0.0", "2.8.1")).toBeGreaterThan(0);
    expect(compareVersions("2.9.0", "2.10.0")).toBeLessThan(0);
    expect(compareVersions("2.8.1", "2.8.1")).toBe(0);
  });

  it("puts a stable version above its own prereleases", () => {
    expect(compareVersions("3.0.0", "3.0.0-next.2")).toBeGreaterThan(0);
    expect(compareVersions("3.0.0-next.2", "3.0.0")).toBeLessThan(0);
    expect(compareVersions("2.8.1", "3.0.0-next.2")).toBeLessThan(0);
  });
});

describe("sourceBranchFor", () => {
  it("sends 2.x through v2 and 3.x through main", () => {
    expect(sourceBranchFor("2.8.1")).toBe("v2");
    expect(sourceBranchFor("2.8.2")).toBe("v2");
    expect(sourceBranchFor("3.0.0")).toBe("main");
    expect(sourceBranchFor("3.0.0-next.2")).toBe("main");
    expect(sourceBranchFor("4.0.0")).toBe("main");
  });
});

describe("resolveSourceBranch", () => {
  it("derives the branch when --from is omitted", () => {
    expect(resolveSourceBranch("3.0.0", null)).toBe("main");
    expect(resolveSourceBranch("2.8.2", null)).toBe("v2");
  });

  it("accepts --from when it matches the derived branch", () => {
    expect(resolveSourceBranch("3.0.0", "main")).toBe("main");
    expect(resolveSourceBranch("2.8.2", "v2")).toBe("v2");
  });

  it("refuses to cut 3.x from v2 or 2.x from main", () => {
    expect(() => resolveSourceBranch("3.0.0", "v2")).toThrow(
      "v3.0.0 releases from 'main', not 'v2'",
    );
    expect(() => resolveSourceBranch("2.8.2", "main")).toThrow(
      "v2.8.2 releases from 'v2', not 'main'",
    );
  });
});

describe("assertCurrentBranch", () => {
  it("accepts a feature branch or detached HEAD for a main release", () => {
    expect(() => assertCurrentBranch("chore/main-only", "main", "3.3.5")).not.toThrow();
    expect(() => assertCurrentBranch("", "main", "3.3.5")).not.toThrow();
  });

  it("retains the v2 source guard for 2.x preparation", () => {
    expect(() => assertCurrentBranch("v2", "v2", "2.8.2")).not.toThrow();
    expect(() => assertCurrentBranch("feature", "v2", "2.8.2")).toThrow("Must be on v2");
  });

  it("names detached HEAD when the v2 guard refuses", () => {
    expect(currentBranchLabel("")).toBe("detached HEAD");
    expect(() => assertCurrentBranch("", "v2", "2.8.2")).toThrow("currently on 'detached HEAD'");
  });
});

describe("assertStableRelease", () => {
  it("allows a stable cut", () => {
    expect(() => assertStableRelease("3.0.0")).not.toThrow();
  });

  it("rejects tagging a prerelease through the release script", () => {
    expect(() => assertStableRelease("3.0.0-next.3")).toThrow(
      "bun run release cuts a stable version; prereleases are tagged by hand",
    );
  });
});

describe("resolveNewVersion", () => {
  it("defaults a 2.x patch bump", () => {
    expect(resolveNewVersion("2.8.1", { kind: "bump", bumpType: "patch", from: null })).toBe(
      "2.8.2",
    );
  });

  it("will not cut 3.0.0 from a bare bump on a prerelease", () => {
    expect(() =>
      resolveNewVersion("3.0.0-next.2", { kind: "bump", bumpType: "patch", from: null }),
    ).toThrow("name the stable release explicitly");
  });

  it("refuses a version that is not above the current one", () => {
    expect(() => resolveNewVersion("2.8.1", { kind: "exact", version: "2.8.1", from: null })).toThrow(
      "v2.8.1 is not above the current v2.8.1",
    );
    expect(() => resolveNewVersion("2.8.1", { kind: "exact", version: "2.8.0", from: null })).toThrow(
      "is not above",
    );
  });

  it("accepts an exact stable version", () => {
    expect(resolveNewVersion("3.0.0-next.2", { kind: "exact", version: "3.0.0", from: "main" })).toBe(
      "3.0.0",
    );
  });

  it("rejects an exact prerelease", () => {
    expect(() =>
      resolveNewVersion("3.0.0-next.2", { kind: "exact", version: "3.0.0-next.3", from: null }),
    ).toThrow("bun run release cuts a stable version; prereleases are tagged by hand");
  });
});

describe("parseArgs", () => {
  it("defaults to a patch bump with no --from", () => {
    expect(parseArgs([])).toEqual({ kind: "bump", bumpType: "patch", from: null, dryRun: false, tag: false });
  });

  it("parses bump types and --from in either order", () => {
    expect(parseArgs(["minor"])).toEqual({ kind: "bump", bumpType: "minor", from: null, dryRun: false, tag: false });
    expect(parseArgs(["major", "--from", "main"])).toEqual({
      kind: "bump",
      bumpType: "major",
      from: "main",
      dryRun: false,
      tag: false,
    });
    expect(parseArgs(["--from", "v2", "patch"])).toEqual({
      kind: "bump",
      bumpType: "patch",
      from: "v2",
      dryRun: false,
      tag: false,
    });
    expect(parseArgs(["--from=main"])).toEqual({ kind: "bump", bumpType: "patch", from: "main", dryRun: false, tag: false });
  });

  it("parses an exact version", () => {
    expect(parseArgs(["3.0.0"])).toEqual({ kind: "exact", version: "3.0.0", from: null, dryRun: false, tag: false });
    expect(parseArgs(["3.0.0", "--from", "main"])).toEqual({
      kind: "exact",
      version: "3.0.0",
      from: "main",
      dryRun: false,
      tag: false,
    });
  });

  it("parses one --signature line and leaves the flag off when it is absent", () => {
    expect(parseArgs(["3.8.13", "--from", "main", "--signature", "Agent: Example"])).toMatchObject({
      kind: "exact",
      version: "3.8.13",
      from: "main",
      signature: "Agent: Example",
    });
    expect(parseArgs(["3.8.13", "--signature=Agent: Example"])).toMatchObject({
      signature: "Agent: Example",
    });
    expect(parseArgs(["3.8.13"])).not.toHaveProperty("signature");
    expect(releaseCommitCommand("3.8.13")).toBe('git commit -m "chore(release): v3.8.13"');
    expect(releaseCommitCommand("3.8.13", "Agent: O'Brien")).toContain(`'Agent: O'\\''Brien'`);
    expect(releaseSourcePrCommand("main", "chore/release-3.8.13", "3.8.13")).toBe(
      'gh pr create --base main --head chore/release-3.8.13 --title "chore(release): v3.8.13" --body "Release commit for v3.8.13."',
    );
    expect(releaseSourcePrCommand("main", "chore/release-3.8.13", "3.8.13", "Agent: Example").endsWith("Agent: Example'")).toBe(true);
    expect(() => parseArgs(["3.8.13", "--signature"])).toThrow(USAGE);
    expect(() => parseArgs(["3.8.13", "--signature", ""])).toThrow(USAGE);
    expect(() => parseArgs(["3.8.13", "--signature", "Agent\nExample"])).toThrow(USAGE);
    expect(() => parseArgs(["3.8.13", "--signature", "Agent: Example "])).toThrow(
      "--signature must not have leading or trailing whitespace",
    );
    expect(() => parseArgs(["3.8.13", "--signature", " Agent: Example"])).toThrow(
      "--signature must not have leading or trailing whitespace",
    );
  });

  it("carries --signature onto the v2-to-main PR and the follow-up release command", () => {
    const promotion = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      state: "create-main-pr",
      signature: "Agent: Example",
    });
    const create = promotion.map((step) => step.command).find((command) => command?.includes("gh pr create --base main"));
    expect(create).toBeDefined();
    const body = create!.slice(create!.indexOf("--body ") + "--body ".length).replace(/^['"]|['"]$/g, "");
    expect(body.endsWith("\nAgent: Example")).toBe(true);
    expect(body.startsWith("Version bump to v2.8.3.")).toBe(true);

    const follow = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      state: "create-source-pr",
      signature: "Agent: Example",
    });
    expect(follow.some((step) => step.description.includes("bun run release 2.8.3 --from v2 --signature 'Agent: Example'"))).toBe(true);
  });

  it("parses --tag flag", () => {
    expect(parseArgs(["--tag"])).toEqual({
      kind: "bump",
      bumpType: "patch",
      from: null,
      dryRun: false,
      tag: true,
    });
    expect(parseArgs(["3.1.3", "--tag"])).toEqual({
      kind: "exact",
      version: "3.1.3",
      from: null,
      dryRun: false,
      tag: true,
    });
    expect(parseArgs(["3.1.3", "--tag", "--dry-run"])).toEqual({
      kind: "exact",
      version: "3.1.3",
      from: null,
      dryRun: true,
      tag: true,
    });
  });

  it("refuses --from staging with a one-line message naming v2", () => {
    for (const argv of [["--from", "staging"], ["--from=staging"], ["2.9.9", "--from", "staging"]]) {
      expect(() => parseArgs(argv)).toThrow(
        "The 2.x release line was renamed from 'staging' to 'v2'; use --from v2",
      );
    }
  });

  it("rejects unknown flags, extra positionals, and a bare --from", () => {
    expect(() => parseArgs(["foo"])).toThrow(USAGE);
    expect(() => parseArgs(["patch", "minor"])).toThrow(USAGE);
    expect(() => parseArgs(["--from"])).toThrow(USAGE);
    expect(() => parseArgs(["--from", "next"])).toThrow(USAGE);
  });
});

describe("updateReadmeVersion", () => {
  it("rewrites the 2.x changelog badge", () => {
    const readme = "**v2.8.1** — [Changelog](CHANGELOG.md)\n";
    expect(updateReadmeVersion(readme, "2.8.2")).toBe("**v2.8.2** — [Changelog](CHANGELOG.md)\n");
  });

  it("graduates the 3.0 prerelease marker and drops the leftover note", () => {
    const readme =
      "**v3.0.0-next.2** (prerelease on the npm `next` tag) — Native scrolling by default.\n";
    expect(updateReadmeVersion(readme, "3.0.0")).toBe(
      "**v3.0.0** — Native scrolling by default.\n",
    );
  });

  it("matches the current README.md version marker", async () => {
    // A version the README can never already carry: the function refuses a
    // no-op rewrite as "marker not found", and this test read the live README
    // with "3.0.0" -- green through every prerelease, red the minute the
    // release commit made the README say **v3.0.0**. It failed the release
    // PR's own CI (2026-09-25).
    const readme = await Bun.file("README.md").text();
    const next = updateReadmeVersion(readme, "999.0.0");
    expect(next).toContain("**v999.0.0**");
    expect(next).not.toMatch(/\*\*v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?\*\* \(prerelease/);
  });

  it("throws when the marker is missing", () => {
    expect(() => updateReadmeVersion("# vlist\n", "3.0.0")).toThrow(
      "README.md version marker not found",
    );
  });
});

const UNRELEASED_FIXTURE = `# Changelog

## [Unreleased]

Search: match arrows wait for a match to step (#106).

### Fixed

- First fix (#106).
- Second fix (#107).

## [3.1.4] - 2026-10-16

### Fixed

- An older fix (#372).

[Unreleased]: https://github.com/floor/vlist/compare/v3.1.4...HEAD
[3.1.4]: https://github.com/floor/vlist/compare/v3.1.3...v3.1.4
`;

describe("utcDateStamp", () => {
  it("stamps the UTC calendar day, not the local one", () => {
    // 18:30 in New York on the 18th is already the 19th in UTC.
    expect(utcDateStamp(new Date("2026-10-18T23:30:00-05:00"))).toBe("2026-10-19");
    expect(utcDateStamp(new Date("2026-10-18T00:30:00+02:00"))).toBe("2026-10-17");
  });
});

describe("rollChangelog", () => {
  it("rolls [Unreleased] into a dated section and leaves an empty [Unreleased] above it", () => {
    // The theme line and the entries move with the section; the older section
    // and its compare link stay where they were.
    expect(rollChangelog(UNRELEASED_FIXTURE, "3.1.5", "2026-10-18")).toBe(`# Changelog

## [Unreleased]

## [3.1.5] - 2026-10-18

Search: match arrows wait for a match to step (#106).

### Fixed

- First fix (#106).
- Second fix (#107).

## [3.1.4] - 2026-10-16

### Fixed

- An older fix (#372).

[Unreleased]: https://github.com/floor/vlist/compare/v3.1.5...HEAD
[3.1.5]: https://github.com/floor/vlist/compare/v3.1.4...v3.1.5
[3.1.4]: https://github.com/floor/vlist/compare/v3.1.3...v3.1.4
`);
  });

  it("rolls a changelog that ends with a newline into a file that ends with exactly one", () => {
    // The release reads CHANGELOG.md through git show. The file on disk ends
    // with one newline; the text written back has to as well.
    const dir = mkdtempSync(join(tmpdir(), "vlist-changelog-"));
    // The variable name is unique to this directory, so concurrent tests do not share it.
    const pathVar = `VLIST_CHANGELOG_${basename(dir).replace(/[^A-Za-z0-9]/g, "_")}`;
    try {
      const path = join(dir, "CHANGELOG.md");
      writeFileSync(path, UNRELEASED_FIXTURE);
      // The path reaches the shell as a quoted env value, so a $ or backtick in TMPDIR stays a path.
      process.env[pathVar] = path;
      const loaded = read(`cat "$${pathVar}"`, {
        kind: "text",
        name: "source_changelog",
        trim: false,
        parse: (raw) => raw,
      });
      const rolled = rollChangelog(loaded, "3.1.5", "2026-10-18");
      expect(rolled.endsWith("\n")).toBe(true);
      expect(rolled.endsWith("\n\n")).toBe(false);
    } finally {
      delete process.env[pathVar];
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses an empty [Unreleased] section", () => {
    const empty = `## [Unreleased]

## [3.1.4] - 2026-10-16

- old (#372).

[Unreleased]: https://github.com/floor/vlist/compare/v3.1.4...HEAD
`;
    expect(() => rollChangelog(empty, "3.1.5", "2026-10-18")).toThrow(
      "## [Unreleased] is empty",
    );
  });

  it("refuses a [Unreleased] with a theme line and no entries", () => {
    // The theme line is prose about the release, not an entry: a section that
    // ships nothing is a CHANGELOG that was not updated, and the release would
    // publish notes with no change in them.
    const proseOnly = `## [Unreleased]

Groups: the index spaces agree, so a click selects what it shows.

## [3.1.4] - 2026-10-16

- old (#372).

[Unreleased]: https://github.com/floor/vlist/compare/v3.1.4...HEAD
`;
    expect(() => rollChangelog(proseOnly, "3.1.5", "2026-10-18")).toThrow(
      "## [Unreleased] has no entries",
    );
  });

  it("requires a theme line when more than one change ships", () => {
    const twoBullets = `## [Unreleased]

### Fixed

- one (#1)
- two (#2)

[Unreleased]: https://github.com/floor/vlist/compare/v3.1.4...HEAD
`;
    expect(() => rollChangelog(twoBullets, "3.1.5", "2026-10-18")).toThrow("theme line");

    // One change needs no theme.
    expect(() =>
      rollChangelog(twoBullets.replace("- two (#2)\n", ""), "3.1.5", "2026-10-18"),
    ).not.toThrow();
  });

  it("accepts a theme line above the first ### heading", () => {
    expect(() => rollChangelog(UNRELEASED_FIXTURE, "3.1.5", "2026-10-18")).not.toThrow();
  });

  it("refuses when the [Unreleased] heading is missing", () => {
    expect(() => rollChangelog("## [3.1.4] - 2026-10-16\n", "3.1.5", "2026-10-18")).toThrow(
      "## [Unreleased] heading not found",
    );
  });

  it("refuses when the [Unreleased] compare link is missing", () => {
    const noLink = UNRELEASED_FIXTURE.slice(0, UNRELEASED_FIXTURE.indexOf("[Unreleased]:"));
    expect(() => rollChangelog(noLink, "3.1.5", "2026-10-18")).toThrow(
      "[Unreleased] compare link not found",
    );
  });
});

describe("updateReadmeVersions", () => {
  it("rewrites the version marker in README.md and npm-readme.md", () => {
    const files = [
      { name: "README.md", text: "**v3.1.4** — the release theme\n" },
      { name: "npm-readme.md", text: "**v3.1.4** — the release theme\n" },
    ];
    expect(updateReadmeVersions(files, "3.1.5")).toEqual([
      { name: "README.md", text: "**v3.1.5** — the release theme\n" },
      { name: "npm-readme.md", text: "**v3.1.5** — the release theme\n" },
    ]);
  });

  it("names the file whose marker is missing", () => {
    expect(() =>
      updateReadmeVersions(
        [
          { name: "README.md", text: "**v3.1.4** — the release theme\n" },
          { name: "npm-readme.md", text: "# vlist\n" },
        ],
        "3.1.5",
      ),
    ).toThrow("npm-readme.md version marker not found");
  });
});

describe("bumpPackageVersion", () => {
  const pkg = `{
  "name": "vlist",
  "version": "3.1.4",
  "dependencies": {
    "vue": "^3.5.28"
  }
}
`;

  it("rewrites the version and keeps the trailing newline", () => {
    const next = bumpPackageVersion(pkg, "3.1.5");
    expect(next).toBe(pkg.replace('"version": "3.1.4"', '"version": "3.1.5"'));
    expect(next.endsWith("}\n")).toBe(true);
    expect(next.endsWith("}\n\n")).toBe(false);
  });

  it("restores the trailing newline a previous release dropped", () => {
    expect(bumpPackageVersion(pkg.slice(0, -1), "3.1.5").endsWith("}\n")).toBe(true);
  });

  it("refuses a package.json without a version field", () => {
    expect(() => bumpPackageVersion('{ "name": "vlist" }\n', "3.1.5")).toThrow(
      "package.json: version field not found",
    );
  });
});

// ── Size rows: a verbatim sample of `bun run size` proves the parser against
// the real format, and the generated fixture below exercises every README row.

const SIZE_OUTPUT_SAMPLE = `  vlist — Plugin Sizes

  Plugin                    Minified    Gzipped     Brotli         Delta
  ────────────────────────────────────────────────────────────────────
  Base (createVList)         27.3 KB    10.3 KB     9.2 KB
  synthetic                  34.2 KB    12.9 KB    11.6 KB       +2.6 KB
  native                     27.3 KB    10.3 KB     9.2 KB       -0.0 KB
  a11y                       32.0 KB    12.0 KB    10.7 KB       +1.7 KB

  ✓ Tree-shaking: all 4 scenarios clean — unused plugins excluded

  ✓ Base (createVList): 10539 bytes gzipped (budget 10547)
  ✓ synthetic: 13192 bytes gzipped (budget 13312)
  ✓ native: 10536 bytes gzipped (budget 10547)
  ✓ a11y: 12315 bytes gzipped (budget 12390)
`;

const sizeOutputFor = (
  overrides: Record<string, Partial<{ minified: string; gzipped: string; bytes: number; budget: number }>> = {},
): string => {
  const rows = SIZE_ROW_SCENARIOS.map(({ scenario }) => ({
    scenario,
    minified: "27.3",
    gzipped: "10.3",
    bytes: 10539,
    budget: 10547,
    ...overrides[scenario],
  }));
  const table = rows
    .map(
      (r) =>
        `  ${r.scenario.padEnd(22)}  ${`${r.minified} KB`.padStart(10)}  ${`${r.gzipped} KB`.padStart(9)}  ${"9.1 KB".padStart(9)}  ${"+0.0 KB".padStart(12)}`,
    )
    .join("\n");
  const budgets = rows
    .map((r) => `  ✓ ${r.scenario}: ${r.bytes} bytes gzipped (budget ${r.budget})`)
    .join("\n");
  return `  vlist — Plugin Sizes

  Plugin                    Minified    Gzipped     Brotli         Delta
  ${"─".repeat(68)}
${table}

  ✓ Tree-shaking: all ${rows.length} scenarios clean — unused plugins excluded

${budgets}
`;
};

const README_SIZE_FIXTURE = `# vlist

- **About 11 KB gzipped on first load** with a code-splitting bundler (Vite, SvelteKit, \`bun --splitting\`), plus a 6.2 KB scroll driver loaded later; about 17 KB if the bundler inlines it.

| Entry / export | Minified | Gzipped |
|---|---:|---:|
${SIZE_ROW_SCENARIOS.map(({ label }) => `| ${label} | 27.3 KB | 10.3 KB |`).join("\n")}

Sizes are tree-shaken totals from \`bun run size\`, not additive plugin costs. Plugin rows include the native default factory plus that plugin; framework rows add the entry, with the framework itself external. The base is **10,539 bytes gzipped**, within the 10.3 KB budget (10,547 bytes). \`bun run size\` fails if a scenario fails to build, an unused plugin leaks into a bundle, or any published size exceeds its gzip budget. Synthetic input is **13,192 bytes** before plugins; with \`scroll.mode\`, a \`vlist\` list downloads the driver and its scrollbar as \`synthetic-driver.js\` (6.2 KB gzipped) only when it goes synthetic. The alias row measures the same source factory; the distributed alias re-exports it without duplicating the implementation.

About 11 KB gzipped on first load with a code-splitting bundler (Vite, SvelteKit, \`bun --splitting\`), plus a 6.2 KB scroll driver loaded later; about 17 KB if the bundler inlines it.
`;

describe("parseSizeOutput", () => {
  it("reads the measured table and the exact byte budget lines", () => {
    expect(parseSizeOutput(SIZE_OUTPUT_SAMPLE)).toEqual([
      { scenario: "Base (createVList)", minified: "27.3", gzipped: "10.3", gzipBytes: 10539, budget: 10547 },
      { scenario: "synthetic", minified: "34.2", gzipped: "12.9", gzipBytes: 13192, budget: 13312 },
      { scenario: "native", minified: "27.3", gzipped: "10.3", gzipBytes: 10536, budget: 10547 },
      { scenario: "a11y", minified: "32.0", gzipped: "12.0", gzipBytes: 12315, budget: 12390 },
    ]);
  });

  it("refuses output whose table is missing a measured scenario", () => {
    const partial = SIZE_OUTPUT_SAMPLE.replace(/^  a11y .*\n/m, "");
    expect(() => parseSizeOutput(partial)).toThrow("table row not found for a11y");
  });
});

describe("SIZE_ROW_SCENARIOS", () => {
  it("maps every README row to the scenario it measures", () => {
    expect(SIZE_ROW_SCENARIOS).toEqual([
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
      { label: "`vlist/svelte/attach` `vlistAttachment`", scenario: "svelte-attach" },
      { label: "`vlist/solid` `createVList`", scenario: "solid" },
      { label: "`vlist/react` `useVList`", scenario: "react" },
      { label: "`vlist/react` + `grid()`", scenario: "react + grid" },
    ]);
  });
});

describe("refreshReadmeSizes", () => {
  const measured = sizeOutputFor({
    "Base (createVList)": { minified: "27.4", gzipped: "10.4", bytes: 10560, budget: 10547 },
    synthetic: { gzipped: "13.0", bytes: 13200, budget: 13312 },
    a11y: { minified: "32.1", gzipped: "12.1" },
  });

  it("rewrites both table columns and the prose figures", () => {
    const next = refreshReadmeSizes(README_SIZE_FIXTURE, parseSizeOutput(measured), "README.md");
    expect(next).toContain("| **Base (`vlist`)** | 27.4 KB | 10.4 KB |");
    expect(next).toContain("| `a11y()` | 32.1 KB | 12.1 KB |");
    expect(next).toContain("- **About 11 KB gzipped on first load**");
    expect(next).not.toContain("10.4 KB gzipped** — composable plugins");
    expect(next).toContain(
      "The base is **10,560 bytes gzipped**, within the 10.3 KB budget (10,547 bytes).",
    );
    expect(next).toContain("Synthetic input is **13,200 bytes** before plugins");
    expect(next).not.toContain("bundles the base");
    // A row whose measurement did not move is left byte-for-byte alone.
    expect(next).toContain("| `vlist/react` + `grid()` | 27.3 KB | 10.3 KB |");
  });

  it("refuses a README whose size table lost a row", () => {
    const missing = README_SIZE_FIXTURE.replace("| `a11y()` | 27.3 KB | 10.3 KB |\n", "");
    expect(() => refreshReadmeSizes(missing, parseSizeOutput(measured), "npm-readme.md")).toThrow(
      `npm-readme.md: size table rows missing (${SIZE_ROW_SCENARIOS.length - 1}/${SIZE_ROW_SCENARIOS.length} found)`,
    );
  });

  it("covers exactly the live README and npm-readme tables", async () => {
    for (const name of ["README.md", "npm-readme.md"]) {
      const text = await Bun.file(name).text();
      const rows = text
        .split("\n")
        .filter((line) => /^\| .* \| [0-9.]+ KB \| [0-9.]+ KB \|$/.test(line));
      expect(rows.length).toBe(SIZE_ROW_SCENARIOS.length);
      for (const { label } of SIZE_ROW_SCENARIOS) {
        expect(text).toContain(`| ${label} |`);
      }
    }
  });
});

describe("execErrorMessage", () => {
  it("prefers stderr from a failed command", () => {
    expect(execErrorMessage({ stderr: "  boom  ", message: "ignored" })).toBe("boom");
    expect(execErrorMessage(new Error("fallback"))).toBe("fallback");
    expect(execErrorMessage("plain")).toBe("plain");
  });
});

describe("releaseBranchFor", () => {
  it("names the release branch from the target version", () => {
    expect(releaseBranchFor("3.1.3")).toBe("chore/release-3.1.3");
    expect(releaseBranchFor("2.8.2")).toBe("chore/release-2.8.2");
  });
});

describe("parseArgs — --dry-run", () => {
  it("defaults dryRun to false", () => {
    expect(parseArgs([])).toEqual({ kind: "bump", bumpType: "patch", from: null, dryRun: false, tag: false });
  });

  it("parses --dry-run with bump types, exact versions, and --from", () => {
    expect(parseArgs(["--dry-run"])).toEqual({
      kind: "bump",
      bumpType: "patch",
      from: null,
      dryRun: true,
      tag: false,
    });
    expect(parseArgs(["3.1.3", "--dry-run"])).toEqual({
      kind: "exact",
      version: "3.1.3",
      from: null,
      dryRun: true,
      tag: false,
    });
    expect(parseArgs(["--dry-run", "minor", "--from", "main"])).toEqual({
      kind: "bump",
      bumpType: "minor",
      from: "main",
      dryRun: true,
      tag: false,
    });
  });
});

describe("detectReleaseState", () => {
  it("detects already-tagged when tag exists on main matching verified merge commit", () => {
    expect(
      detectReleaseState({
        currentVersion: "2.8.3",
        targetVersion: "2.8.3",
        remoteTagSha: "b626354e1d91e73ecbe4adbd2c81a49e4611c0bd",
        localTagSha: null,
        mainPr: {
          number: 360,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "b626354e1d91e73ecbe4adbd2c81a49e4611c0bd",
          packageVersion: "2.8.3",
        },
        mainPrMergeParents: ["aaaa111122223333444455556666777788889999", "111"],
        packageVersionAtMergeSha: "2.8.3",
      }),
    ).toBe("already-tagged");
  });

  it("detects tag-release when PR into main is merged", () => {
    expect(
      detectReleaseState({
        currentVersion: "2.8.3",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        mainPr: {
          number: 360,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "425ecd4b9d6de757f5678a27df9da0fa7ec27b66",
          packageVersion: "2.8.3",
        },
        mainPrMergeParents: ["aaaa111122223333444455556666777788889999", "111"],
      }),
    ).toBe("tag-release");
  });

  it("detects await-main-pr when PR into main is open", () => {
    expect(
      detectReleaseState({
        currentVersion: "2.8.3",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        mainPr: {
          number: 360,
          title: "chore(release): v2.8.3",
          state: "OPEN",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          packageVersion: "2.8.3",
        },
      }),
    ).toBe("await-main-pr");
  });

  it("detects create-main-pr when step 1 merged or package.json is already at target version", () => {
    // Case A: source PR merged
    expect(
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        sourcePr: {
          number: 359,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "chore/release-2.8.3",
          baseRefName: "v2",
          headRefOid: "111",
          mergeCommitOid: "425ecd4b9d6de757f5678a27df9da0fa7ec27b66",
          packageVersion: "2.8.3",
        },
        sourcePrMergeParents: ["aaaa111122223333444455556666777788889999", "111"],
      }),
    ).toBe("create-main-pr");

    // Case B: package.json on sourceBranch already at targetVersion
    expect(
      detectReleaseState({
        currentVersion: "2.8.3",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
      }),
    ).toBe("create-main-pr");
  });

  it("detects await-source-pr when PR into source branch is open", () => {
    expect(
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        sourcePr: {
          number: 359,
          title: "chore(release): v2.8.3",
          state: "OPEN",
          headRefName: "chore/release-2.8.3",
          baseRefName: "v2",
          headRefOid: "111",
          packageVersion: "2.8.3",
        },
      }),
    ).toBe("await-source-pr");
  });

  it("detects create-source-pr on fresh run", () => {
    expect(
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
      }),
    ).toBe("create-source-pr");
  });
});

describe("merge pinning — merge commits only, pinned to the head the run pushed", () => {
  // A release is certified from one commit only: the merge commit whose second parent
  // is the head this run put on the pull request. A squash collapses the release commit
  // out of history and a head that moved after the push merges something the run never
  // made; both leave the tag certifying a commit nobody verified.
  const BASE = "aaaa111122223333444455556666777788889999";
  const HEAD = "bbbb111122223333444455556666777788889999";
  const MERGE = "cccc111122223333444455556666777788889999";
  const OTHER = "dddd111122223333444455556666777788889999";

  const mergedMainPr = (overrides: Record<string, unknown> = {}) => ({
    number: 376,
    title: "chore(release): v2.8.3",
    state: "MERGED" as const,
    headRefName: "v2",
    baseRefName: "main",
    headRefOid: HEAD,
    mergeCommitOid: MERGE,
    packageVersion: "2.8.3",
    ...overrides,
  });

  const mergedSourcePr = (overrides: Record<string, unknown> = {}) => ({
    number: 375,
    title: "chore(release): v2.8.3",
    state: "MERGED" as const,
    headRefName: "chore/release-2.8.3",
    baseRefName: "v2",
    headRefOid: HEAD,
    mergeCommitOid: MERGE,
    packageVersion: "2.8.3",
    ...overrides,
  });

  describe("assertPinnedMerge", () => {
    const facts = (overrides: Record<string, unknown> = {}) => ({
      prNumber: 376,
      description: "v2 → main",
      headRefOid: HEAD,
      mergeCommitOid: MERGE,
      parents: [BASE, HEAD] as readonly string[] | null | undefined,
      ...overrides,
    });

    it("accepts a merge commit whose second parent is the pull request head", () => {
      expect(() => assertPinnedMerge(facts())).not.toThrow();
    });

    it("refuses a squash: the merge commit has one parent", () => {
      expect(() => assertPinnedMerge(facts({ parents: [BASE] }))).toThrow(
        /not merged as a merge commit/,
      );
      // The refusal names the merge commit and the command that would have pinned it.
      expect(() => assertPinnedMerge(facts({ parents: [BASE] }))).toThrow(MERGE);
      expect(() => assertPinnedMerge(facts({ parents: [BASE] }))).toThrow(
        `gh pr merge 376 --merge --match-head-commit ${HEAD}`,
      );
    });

    it("refuses a re-tipped head: the second parent is not the pull request head", () => {
      expect(() => assertPinnedMerge(facts({ parents: [BASE, OTHER] }))).toThrow(OTHER);
      expect(() => assertPinnedMerge(facts({ parents: [BASE, OTHER] }))).toThrow(HEAD);
      expect(() => assertPinnedMerge(facts({ parents: [BASE, OTHER] }))).toThrow(
        `gh pr merge 376 --merge --match-head-commit ${HEAD}`,
      );
    });

    it("refuses when the parents cannot be read: an unverified merge is not certified", () => {
      for (const parents of [null, undefined]) {
        expect(() => assertPinnedMerge(facts({ parents }))).toThrow(/could not be read/);
      }
    });

    it("refuses a pull request head that moved after the run pushed it", () => {
      expect(() => assertPinnedMerge(facts({ pushedHead: OTHER }))).toThrow(
        /different commit than this run pushed/,
      );
      expect(() => assertPinnedMerge(facts({ pushedHead: OTHER }))).toThrow(OTHER);
      expect(() => assertPinnedMerge(facts({ pushedHead: HEAD }))).not.toThrow();
    });

    it("refuses a merged pull request with no merge commit recorded", () => {
      expect(() => assertPinnedMerge(facts({ mergeCommitOid: null }))).toThrow(
        /no merge commit/,
      );
    });
  });

  describe("the printed pin", () => {
    it("pinMergeCommand names the merge and the head", () => {
      expect(pinMergeCommand(375, HEAD)).toBe(
        `gh pr merge 375 --merge --match-head-commit ${HEAD}`,
      );
    });

    it("the wait step and the timeout message both carry the pinned command", () => {
      expect(pinMergeInstruction(375, HEAD)).toContain(
        `gh pr merge 375 --merge --match-head-commit ${HEAD}`,
      );
      const timeout = pinMergeTimeoutMessage(
        375,
        "chore/release-2.8.3 → v2",
        "2.8.3",
        HEAD,
      );
      expect(timeout).toContain(`gh pr merge 375 --merge --match-head-commit ${HEAD}`);
      expect(timeout).toContain("bun run release 2.8.3 --tag");
      expect(timeout).not.toContain("Merge it manually");
    });

    it("every plan that waits for a merge prints a pinned merge command", () => {
      const states = [
        "create-source-pr",
        "await-source-pr",
        "create-main-pr",
        "await-main-pr",
      ] as const;
      for (const state of states) {
        const steps = planRelease({ targetVersion: "2.8.3", sourceBranch: "v2", state, wait: true });
        const merges = steps
          .map((s) => s.command)
          .filter((c): c is string => !!c && c.startsWith("gh pr merge"));
        expect(merges.length).toBeGreaterThan(0);
        for (const cmd of merges) expect(cmd).toContain("--merge --match-head-commit");
      }
    });

    it("the plan prints the real head sha when the pull request is known", () => {
      const waiting = planRelease({
        targetVersion: "2.8.3",
        sourceBranch: "v2",
        state: "await-main-pr",
        wait: true,
        mainPr: mergedMainPr({ state: "OPEN", mergeCommitOid: undefined }),
      });
      expect(waiting.map((s) => s.command)).toContain(
        `gh pr merge 376 --merge --match-head-commit ${HEAD}`,
      );

      const sourcing = planRelease({
        targetVersion: "2.8.3",
        sourceBranch: "v2",
        state: "await-source-pr",
        wait: true,
        sourcePr: mergedSourcePr({ state: "OPEN", mergeCommitOid: undefined }),
      });
      expect(sourcing.map((s) => s.command)).toContain(
        `gh pr merge 375 --merge --match-head-commit ${HEAD}`,
      );
    });
  });

  describe("detectReleaseState certifies only a pinned merge", () => {
    const ctx = (overrides: Record<string, unknown> = {}) => ({
      currentVersion: "2.8.2",
      targetVersion: "2.8.3",
      remoteTagSha: null,
      localTagSha: null,
      ...overrides,
    });

    it("a proper merge commit still certifies: tag-release", () => {
      expect(
        detectReleaseState(ctx({ mainPr: mergedMainPr(), mainPrMergeParents: [BASE, HEAD] })),
      ).toBe("tag-release");
    });

    it("a squash into main is refused", () => {
      expect(() =>
        detectReleaseState(ctx({ mainPr: mergedMainPr(), mainPrMergeParents: [BASE] })),
      ).toThrow(/not merged as a merge commit/);
    });

    it("a re-tipped head into main is refused", () => {
      expect(() =>
        detectReleaseState(ctx({ mainPr: mergedMainPr(), mainPrMergeParents: [BASE, OTHER] })),
      ).toThrow(OTHER);
    });

    it("unreadable parents are refused rather than assumed", () => {
      expect(() =>
        detectReleaseState(ctx({ mainPr: mergedMainPr(), mainPrMergeParents: null })),
      ).toThrow(/could not be read/);
      expect(() => detectReleaseState(ctx({ mainPr: mergedMainPr() }))).toThrow(
        /could not be read/,
      );
    });

    it("already-tagged is refused for a squash into main", () => {
      expect(
        detectReleaseState(
          ctx({
            remoteTagSha: MERGE,
            packageVersionAtMergeSha: "2.8.3",
            mainPr: mergedMainPr(),
            mainPrMergeParents: [BASE, HEAD],
          }),
        ),
      ).toBe("already-tagged");
      expect(() =>
        detectReleaseState(
          ctx({
            remoteTagSha: MERGE,
            packageVersionAtMergeSha: "2.8.3",
            mainPr: mergedMainPr(),
            mainPrMergeParents: [BASE],
          }),
        ),
      ).toThrow(/not merged as a merge commit/);
    });

    it("a squashed source pull request is refused before create-main-pr", () => {
      expect(
        detectReleaseState(
          ctx({
            sourcePr: mergedSourcePr(),
            sourcePrMergeParents: [BASE, HEAD],
            originSourceVersion: "2.8.3",
          }),
        ),
      ).toBe("create-main-pr");
      expect(() =>
        detectReleaseState(
          ctx({
            sourcePr: mergedSourcePr(),
            sourcePrMergeParents: [BASE],
            originSourceVersion: "2.8.3",
          }),
        ),
      ).toThrow(/not merged as a merge commit/);
    });
  });
});

describe("planRelease", () => {
  it("plans create-source-pr: pushes release branch, never the source branch directly, and never tags without --tag", () => {
    const steps = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      state: "create-source-pr",
      wait: true,
    });
    const commands = steps.map((s) => s.command).filter(Boolean);
    const descriptions = steps.map((s) => s.description);

    // Verifies it cuts chore/release-2.8.3
    expect(commands).toContain("git checkout -b chore/release-2.8.3 origin/v2");
    // The plan names the changelog roll, both READMEs, the size refresh, and the
    // refusals, so a dry run shows what the release will do (#383/#384 done by hand).
    expect(descriptions).toContain(
      "Refuse if CHANGELOG.md [Unreleased] is empty or has no entries, or a multi-change section has no theme line",
    );
    expect(descriptions).toContain(
      "Roll CHANGELOG.md [Unreleased] into the 2.8.3 section and update compare links",
    );
    expect(descriptions).toContain(
      "Update the version marker in README.md and npm-readme.md to v2.8.3",
    );
    expect(descriptions).toContain(
      "Run bun run size and refresh README size rows (stops if over budget)",
    );
    expect(commands).toContain("git add package.json README.md npm-readme.md CHANGELOG.md");
    // Verifies it pushes chore/release-2.8.3
    expect(commands).toContain("git push origin chore/release-2.8.3");
    // CRITICAL: Verifies it NEVER pushes v2 directly!
    expect(commands).not.toContain("git push origin v2");
    // Verifies PR chore/release-2.8.3 -> v2 is opened
    expect(
      commands.some((c) => c?.includes("gh pr create --base v2 --head chore/release-2.8.3")),
    ).toBe(true);
    // Verifies PR v2 -> main is opened
    expect(
      commands.some((c) => c?.includes("gh pr create --base main --head v2")),
    ).toBe(true);
    // Verifies NO tag commands without --tag
    expect(commands.some((c) => c?.startsWith("git tag"))).toBe(false);
    expect(commands.some((c) => c?.startsWith("git push origin v"))).toBe(false);
    expect(steps.some((s) => s.description.includes("bun run release 2.8.3 --tag"))).toBe(true);
  });

  it("plans create-main-pr when resuming with package.json already bumped", () => {
    const steps = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      state: "create-main-pr",
    });
    const commands = steps.map((s) => s.command).filter(Boolean);

    // Does NOT cut chore/release-2.8.3 or push it again
    expect(commands).not.toContain("git checkout -b chore/release-2.8.3 origin/v2");
    expect(commands).not.toContain("git push origin chore/release-2.8.3");
    // Fetches v2 and opens PR v2 -> main
    expect(commands).toContain("git fetch origin v2");
    expect(
      commands.some((c) => c?.includes("gh pr create --base main --head v2")),
    ).toBe(true);
    // Verifies NO tag commands without --tag
    expect(commands.some((c) => c?.startsWith("git tag"))).toBe(false);
    expect(steps.some((s) => s.description.includes("bun run release 2.8.3 --tag"))).toBe(true);
  });

  it("plans tag-release without --tag: prompts to run with --tag and issues no tag command", () => {
    const steps = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      state: "tag-release",
    });
    const commands = steps.map((s) => s.command).filter(Boolean);
    expect(commands).toEqual([]);
    expect(steps[0]?.description).toContain("Run 'bun run release 2.8.3 --tag' to tag and push");
  });

  it("plans tag-release with --tag: issues annotated tag and push commands", () => {
    const steps = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      state: "tag-release",
      tag: true,
      verifiedSha: "425ecd4b9d6de757f5678a27df9da0fa7ec27b66",
    });
    const commands = steps.map((s) => s.command).filter(Boolean);
    expect(commands).toEqual([
      "git fetch origin +refs/heads/main:refs/remotes/origin/main",
      "git tag -a v2.8.3 425ecd4b9d6de757f5678a27df9da0fa7ec27b66 -m v2.8.3",
      "git push origin v2.8.3",
    ]);
  });
});

describe("formatReleasePlan", () => {
  it("formats plan with state and numbered commands when --tag is passed", () => {
    const steps = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      state: "tag-release",
      tag: true,
      verifiedSha: "425ecd4b",
    });
    const formatted = formatReleasePlan("2.8.3", "v2", "tag-release", steps);
    expect(formatted).toContain("Release plan for v2.8.3 (from v2)");
    expect(formatted).toContain("State: tag-release");
    expect(formatted).toContain("git tag -a v2.8.3");
  });

  it("formats plan prompting for --tag when no flag is passed", () => {
    const steps = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      state: "tag-release",
      verifiedSha: "425ecd4b",
    });
    const formatted = formatReleasePlan("2.8.3", "v2", "tag-release", steps);
    expect(formatted).toContain("Release plan for v2.8.3 (from v2)");
    expect(formatted).toContain("State: tag-release");
    expect(formatted).toContain("bun run release 2.8.3 --tag");
  });
});

describe("resolveNewVersion — re-entrancy", () => {
  it("picks up current version when package.json is already at target version", () => {
    // When resuming with exact version matching current package.json
    expect(
      resolveNewVersion(
        "2.8.3",
        { kind: "exact", version: "2.8.3", from: "v2", dryRun: false },
        { allowSame: true },
      ),
    ).toBe("2.8.3");

    // When resuming with bump but current package.json is untagged
    expect(
      resolveNewVersion(
        "2.8.3",
        { kind: "bump", bumpType: "patch", from: "v2", dryRun: false },
        { isCurrentUntagged: true },
      ),
    ).toBe("2.8.3");
  });

  it("allows inspecting an already-tagged target version when exact and allowSame is set", () => {
    expect(
      resolveNewVersion(
        "2.8.2",
        { kind: "exact", version: "2.8.2", from: "v2", dryRun: false },
        { allowSame: true },
      ),
    ).toBe("2.8.2");
  });
});

describe("pull request identification (fail-closed)", () => {
  it("target ≠ the open main pull request's version: does not attach", () => {
    const candidates = [
      {
        number: 360,
        title: "chore(release): v2.8.2",
        state: "OPEN" as const,
        headRefName: "v2",
        baseRefName: "main",
        headRefOid: "425ecd4b9d6de757f5678a27df9da0fa7ec27b66",
        mergedAt: null,
        packageVersion: "2.8.2",
      },
    ];
    expect(selectPullRequest(candidates, "v2", "main", "2.8.3")).toBeNull();
    expect(selectPullRequest(candidates, "v2", "main", "2.8.2")).toEqual(candidates[0]!);
  });

  it("an old merged pull request for another version: does not attach", () => {
    const candidates = [
      {
        number: 354,
        title: "chore(release): v2.8.1",
        state: "MERGED" as const,
        headRefName: "v2",
        baseRefName: "main",
        headRefOid: "e16296a882831a7aebf2e1fe60609e834368ad91",
        mergedAt: "2026-10-02T22:56:04Z",
        mergeCommitOid: "b626354e1d91e73ecbe4adbd2c81a49e4611c0bd",
        packageVersion: "2.8.1",
      },
    ];
    expect(selectPullRequest(candidates, "v2", "main", "2.8.3")).toBeNull();
  });

  it("two candidates: stops and names all matching candidates", () => {
    const candidates = [
      {
        number: 400,
        title: "chore(release): v2.8.3",
        state: "OPEN" as const,
        headRefName: "chore/release-2.8.3",
        baseRefName: "v2",
        headRefOid: "aaa1",
        mergedAt: null,
        packageVersion: "2.8.3",
      },
      {
        number: 401,
        title: "chore(release): v2.8.3",
        state: "OPEN" as const,
        headRefName: "chore/release-2.8.3",
        baseRefName: "v2",
        headRefOid: "aaa2",
        mergedAt: null,
        packageVersion: "2.8.3",
      },
    ];
    expect(() =>
      selectPullRequest(candidates, "chore/release-2.8.3", "v2", "2.8.3"),
    ).toThrow("Multiple matching pull requests found for chore/release-2.8.3 → v2: #400, #401");
  });

  it("a closed-unmerged candidate: stops and names the closed PR", () => {
    const candidates = [
      {
        number: 399,
        title: "chore(release): v2.8.3",
        state: "CLOSED" as const,
        headRefName: "chore/release-2.8.3",
        baseRefName: "v2",
        headRefOid: "deadbeef",
        mergedAt: null,
        packageVersion: "2.8.3",
      },
    ];
    expect(() =>
      selectPullRequest(candidates, "chore/release-2.8.3", "v2", "2.8.3"),
    ).toThrow("Pull request #399 (chore/release-2.8.3 → v2) was closed without merging");
  });

  it("a candidate without headRefOid: stops and names the unreadable PR", () => {
    const candidates = [
      {
        number: 402,
        title: "chore(release): v2.8.3",
        state: "OPEN" as const,
        headRefName: "chore/release-2.8.3",
        baseRefName: "v2",
        headRefOid: "",
        mergedAt: null,
        packageVersion: "2.8.3",
      },
    ];
    expect(() =>
      selectPullRequest(candidates, "chore/release-2.8.3", "v2", "2.8.3"),
    ).toThrow("Pull request #402 (chore/release-2.8.3 → v2) returned no headRefOid from GitHub");
  });

  it("a candidate with unreadable packageVersion: stops and names the PR", () => {
    const candidates = [
      {
        number: 403,
        title: "chore(release): v2.8.3",
        state: "OPEN" as const,
        headRefName: "chore/release-2.8.3",
        baseRefName: "v2",
        headRefOid: "deadbeef",
        mergedAt: null,
        packageVersion: null,
      },
    ];
    expect(() =>
      selectPullRequest(candidates, "chore/release-2.8.3", "v2", "2.8.3"),
    ).toThrow("Could not determine package.json version for pull request #403 (chore/release-2.8.3 → v2) at commit deadbeef");
  });

  it("detects an unrelated open release PR on source branch as blocking", () => {
    const candidates = [
      {
        number: 360,
        title: "chore(release): v2.8.2",
        state: "OPEN" as const,
        headRefName: "v2",
        baseRefName: "main",
        headRefOid: "425ecd4b9d6de757f5678a27df9da0fa7ec27b66",
        mergedAt: null,
        packageVersion: "2.8.2",
      },
    ];
    const blocking = detectBlockingPr(candidates, "v2", "2.8.3");
    expect(blocking).toEqual(candidates[0]!);
  });
});

describe("check runs verification (fail-closed)", () => {
  it("zero check runs: throws error", () => {
    expect(() => verifyCheckRuns([], "abc1234")).toThrow(
      "Precondition failed: commit abc1234 has 0 check runs (required: Test & Build, Browser suites)",
    );
  });

  it("a check pending: throws and lists the pending check", () => {
    expect(() =>
      verifyCheckRuns(
        [
          { name: "Browser suites", status: "completed", conclusion: "success" },
          { name: "Test & Build", status: "in_progress", conclusion: null },
        ],
        "abc1234",
      ),
    ).toThrow("Precondition failed: commit abc1234 has non-successful check runs");
  });

  it("a check failed: throws and lists the failed check", () => {
    expect(() =>
      verifyCheckRuns(
        [
          { name: "Browser suites", status: "completed", conclusion: "failure" },
          { name: "Test & Build", status: "completed", conclusion: "success" },
        ],
        "abc1234",
      ),
    ).toThrow("Precondition failed: commit abc1234 has non-successful check runs");
  });

  it("a check skipped: throws and lists the skipped check", () => {
    expect(() =>
      verifyCheckRuns(
        [
          { name: "Browser suites", status: "completed", conclusion: "skipped" },
          { name: "Test & Build", status: "completed", conclusion: "success" },
        ],
        "abc1234",
      ),
    ).toThrow("Precondition failed: commit abc1234 has non-successful check runs");
  });

  it("a check neutral: throws and lists the neutral check", () => {
    expect(() =>
      verifyCheckRuns(
        [
          { name: "Browser suites", status: "completed", conclusion: "neutral" },
          { name: "Test & Build", status: "completed", conclusion: "success" },
        ],
        "abc1234",
      ),
    ).toThrow("Precondition failed: commit abc1234 has non-successful check runs");
  });

  it("a run from another app only: throws missing required project checks", () => {
    expect(() =>
      verifyCheckRuns(
        [
          {
            name: "Other App Check",
            status: "completed",
            conclusion: "success",
            app: { slug: "other-app" },
          },
        ],
        "abc1234",
      ),
    ).toThrow(
      "Precondition failed: commit abc1234 is missing required successful GitHub Actions check runs: [Test & Build, Browser suites]",
    );
  });

  it("missing a required check name: throws listing missing checks", () => {
    expect(() =>
      verifyCheckRuns(
        [
          {
            name: "Test & Build",
            status: "completed",
            conclusion: "success",
            app: { slug: "github-actions" },
          },
        ],
        "abc1234",
      ),
    ).toThrow(
      "Precondition failed: commit abc1234 is missing required successful GitHub Actions check runs: [Browser suites]",
    );
  });

  it("all required checks completed and successful: returns formatted evidence", () => {
    const result = verifyCheckRuns(
      [
        {
          name: "Test & Build",
          status: "completed",
          conclusion: "success",
          app: { slug: "github-actions" },
        },
        {
          name: "Browser suites",
          status: "completed",
          conclusion: "success",
          app: { slug: "github-actions" },
        },
      ],
      "abc1234",
    );
    expect(result.formattedEvidence).toContain("Test & Build (success)");
    expect(result.formattedEvidence).toContain("Browser suites (success)");
  });

  it("check run with app: null throws unreadable evidence error", () => {
    expect(() =>
      verifyCheckRuns(
        [
          { name: "Test & Build", status: "completed", conclusion: "success", app: null },
          { name: "Browser suites", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
        ],
        "abc1234",
      ),
    ).toThrow("Precondition failed: commit abc1234 has check runs without app identity: [Test & Build]");
  });

  it("check run with app missing throws unreadable evidence error", () => {
    expect(() =>
      verifyCheckRuns(
        [
          { name: "Test & Build", status: "completed", conclusion: "success" },
          { name: "Browser suites", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
        ],
        "abc1234",
      ),
    ).toThrow("Precondition failed: commit abc1234 has check runs without app identity: [Test & Build]");
  });
});

describe("waiting for main check runs", () => {
  const successfulRuns: readonly CheckRunInfo[] = [
    { name: "Test & Build", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
    { name: "Browser suites", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
  ];

  const clock = (): { now: () => number; wait: (ms: number) => Promise<void>; delays: number[] } => {
    let elapsed = 0;
    const delays: number[] = [];
    return {
      now: () => elapsed,
      wait: async (ms: number): Promise<void> => { delays.push(ms); elapsed += ms; },
      delays,
    };
  };

  it("waits for registration, both required jobs, and completion on the same merge SHA", async () => {
    const timer = clock();
    const snapshots: readonly (readonly CheckRunInfo[])[] = [
      [],
      successfulRuns.slice(0, 1),
      [successfulRuns[0]!, { ...successfulRuns[1]!, status: "queued", conclusion: null }],
      [successfulRuns[0]!, { ...successfulRuns[1]!, status: "in_progress", conclusion: null }],
      successfulRuns,
    ];
    const queriedShas: string[] = [];
    const result = await waitForCheckRuns("abc1234", {
      ...timer,
      readChecks: (sha: string): readonly CheckRunInfo[] => {
        queriedShas.push(sha);
        return snapshots[queriedShas.length - 1]!;
      },
    });
    expect(result).toEqual(successfulRuns);
    expect(verifyCheckRuns(result, "abc1234").formattedEvidence).toContain("Browser suites (success)");
    expect(queriedShas).toEqual(Array(5).fill("abc1234"));
    expect(timer.delays).toEqual(Array(4).fill(MAIN_CHECK_POLL_INTERVAL_MS));
  });

  it("returns immediately when checks already passed", async () => {
    const timer = clock();
    expect(await waitForCheckRuns("abc1234", { ...timer, readChecks: () => successfulRuns })).toEqual(successfulRuns);
    expect(timer.delays).toEqual([]);
  });

  for (const conclusion of ["failure", "neutral", "cancelled", "timed_out", "action_required", "skipped"]) {
    it(`stops immediately for ${conclusion} even while another job is pending`, async () => {
      const timer = clock();
      await expect(waitForCheckRuns("abc1234", {
        ...timer,
        readChecks: () => [
          { ...successfulRuns[0]!, status: "in_progress", conclusion: null },
          { ...successfulRuns[1]!, conclusion },
        ],
      })).rejects.toThrow(`Browser suites: completed (${conclusion})`);
      expect(timer.delays).toEqual([]);
    });
  }

  it("does not retry unreadable app identity", async () => {
    const timer = clock();
    await expect(waitForCheckRuns("abc1234", {
      ...timer,
      readChecks: () => [{ ...successfulRuns[0]!, app: null }, successfulRuns[1]!],
    })).rejects.toThrow("without app identity");
    expect(timer.delays).toEqual([]);
  });

  it("does not retry an API or schema error", async () => {
    const timer = clock();
    await expect(waitForCheckRuns("abc1234", {
      ...timer,
      readChecks: () => { throw new Error("Incomplete check-runs read"); },
    })).rejects.toThrow("Incomplete check-runs read");
    expect(timer.delays).toEqual([]);
  });

  for (const { name, runs, evidence } of [
    { name: "unregistered jobs", runs: [], evidence: "has 0 check runs" },
    {
      name: "unfinished jobs",
      runs: [{ ...successfulRuns[0]!, status: "in_progress", conclusion: null }],
      evidence: "Test & Build: in_progress (none)",
    },
    {
      name: "jobs from another app",
      runs: successfulRuns.map((run) => ({ ...run, app: { slug: "other-app" } })),
      evidence: "missing required successful GitHub Actions check runs: [Test & Build, Browser suites]",
    },
  ]) {
    it(`times out with the merge SHA and last evidence for ${name}`, async () => {
      const timer = clock();
      let reads = 0;
      const result = waitForCheckRuns("abc1234", {
        ...timer,
        readChecks: () => { reads++; return runs; },
      });
      await expect(result).rejects.toThrow("Timed out after 600s waiting for check runs on commit abc1234");
      await expect(result).rejects.toThrow(evidence);
      await expect(result).rejects.toThrow("Re-run the same release command to resume.");
      expect(timer.now()).toBe(MAIN_CHECK_WAIT_TIMEOUT_MS);
      expect(reads).toBe(MAIN_CHECK_WAIT_TIMEOUT_MS / MAIN_CHECK_POLL_INTERVAL_MS);
    });
  }

  it("counts API read time and never starts a retry at the deadline", async () => {
    const timer = clock();
    let readTime = 0;
    await expect(waitForCheckRuns("abc1234", {
      ...timer,
      now: () => timer.now() + readTime,
      readChecks: () => {
        readTime += MAIN_CHECK_WAIT_TIMEOUT_MS - 5_000;
        return [];
      },
    })).rejects.toThrow("has 0 check runs");
    expect(timer.delays).toEqual([5_000]);
    expect(readTime).toBe(MAIN_CHECK_WAIT_TIMEOUT_MS - 5_000);
    expect(timer.now() + readTime).toBe(MAIN_CHECK_WAIT_TIMEOUT_MS);
  });
});

describe("check runs pagination and total_count verification (fail-closed)", () => {
  it("missing total_count: throws error", () => {
    const raw = JSON.stringify({
      check_runs: [
        { name: "Test & Build", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
      ],
    });
    expect(() => parseCheckRunsResponse(raw, "abc1234")).toThrow(
      "field 'total_count' is missing",
    );
  });

  it("total_count exceeds read check_runs: throws incomplete read error", () => {
    const raw = JSON.stringify({
      total_count: 31,
      check_runs: Array.from({ length: 30 }, (_, i) => ({
        name: `job-${i}`,
        status: "completed",
        conclusion: "success",
        app: { slug: "github-actions" },
      })),
    });
    expect(() => parseCheckRunsResponse(raw, "abc1234")).toThrow(
      "Incomplete check-runs read for commit abc1234: read 30 of 31 runs",
    );
  });

  it("paginated check runs across two pages: merges all pages correctly", () => {
    const page1 = {
      total_count: 31,
      check_runs: Array.from({ length: 30 }, (_, i) => ({
        name: i === 0 ? "Test & Build" : `job-${i}`,
        status: "completed",
        conclusion: "success",
        app: { slug: "github-actions" },
      })),
    };
    const page2 = {
      total_count: 31,
      check_runs: [
        { name: "Browser suites", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
      ],
    };
    const raw = JSON.stringify([page1, page2]);
    const runs = parseCheckRunsResponse(raw, "abc1234");
    expect(runs.length).toBe(31);
    const verification = verifyCheckRuns(runs, "abc1234");
    expect(verification.formattedEvidence).toContain("Test & Build (success)");
    expect(verification.formattedEvidence).toContain("Browser suites (success)");
  });

  it("a 31-run answer across pages whose 31st is failing: verification fails closed", () => {
    const page1 = {
      total_count: 31,
      check_runs: Array.from({ length: 30 }, (_, i) => ({
        name: i === 0 ? "Test & Build" : i === 1 ? "Browser suites" : `job-${i}`,
        status: "completed",
        conclusion: "success",
        app: { slug: "github-actions" },
      })),
    };
    const page2 = {
      total_count: 31,
      check_runs: [
        { name: "job-31", status: "completed", conclusion: "failure", app: { slug: "github-actions" } },
      ],
    };
    const raw = JSON.stringify([page1, page2]);
    const runs = parseCheckRunsResponse(raw, "abc1234");
    expect(runs.length).toBe(31);
    expect(() => verifyCheckRuns(runs, "abc1234")).toThrow(
      "Precondition failed: commit abc1234 has non-successful check runs: [job-31: completed (failure)]",
    );
  });

  it("check runs with conflicting total_count across pages: throws error", () => {
    const page1 = {
      total_count: 30,
      check_runs: Array.from({ length: 30 }, (_, i) => ({
        name: `job-${i}`,
        status: "completed",
        conclusion: "success",
        app: { slug: "github-actions" },
      })),
    };
    const page2 = {
      total_count: 31,
      check_runs: [],
    };
    const raw = JSON.stringify([page1, page2]);
    expect(() => parseCheckRunsResponse(raw, "abc1234")).toThrow(
      "total_count mismatch across pages",
    );
  });
});

describe("tag and branch verification (fail-closed)", () => {
  it("remote tag present with no merged main PR: stops because tag is unverified", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.2",
        remoteTagSha: "b626354e1d91e73ecbe4adbd2c81a49e4611c0bd",
        localTagSha: null,
      }),
    ).toThrow(
      "Remote tag v2.8.2 exists at b626354e1d91e73ecbe4adbd2c81a49e4611c0bd, but no merged pull request into main was found to verify it against",
    );
  });

  it("remote tag at a wrong SHA: stops and reports mismatch", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.3",
        targetVersion: "2.8.3",
        remoteTagSha: "cccc111122223333444455556666777788889999",
        localTagSha: null,
        mainPr: {
          number: 370,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "bbbb111122223333444455556666777788889999",
          packageVersion: "2.8.3",
        },
        packageVersionAtMergeSha: "2.8.3",
      }),
    ).toThrow(
      "Remote tag v2.8.3 points to cccc111122223333444455556666777788889999, but verified merge commit from PR #370 is bbbb111122223333444455556666777788889999",
    );
  });

  it("remote tag present matching verified merge commit: detects already-tagged", () => {
    expect(
      detectReleaseState({
        currentVersion: "2.8.3",
        targetVersion: "2.8.3",
        remoteTagSha: "bbbb111122223333444455556666777788889999",
        localTagSha: null,
        mainPr: {
          number: 370,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "bbbb111122223333444455556666777788889999",
          packageVersion: "2.8.3",
        },
        mainPrMergeParents: ["aaaa111122223333444455556666777788889999", "111"],
        packageVersionAtMergeSha: "2.8.3",
      }),
    ).toBe("already-tagged");
  });

  it("remote tag present with conflicting local tag: stops with both shas", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.3",
        targetVersion: "2.8.3",
        remoteTagSha: "bbbb111122223333444455556666777788889999",
        localTagSha: "aaaa111122223333444455556666777788889999",
        mainPr: {
          number: 370,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "bbbb111122223333444455556666777788889999",
          packageVersion: "2.8.3",
        },
        packageVersionAtMergeSha: "2.8.3",
      }),
    ).toThrow(
      "Local tag v2.8.3 points to aaaa111122223333444455556666777788889999, but remote tag is at bbbb111122223333444455556666777788889999",
    );
  });

  it("blocked release: stops immediately when an unrelated release PR is open", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        blockingPr: {
          number: 360,
          title: "chore(release): v2.8.2",
          state: "OPEN",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "425ecd4b9d6de757f5678a27df9da0fa7ec27b66",
          packageVersion: "2.8.2",
        },
      }),
    ).toThrow(
      "A 2.8.3 release cannot start while 2.8.2's release (PR #360) is unmerged",
    );
  });

  it("collision before version shortcut: remote release branch exists without PR when package.json is already target version", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.3",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        remoteBranchExists: true,
        sourcePr: null,
      }),
    ).toThrow(
      "Remote branch chore/release-2.8.3 exists on origin, but no open or merged pull request matches it",
    );
  });

  it("merge sha not on main: stops when mergeCommit is not an ancestor of origin/main", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        mainPr: {
          number: 370,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "222",
          packageVersion: "2.8.3",
        },
        isMergeCommitAncestor: false,
        packageVersionAtMergeSha: "2.8.3",
        checkRuns: [{ name: "CI", status: "completed", conclusion: "success" }],
      }),
    ).toThrow("Merge commit 222 from PR #370 is not an ancestor of origin/main");
  });

  it("package.json at the sha ≠ target: stops when package.json at merge SHA does not match target", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        mainPr: {
          number: 370,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "222",
          packageVersion: "2.8.3",
        },
        isMergeCommitAncestor: true,
        packageVersionAtMergeSha: "2.8.2",
        checkRuns: [{ name: "CI", status: "completed", conclusion: "success" }],
      }),
    ).toThrow("package.json at merge commit 222 is v2.8.2, not target v2.8.3");
  });

  it("local-only tag at the right sha: detects push-local-tag", () => {
    expect(
      detectReleaseState({
        currentVersion: "2.8.3",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: "222",
        mainPr: {
          number: 370,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "222",
          packageVersion: "2.8.3",
        },
        isMergeCommitAncestor: true,
        packageVersionAtMergeSha: "2.8.3",
        mainPrMergeParents: ["aaaa111122223333444455556666777788889999", "111"],
        checkRuns: [
          { name: "Test & Build", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
          { name: "Browser suites", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
        ],
      }),
    ).toBe("push-local-tag");
  });

  it("local-only tag at a wrong sha: stops and reports the mismatch", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.3",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: "999",
        mainPr: {
          number: 370,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "222",
          packageVersion: "2.8.3",
        },
        isMergeCommitAncestor: true,
        packageVersionAtMergeSha: "2.8.3",
        mainPrMergeParents: ["aaaa111122223333444455556666777788889999", "111"],
        checkRuns: [
          { name: "Test & Build", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
          { name: "Browser suites", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
        ],
      }),
    ).toThrow("Local tag v2.8.3 points to 999, but verified merge commit is 222");
  });

  it("remote release branch without a pull request: stops on collision", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        remoteBranchExists: true,
        sourcePr: null,
      }),
    ).toThrow("Remote branch chore/release-2.8.3 exists on origin, but no open or merged pull request matches it");
  });

  it("remote release branch collision error includes resumption command and branch discrimination advice", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        remoteBranchExists: true,
        sourcePr: null,
      }),
    ).toThrow("gh pr create --base v2 --head chore/release-2.8.3 --title \"chore(release): v2.8.3\"");
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        remoteBranchExists: true,
        sourcePr: null,
      }),
    ).toThrow("verify that origin/chore/release-2.8.3's package.json version is 2.8.3");
  });

  it("remote release branch collision error targets v2 for 2.x", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        sourceBranch: "v2",
        remoteTagSha: null,
        localTagSha: null,
        remoteBranchExists: true,
        sourcePr: null,
      }),
    ).toThrow("gh pr create --base v2 --head chore/release-2.8.3 --title \"chore(release): v2.8.3\"");
  });

  it("interruption on release branch without commit: stops with instructions", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        currentBranch: "chore/release-2.8.3",
        releaseBranchCommitVersion: "2.8.2",
        remoteTagSha: null,
        localTagSha: null,
      }),
    ).toThrow(
      "Release branch chore/release-2.8.3 is checked out, but release commit for v2.8.3 is not committed. Switch to source branch or commit the release bump.",
    );
  });

  it("interruption on release branch with commit but not pushed: detects create-source-pr", () => {
    const state = detectReleaseState({
      currentVersion: "2.8.2",
      targetVersion: "2.8.3",
      currentBranch: "chore/release-2.8.3",
      releaseBranchCommitVersion: "2.8.3",
      isReleaseBranchPushed: false,
      remoteTagSha: null,
      localTagSha: null,
    });
    expect(state).toBe("create-source-pr");

    const plan = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      currentBranch: "chore/release-2.8.3",
      state,
      isReleaseBranchPushed: false,
    });
    const cmds = plan.map((p) => p.command).filter(Boolean);
    // Pushes existing branch, does NOT checkout -b or commit again
    expect(cmds).not.toContain("git checkout -b chore/release-2.8.3 origin/v2");
    expect(cmds).toContain("git push origin chore/release-2.8.3");
  });

  it("interruption on release branch with PR merged but origin/<source> package.json below target: stops", () => {
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        currentBranch: "chore/release-2.8.3",
        sourceBranch: "v2",
        sourcePr: {
          number: 359,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "chore/release-2.8.3",
          baseRefName: "v2",
          headRefOid: "111",
          packageVersion: "2.8.3",
        },
        originSourceVersion: "2.8.2",
        remoteTagSha: null,
        localTagSha: null,
      }),
    ).toThrow(
      "Pull request #359 into v2 is merged, but origin/v2 package.json is v2.8.2, not target v2.8.3",
    );
  });

  it("assertCurrentBranch accepts release branch of target version", () => {
    expect(() => assertCurrentBranch("chore/release-2.8.3", "v2", "2.8.3")).not.toThrow();
    expect(() => assertCurrentBranch("chore/release-2.8.2", "v2", "2.8.3")).toThrow(
      "Must be on v2 to release v2.8.3 (currently on 'chore/release-2.8.2')",
    );
  });
});

describe("stop before the tag — ruled behavior", () => {
  it("no flag: never a tag command in the plan across all states", () => {
    const states = [
      "create-source-pr",
      "await-source-pr",
      "create-main-pr",
      "await-main-pr",
      "tag-release",
      "push-local-tag",
    ] as const;

    for (const state of states) {
      const steps = planRelease({
        targetVersion: "2.8.3",
        sourceBranch: "v2",
        state,
      });
      const commands = steps.map((s) => s.command).filter(Boolean);
      for (const cmd of commands) {
        expect(cmd).not.toMatch(/^git tag/);
        expect(cmd).not.toMatch(/^git push origin v/);
      }
      const intoSource = state === "create-source-pr" || state === "await-source-pr";
      const next = intoSource ? "bun run release 2.8.3 --from v2" : "bun run release 2.8.3 --tag";
      expect(steps.some((s) => s.description.includes(next))).toBe(true);
    }
  });

  it("with --tag flag on verified release: includes tag and push commands", () => {
    const tagSteps = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      state: "tag-release",
      tag: true,
      verifiedSha: "425ecd4b9d6de757f5678a27df9da0fa7ec27b66",
    });
    const tagCommands = tagSteps.map((s) => s.command).filter(Boolean);
    expect(tagCommands).toContain(
      "git tag -a v2.8.3 425ecd4b9d6de757f5678a27df9da0fa7ec27b66 -m v2.8.3",
    );
    expect(tagCommands).toContain("git push origin v2.8.3");

    const pushSteps = planRelease({
      targetVersion: "2.8.3",
      sourceBranch: "v2",
      state: "push-local-tag",
      tag: true,
      verifiedSha: "425ecd4b9d6de757f5678a27df9da0fa7ec27b66",
    });
    const pushCommands = pushSteps.map((s) => s.command).filter(Boolean);
    expect(pushCommands).toEqual([
      "git fetch origin +refs/heads/main:refs/remotes/origin/main",
      "git push origin v2.8.3",
    ]);
  });

  it("with --tag flag and a failing precondition: stops with reason", () => {
    // Failing precondition 1: main PR is not merged yet (OPEN)
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        mainPr: {
          number: 360,
          title: "chore(release): v2.8.3",
          state: "OPEN",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          packageVersion: "2.8.3",
        },
        tag: true,
      }),
    ).toThrow("Cannot tag v2.8.3: pull request #360 into main is still open");

    // Failing precondition 2: no main PR found
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        mainPr: null,
        tag: true,
      }),
    ).toThrow("Cannot tag v2.8.3: no pull request into main found");

    // Failing precondition 3: check runs pending
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        mainPr: {
          number: 360,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "222",
          packageVersion: "2.8.3",
        },
        isMergeCommitAncestor: true,
        packageVersionAtMergeSha: "2.8.3",
        checkRuns: [{ name: "CI", status: "in_progress", conclusion: null }],
        tag: true,
      }),
    ).toThrow("Precondition failed: commit 222 has non-successful check runs");

    // Failing precondition 4: merge commit not on main
    expect(() =>
      detectReleaseState({
        currentVersion: "2.8.2",
        targetVersion: "2.8.3",
        remoteTagSha: null,
        localTagSha: null,
        mainPr: {
          number: 360,
          title: "chore(release): v2.8.3",
          state: "MERGED",
          headRefName: "v2",
          baseRefName: "main",
          headRefOid: "111",
          mergeCommitOid: "222",
          packageVersion: "2.8.3",
        },
        isMergeCommitAncestor: false,
        packageVersionAtMergeSha: "2.8.3",
        checkRuns: [{ name: "CI", status: "completed", conclusion: "success" }],
        tag: true,
      }),
    ).toThrow("Merge commit 222 from PR #360 is not an ancestor of origin/main");
  });
});

describe("parseLsRemoteTags", () => {
  it("extracts peeled sha when annotated tag is present", () => {
    const raw = "b93cb2bd74070eafe390b3c619aeadb293dca23f\trefs/tags/v2.8.1\nb626354e1d91e73ecbe4adbd2c81a49e4611c0bd\trefs/tags/v2.8.1^{}";
    expect(parseLsRemoteTags(raw, "v2.8.1")).toBe("b626354e1d91e73ecbe4adbd2c81a49e4611c0bd");
  });

  it("extracts direct sha for lightweight tag", () => {
    const raw = "b93cb2bd74070eafe390b3c619aeadb293dca23f\trefs/tags/v2.8.1";
    expect(parseLsRemoteTags(raw, "v2.8.1")).toBe("b93cb2bd74070eafe390b3c619aeadb293dca23f");
  });

  it("returns null when tag is not found", () => {
    expect(parseLsRemoteTags("", "v2.8.2")).toBeNull();
  });

  it("malformed ls-remote output for tags throws error", () => {
    expect(() => parseLsRemoteTags("not-a-sha refs/tags/v2.8.2", "v2.8.2")).toThrow(
      "Malformed git ls-remote tag output",
    );
  });
});

describe("parseRemoteBranchSha (fail-closed)", () => {
  it("extracts 40-hex SHA for remote branch", () => {
    const raw = "b626354e1d91e73ecbe4adbd2c81a49e4611c0bd\trefs/heads/main\n";
    expect(parseRemoteBranchSha(raw, "main")).toBe("b626354e1d91e73ecbe4adbd2c81a49e4611c0bd");
  });

  it("returns null when remote branch does not exist (empty output)", () => {
    expect(parseRemoteBranchSha("", "chore/release-2.8.3")).toBeNull();
  });

  it("malformed ls-remote output without 40-hex SHA throws error", () => {
    expect(() => parseRemoteBranchSha("fatal: repository not found", "main")).toThrow(
      "Malformed git ls-remote output for branch main: expected 40-hex SHA",
    );
  });
});

describe("typed validators for gh and git responses (fail-closed)", () => {
  const validPr = {
    number: 360,
    title: "chore(release): v2.8.2",
    state: "MERGED",
    headRefName: "v2",
    baseRefName: "main",
    headRefOid: "dccf137b59e8a9ffc907a37a859daaf7d1801110",
    mergedAt: "2026-10-09T12:00:00Z",
    mergeCommit: { oid: "dccf137b59e8a9ffc907a37a859daaf7d1801110" },
  };

  it("parsePrCandidate accepts fully valid candidate", () => {
    const pr = parsePrCandidate(validPr, "gh pr list");
    expect(pr.number).toBe(360);
    expect(pr.state).toBe("MERGED");
    expect(pr.headRefOid).toBe("dccf137b59e8a9ffc907a37a859daaf7d1801110");
  });

  const prTestCases: Array<{ name: string; mutate: (obj: any) => any; expectedField: string }> = [
    { name: "missing number", mutate: ({ number: _, ...r }) => r, expectedField: "number" },
    { name: "invalid non-numeric number", mutate: (r) => ({ ...r, number: "360" }), expectedField: "number" },
    { name: "invalid non-positive number", mutate: (r) => ({ ...r, number: 0 }), expectedField: "number" },
    { name: "missing title", mutate: ({ title: _, ...r }) => r, expectedField: "title" },
    { name: "missing state (reviewer probe)", mutate: ({ state: _, ...r }) => r, expectedField: "state" },
    { name: "invalid state enum", mutate: (r) => ({ ...r, state: "PENDING" }), expectedField: "state" },
    { name: "missing headRefName", mutate: ({ headRefName: _, ...r }) => r, expectedField: "headRefName" },
    { name: "missing baseRefName", mutate: ({ baseRefName: _, ...r }) => r, expectedField: "baseRefName" },
    { name: "missing headRefOid", mutate: ({ headRefOid: _, ...r }) => r, expectedField: "headRefOid" },
    { name: "invalid headRefOid length/format", mutate: (r) => ({ ...r, headRefOid: "deadbeef" }), expectedField: "headRefOid" },
    { name: "invalid mergedAt type", mutate: (r) => ({ ...r, mergedAt: 12345 }), expectedField: "mergedAt" },
    { name: "missing mergeCommit from merged PR", mutate: ({ mergeCommit: _, ...r }) => r, expectedField: "mergeCommit" },
    { name: "missing mergedAt from merged PR", mutate: ({ mergedAt: _, ...r }) => r, expectedField: "mergedAt" },
    { name: "invalid mergeCommit.oid format", mutate: (r) => ({ ...r, mergeCommit: { oid: "not-a-sha" } }), expectedField: "mergeCommit.oid" },
  ];

  for (const { name, mutate, expectedField } of prTestCases) {
    it(`parsePrCandidate fails closed on ${name}`, () => {
      const bad = mutate(validPr);
      expect(() => parsePrCandidate(bad, "gh pr list")).toThrow(`field '${expectedField}'`);
    });
  }

  const validCheckRun = {
    name: "Test & Build",
    status: "completed",
    conclusion: "success",
    app: { slug: "github-actions", name: "GitHub Actions" },
  };

  it("parseCheckRunItem accepts fully valid check run", () => {
    const item = parseCheckRunItem(validCheckRun, "gh api check-runs");
    expect(item.name).toBe("Test & Build");
    expect(item.status).toBe("completed");
    expect(item.conclusion).toBe("success");
    expect(item.app?.slug).toBe("github-actions");
  });

  const checkRunTestCases: Array<{ name: string; mutate: (obj: any) => any; expectedField: string }> = [
    { name: "missing name", mutate: ({ name: _, ...r }) => r, expectedField: "name" },
    { name: "missing status", mutate: ({ status: _, ...r }) => r, expectedField: "status" },
    { name: "invalid status enum", mutate: (r) => ({ ...r, status: "broken" }), expectedField: "status" },
    { name: "missing conclusion when completed", mutate: ({ conclusion: _, ...r }) => r, expectedField: "conclusion" },
    { name: "invalid conclusion enum", mutate: (r) => ({ ...r, conclusion: "bogus" }), expectedField: "conclusion" },
    { name: "missing app", mutate: ({ app: _, ...r }) => r, expectedField: "app" },
    { name: "missing app.slug", mutate: (r) => ({ ...r, app: { name: "GitHub Actions" } }), expectedField: "app.slug" },
    { name: "invalid conclusion type", mutate: (r) => ({ ...r, conclusion: 123 }), expectedField: "conclusion" },
  ];

  for (const { name, mutate, expectedField } of checkRunTestCases) {
    it(`parseCheckRunItem fails closed on ${name}`, () => {
      const bad = mutate(validCheckRun);
      expect(() => parseCheckRunItem(bad, "gh api check-runs")).toThrow(`field '${expectedField}'`);
    });
  }

  it("parseCompareResponse accepts valid compare output", () => {
    const validCompare = {
      status: "identical",
      ahead_by: 0,
      behind_by: 0,
      merge_base_commit: { sha: "a".repeat(40) },
    };
    expect(parseCompareResponse(JSON.stringify(validCompare), "gh api compare")).toEqual(validCompare);
  });

  it("parseCompareResponse fails closed on missing status", () => {
    expect(() => parseCompareResponse(JSON.stringify({}), "gh api compare")).toThrow("field 'status'");
  });

  it("parseCompareResponse fails closed on invalid status enum", () => {
    expect(() => parseCompareResponse(JSON.stringify({ status: "unknown" }), "gh api compare")).toThrow("field 'status'");
  });

  it("parseCompareResponse fails closed on missing ahead_by", () => {
    expect(() =>
      parseCompareResponse(
        JSON.stringify({ status: "identical", behind_by: 0, merge_base_commit: { sha: "a".repeat(40) } }),
        "gh api compare",
      ),
    ).toThrow("field 'ahead_by' is missing");
  });

  it("parseCompareResponse fails closed on missing behind_by", () => {
    expect(() =>
      parseCompareResponse(
        JSON.stringify({ status: "identical", ahead_by: 0, merge_base_commit: { sha: "a".repeat(40) } }),
        "gh api compare",
      ),
    ).toThrow("field 'behind_by' is missing");
  });

  it("parseCompareResponse fails closed on missing merge_base_commit", () => {
    expect(() =>
      parseCompareResponse(
        JSON.stringify({ status: "identical", ahead_by: 0, behind_by: 0 }),
        "gh api compare",
      ),
    ).toThrow("field 'merge_base_commit' is missing");
  });

  it("parseCompareResponse fails closed on invalid merge_base_commit.sha", () => {
    expect(() =>
      parseCompareResponse(
        JSON.stringify({ status: "identical", ahead_by: 0, behind_by: 0, merge_base_commit: { sha: "bad" } }),
        "gh api compare",
      ),
    ).toThrow("field 'merge_base_commit.sha' is missing or not a 40-hex SHA");
  });

  it("parsePackageJsonVersion accepts valid package.json", () => {
    expect(parsePackageJsonVersion(JSON.stringify({ version: "2.8.2" }), "test")).toBe("2.8.2");
  });

  it("parsePackageJsonVersion fails closed on missing version", () => {
    expect(() => parsePackageJsonVersion(JSON.stringify({}), "test")).toThrow("field 'version' is missing");
  });

  it("parsePackageJsonVersion fails closed on empty version", () => {
    expect(() => parsePackageJsonVersion(JSON.stringify({ version: "  " }), "test")).toThrow("field 'version' is missing or not a valid semver string");
  });
});

describe("table-driven declarative schema tests (fail-closed, generated from schema)", () => {
  function testSchemaFields(
    schemaName: string,
    schema: any,
    validFixture: Record<string, any>,
    cmdName = "test-cmd",
  ) {
    describe(`schema: ${schemaName}`, () => {
      it("accepts valid fixture", () => {
        expect(() => validateValue(validFixture, schema, cmdName)).not.toThrow();
      });

      for (const [key, def] of Object.entries<any>(schema.fields)) {
        const isRequired = def.requiredWhen ? def.requiredWhen(validFixture) : !def.optionalReason;

        if (isRequired) {
          it(`fails when required field '${key}' is missing`, () => {
            const bad = { ...validFixture };
            delete bad[key];
            expect(() => validateValue(bad, schema, cmdName)).toThrow(
              `Invalid response from ${cmdName}: field '${key}' is missing`,
            );
          });

          it(`fails when required field '${key}' is null`, () => {
            const bad = { ...validFixture, [key]: null };
            expect(() => validateValue(bad, schema, cmdName)).toThrow(
              `Invalid response from ${cmdName}: field '${key}' is missing`,
            );
          });
        } else {
          it(`accepts omission/null of optional field '${key}' (${def.optionalReason})`, () => {
            const omitted = { ...validFixture };
            delete omitted[key];
            expect(() => validateValue(omitted, schema, cmdName)).not.toThrow();

            const nulled = { ...validFixture, [key]: null };
            expect(() => validateValue(nulled, schema, cmdName)).not.toThrow();
          });
        }

        if (def.kind === "enum") {
          it(`fails when enum field '${key}' has invalid value`, () => {
            const bad = { ...validFixture, [key]: "INVALID_ENUM_VALUE" };
            expect(() => validateValue(bad, schema, cmdName)).toThrow(
              `Invalid response from ${cmdName}: field '${key}' is invalid (got INVALID_ENUM_VALUE)`,
            );
          });
        }

        if (def.kind === "scalar") {
          if (def.type === "sha40") {
            it(`fails when sha40 field '${key}' is invalid format`, () => {
              const bad = { ...validFixture, [key]: "not-a-valid-sha40" };
              expect(() => validateValue(bad, schema, cmdName)).toThrow(
                `field '${key}' is missing or not a 40-hex SHA`,
              );
            });
          } else if (def.type === "semver") {
            it(`fails when semver field '${key}' is invalid format`, () => {
              const bad = { ...validFixture, [key]: "invalid-semver" };
              expect(() => validateValue(bad, schema, cmdName)).toThrow(
                `field '${key}' is missing or not a valid semver string`,
              );
            });
          } else if (def.type === "positive-integer") {
            it(`fails when positive-integer field '${key}' is 0 or negative`, () => {
              const bad0 = { ...validFixture, [key]: 0 };
              expect(() => validateValue(bad0, schema, cmdName)).toThrow(
                `field '${key}' expected positive integer`,
              );
              const badNeg = { ...validFixture, [key]: -1 };
              expect(() => validateValue(badNeg, schema, cmdName)).toThrow(
                `field '${key}' expected positive integer`,
              );
            });
          } else if (def.type === "non-negative-integer") {
            it(`fails when non-negative-integer field '${key}' is negative`, () => {
              const badNeg = { ...validFixture, [key]: -1 };
              expect(() => validateValue(badNeg, schema, cmdName)).toThrow(
                `field '${key}' expected non-negative integer`,
              );
            });
          } else if (def.type === "non-empty-string") {
            it(`fails when non-empty-string field '${key}' is blank`, () => {
              const badBlank = { ...validFixture, [key]: "   " };
              expect(() => validateValue(badBlank, schema, cmdName)).toThrow(
                `field '${key}' is missing or empty`,
              );
            });
          }
        }

        if (def.kind === "object") {
          it(`fails when object field '${key}' is not an object`, () => {
            const bad = { ...validFixture, [key]: "not-an-object" };
            expect(() => validateValue(bad, schema, cmdName)).toThrow(
              `Invalid response from ${cmdName}: expected object at '${key}'`,
            );
          });
          for (const [nestedKey, nestedDef] of Object.entries<any>(def.schema.fields)) {
            const nestedPath = `${key}.${nestedKey}`;
            const isNestedRequired = nestedDef.requiredWhen
              ? nestedDef.requiredWhen(validFixture[key])
              : !nestedDef.optionalReason;
            if (isNestedRequired) {
              it(`fails when nested required field '${nestedPath}' is missing`, () => {
                const badNested = { ...validFixture[key] };
                delete badNested[nestedKey];
                const bad = { ...validFixture, [key]: badNested };
                expect(() => validateValue(bad, schema, cmdName)).toThrow(
                  `Invalid response from ${cmdName}: field '${nestedPath}' is missing`,
                );
              });
            }
            if (nestedDef.kind === "scalar" && nestedDef.type === "sha40") {
              it(`fails when nested sha40 field '${nestedPath}' is invalid`, () => {
                const badNested = { ...validFixture[key], [nestedKey]: "bad-sha" };
                const bad = { ...validFixture, [key]: badNested };
                expect(() => validateValue(bad, schema, cmdName)).toThrow(
                  `field '${nestedPath}' is missing or not a 40-hex SHA`,
                );
              });
            }
          }
        }
      }
    });
  }

  testSchemaFields("mergeCommitOidSchema", mergeCommitOidSchema, {
    oid: "a".repeat(40),
  });

  testSchemaFields("prCandidateSchema (state=MERGED)", prCandidateSchema, {
    number: 360,
    title: "chore(release): v2.8.3",
    state: "MERGED",
    headRefName: "v2",
    baseRefName: "main",
    headRefOid: "a".repeat(40),
    mergedAt: "2026-10-09T10:00:00Z",
    mergeCommit: { oid: "b".repeat(40) },
  });

  testSchemaFields("prCandidateSchema (state=OPEN)", prCandidateSchema, {
    number: 360,
    title: "chore(release): v2.8.3",
    state: "OPEN",
    headRefName: "v2",
    baseRefName: "main",
    headRefOid: "a".repeat(40),
    mergedAt: null,
    mergeCommit: null,
  });

  testSchemaFields("prStateSchema", prStateSchema, {
    state: "MERGED",
  });

  testSchemaFields("prMergeCommitSchema", prMergeCommitSchema, {
    mergeCommit: { oid: "c".repeat(40) },
  });

  testSchemaFields("checkRunAppSchema", checkRunAppSchema, {
    slug: "github-actions",
    name: "GitHub Actions",
  });

  testSchemaFields("checkRunItemSchema (status=completed)", checkRunItemSchema, {
    name: "Test & Build",
    status: "completed",
    conclusion: "success",
    app: { slug: "github-actions", name: "GitHub Actions" },
  });

  testSchemaFields("checkRunItemSchema (status=in_progress)", checkRunItemSchema, {
    name: "Test & Build",
    status: "in_progress",
    app: { slug: "github-actions", name: "GitHub Actions" },
  });

  testSchemaFields("checkRunsPageSchema", checkRunsPageSchema, {
    total_count: 1,
    check_runs: [
      {
        name: "Test & Build",
        status: "completed",
        conclusion: "success",
        app: { slug: "github-actions", name: "GitHub Actions" },
      },
    ],
  });

  testSchemaFields("compareSchema", compareSchema, {
    status: "ahead",
    ahead_by: 1,
    behind_by: 0,
    merge_base_commit: { sha: "d".repeat(40) },
  });

  testSchemaFields("packageJsonSchema", packageJsonSchema, {
    version: "2.8.2",
  });

  testSchemaFields("ghContentSchema", ghContentSchema, {
    content: "dGVzdA==",
  });
});


describe("main-only releases", () => {
  it("derives main for 3.x and accepts the explicit main flag", () => {
    expect(sourceBranchFor("3.3.5")).toBe("main");
    expect(parseArgs(["3.3.5", "--from", "main"])).toMatchObject({ from: "main" });
  });

  it("stops the release plan after the PR instead of waiting for the merge", () => {
    const steps = planRelease({ targetVersion: "3.3.5", sourceBranch: "main", state: "create-source-pr" });
    expect(steps.some((step) => step.description.startsWith("Wait for PR"))).toBe(false);
    expect(steps.some((step) => step.command?.startsWith("gh pr merge"))).toBe(false);
    expect(steps.some((step) => step.description.includes("after the operator's pinned merge"))).toBe(true);
    expect(steps.some((step) => step.description.includes("bun run release 3.3.5 --tag"))).toBe(true);
  });

  it("keeps the merge poll on the plan when --wait is set", () => {
    expect(parseArgs(["3.3.5", "--wait"])).toMatchObject({ wait: true });
    const steps = planRelease({ targetVersion: "3.3.5", sourceBranch: "main", state: "create-source-pr", wait: true });
    expect(steps.some((step) => step.description.startsWith("Wait for PR"))).toBe(true);
  });

  it("plans one release PR into main and never a main-to-main promotion", () => {
    const steps = planRelease({ targetVersion: "3.3.5", sourceBranch: "main", state: "create-source-pr" });
    const commands = steps.flatMap(step => step.command ? [step.command] : []);
    expect(commands.filter(command => command.startsWith("gh pr create"))).toHaveLength(1);
    expect(commands).toContain('gh pr create --base main --head chore/release-3.3.5 --title "chore(release): v3.3.5" --body "Release commit for v3.3.5."');
    expect(commands).toContain("git checkout -b chore/release-3.3.5 origin/main");
    expect(commands.some(command => /git (checkout main|pull)/.test(command))).toBe(false);
  });

  it("tags the verified SHA without checking out or returning to held branches", () => {
    const steps = planRelease({ targetVersion: "3.3.5", sourceBranch: "main", state: "tag-release", tag: true, verifiedSha: "1234" });
    const commands = steps.flatMap(step => step.command ? [step.command] : []);
    expect(commands).toEqual(["git fetch origin +refs/heads/main:refs/remotes/origin/main", "git tag -a v3.3.5 1234 -m v3.3.5", "git push origin v3.3.5"]);
    const retry = planRelease({ targetVersion: "3.3.5", sourceBranch: "main", state: "push-local-tag", tag: true, verifiedSha: "1234" });
    expect(retry.flatMap(step => step.command ? [step.command] : [])).toEqual([
      "git fetch origin +refs/heads/main:refs/remotes/origin/main",
      "git push origin v3.3.5",
    ]);
  });
});


describe("main release guards", () => {
  it("does not plan a promotion from main to itself in any pre-tag state", () => {
    for (const state of ["create-source-pr", "await-source-pr", "create-main-pr", "await-main-pr"] as const) {
      const commands = planRelease({ targetVersion: "3.3.5", sourceBranch: "main", state }).flatMap(step => step.command ? [step.command] : []);
      expect(commands.filter(command => command.startsWith("gh pr create"))).toHaveLength(state.startsWith("create") ? 1 : 0);
      expect(commands.some(command => command.includes("--head main"))).toBe(false);
      expect(commands.some(command => /git (checkout main|pull)/.test(command))).toBe(false);
    }
  });

  it("blocks another open release into main without blocking ordinary feature PRs", () => {
    const candidate = { number: 501, title: "release", state: "OPEN" as const, headRefName: "chore/release-3.3.5", baseRefName: "main", headRefOid: "abc", packageVersion: "3.3.5" };
    expect(detectBlockingPr([candidate], "main", "3.3.6")).toBe(candidate);
    expect(detectBlockingPr([candidate], "main", "3.3.5")).toBeNull();
    expect(detectBlockingPr([{ ...candidate, headRefName: "feature" }], "main", "3.3.6")).toBeNull();
  });
});

const RELEASE_MERGE = "a".repeat(40);
const LATER_ON_MAIN = "b".repeat(40);
const ALSO_LATER = "c".repeat(40);
const RELEASE_GREEN_CHECKS: readonly CheckRunInfo[] = [
  { name: "Test & Build", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
  { name: "Browser suites", status: "completed", conclusion: "success", app: { slug: "github-actions" } },
];

/** A merged main release whose tag would otherwise be the release merge. */
const mergedRelease = (tag = true) => ({
  currentVersion: "3.8.11",
  targetVersion: "3.8.11",
  remoteTagSha: null,
  localTagSha: null,
  tag,
  sourceBranch: "main" as const,
  mainPr: {
    number: 900,
    title: "chore(release): v3.8.11",
    state: "MERGED" as const,
    headRefName: "chore/release-3.8.11",
    baseRefName: "main",
    headRefOid: "1".repeat(40),
    mergeCommitOid: RELEASE_MERGE,
  },
  mainPrMergeParents: ["2".repeat(40), "1".repeat(40)],
  isMergeCommitAncestor: true,
  packageVersionAtMergeSha: "3.8.11",
  checkRuns: RELEASE_GREEN_CHECKS,
});

describe("tag target when main has moved past the release merge", () => {
  const later = [
    { oid: LATER_ON_MAIN, subject: "fix: keep the release fix" },
    { oid: ALSO_LATER, subject: "docs: record the size row" },
  ] as const;

  it("tags the release merge when that merge is still main's first-parent tip", () => {
    expect(detectReleaseState({ ...mergedRelease(), commitsAfterMerge: [] })).toBe("tag-release");
  });

  it("refuses to tag and lists the later first-parent commits, with or without --tag", () => {
    for (const tag of [true, false]) {
      expect(() => detectReleaseState({ ...mergedRelease(tag), commitsAfterMerge: later })).toThrow(
        new RegExp(
          `Cannot tag v3\\.8\\.11 at release merge ${RELEASE_MERGE}[\\s\\S]*--at <full oid>[\\s\\S]*${LATER_ON_MAIN} fix: keep the release fix[\\s\\S]*${ALSO_LATER} docs: record the size row`,
        ),
      );
    }
  });

  it("tags a later commit named with --at when it is on the first-parent line and still the release", () => {
    expect(
      detectReleaseState({
        ...mergedRelease(),
        commitsAfterMerge: later,
        tagAt: LATER_ON_MAIN,
        tagAtOnFirstParent: true,
        tagAtDescendsFromMerge: true,
        packageVersionAtTagAt: "3.8.11",
        tagAtCheckRuns: RELEASE_GREEN_CHECKS,
      }),
    ).toBe("tag-release");
  });

  it("refuses --at when the commit is off the first-parent line", () => {
    expect(() =>
      detectReleaseState({
        ...mergedRelease(),
        commitsAfterMerge: later,
        tagAt: "d".repeat(40),
        tagAtOnFirstParent: false,
        tagAtDescendsFromMerge: true,
        packageVersionAtTagAt: "3.8.11",
        tagAtCheckRuns: RELEASE_GREEN_CHECKS,
      }),
    ).toThrow("is not on origin/main's first-parent line");
  });

  it("refuses --at when the commit does not descend from the release merge", () => {
    expect(() =>
      detectReleaseState({
        ...mergedRelease(),
        commitsAfterMerge: later,
        tagAt: "e".repeat(40),
        tagAtOnFirstParent: true,
        tagAtDescendsFromMerge: false,
        packageVersionAtTagAt: "3.8.11",
        tagAtCheckRuns: RELEASE_GREEN_CHECKS,
      }),
    ).toThrow(`does not descend from release merge ${RELEASE_MERGE}`);
  });

  it("refuses --at when package.json is no longer the release version", () => {
    expect(() =>
      detectReleaseState({
        ...mergedRelease(),
        commitsAfterMerge: later,
        tagAt: LATER_ON_MAIN,
        tagAtOnFirstParent: true,
        tagAtDescendsFromMerge: true,
        packageVersionAtTagAt: "3.8.12",
        tagAtCheckRuns: RELEASE_GREEN_CHECKS,
      }),
    ).toThrow(`package.json at --at ${LATER_ON_MAIN} is v3.8.12, not v3.8.11`);
  });

  it("refuses --at when that commit's check runs are red", () => {
    expect(() =>
      detectReleaseState({
        ...mergedRelease(),
        commitsAfterMerge: later,
        tagAt: LATER_ON_MAIN,
        tagAtOnFirstParent: true,
        tagAtDescendsFromMerge: true,
        packageVersionAtTagAt: "3.8.11",
        tagAtCheckRuns: [
          { name: "Test & Build", status: "completed", conclusion: "failure", app: { slug: "github-actions" } },
          RELEASE_GREEN_CHECKS[1]!,
        ],
      }),
    ).toThrow(`commit ${LATER_ON_MAIN} has non-successful check runs`);
  });

  it("refuses --at that is not a full oid", () => {
    expect(() =>
      detectReleaseState({
        ...mergedRelease(),
        commitsAfterMerge: later,
        tagAt: LATER_ON_MAIN.slice(0, 12),
        tagAtOnFirstParent: true,
        tagAtDescendsFromMerge: true,
        packageVersionAtTagAt: "3.8.11",
        tagAtCheckRuns: RELEASE_GREEN_CHECKS,
      }),
    ).toThrow(`--at ${LATER_ON_MAIN.slice(0, 12)} is not a full oid`);
  });

  it("parses --at and plans the annotated tag at that commit", () => {
    expect(parseArgs(["3.8.11", "--dry-run", "--tag", "--at", LATER_ON_MAIN])).toEqual({
      kind: "exact",
      version: "3.8.11",
      from: null,
      dryRun: true,
      tag: true,
      at: LATER_ON_MAIN,
    });
    expect(() => parseArgs(["3.8.11", "--at"])).toThrow(USAGE);

    const tagged = planRelease({
      targetVersion: "3.8.11",
      sourceBranch: "main",
      state: "tag-release",
      tag: true,
      verifiedSha: RELEASE_MERGE,
      tagAt: LATER_ON_MAIN,
    });
    expect(tagged.flatMap((step) => (step.command ? [step.command] : []))).toEqual([
      "git fetch origin +refs/heads/main:refs/remotes/origin/main",
      `git tag -a v3.8.11 ${LATER_ON_MAIN} -m v3.8.11`,
      "git push origin v3.8.11",
    ]);

    const held = planRelease({
      targetVersion: "3.8.11",
      sourceBranch: "main",
      state: "tag-release",
      verifiedSha: RELEASE_MERGE,
      tagAt: LATER_ON_MAIN,
    });
    expect(held[0]?.description).toContain(`bun run release 3.8.11 --tag --at ${LATER_ON_MAIN}`);
    expect(held.map((step) => step.command).filter(Boolean)).toEqual([]);
  });

  const atLater = {
    commitsAfterMerge: later,
    tagAt: LATER_ON_MAIN,
    tagAtOnFirstParent: true,
    tagAtDescendsFromMerge: true,
    packageVersionAtTagAt: "3.8.11",
    tagAtCheckRuns: RELEASE_GREEN_CHECKS,
  };

  it("allows --at of the release merge when that merge is still the first-parent tip", () => {
    expect(
      detectReleaseState({
        ...mergedRelease(),
        commitsAfterMerge: [],
        tagAt: RELEASE_MERGE,
        tagAtOnFirstParent: true,
        tagAtDescendsFromMerge: true,
        packageVersionAtTagAt: "3.8.11",
        tagAtCheckRuns: RELEASE_GREEN_CHECKS,
      }),
    ).toBe("tag-release");
  });

  it("refuses --at of the release merge itself once later first-parent commits exist", () => {
    expect(() =>
      detectReleaseState({
        ...mergedRelease(),
        localTagSha: RELEASE_MERGE,
        commitsAfterMerge: later,
        tagAt: RELEASE_MERGE,
        tagAtOnFirstParent: true,
        tagAtDescendsFromMerge: true,
        packageVersionAtTagAt: "3.8.11",
        tagAtCheckRuns: RELEASE_GREEN_CHECKS,
      }),
    ).toThrow(
      `--at ${RELEASE_MERGE} is the release merge, and origin/main has first-parent commits after it`,
    );
  });

  it("does not let red checks on the release merge block a green --at commit", () => {
    expect(
      detectReleaseState({
        ...mergedRelease(),
        checkRuns: [
          { name: "Test & Build", status: "completed", conclusion: "failure", app: { slug: "github-actions" } },
          RELEASE_GREEN_CHECKS[1]!,
        ],
        ...atLater,
      }),
    ).toBe("tag-release");
  });

  it("treats a remote tag at the --at commit as already tagged", () => {
    expect(
      detectReleaseState({
        ...mergedRelease(),
        remoteTagSha: LATER_ON_MAIN,
        ...atLater,
      }),
    ).toBe("already-tagged");
  });

  it("refuses a remote tag that differs from --at", () => {
    expect(() =>
      detectReleaseState({
        ...mergedRelease(),
        remoteTagSha: RELEASE_MERGE,
        ...atLater,
      }),
    ).toThrow(
      `Remote tag v3.8.11 points to ${RELEASE_MERGE}, but verified commit is ${LATER_ON_MAIN}`,
    );
  });

  it("tells a verified local tag to push with the same --at", () => {
    const held = planRelease({
      targetVersion: "3.8.11",
      sourceBranch: "main",
      state: "push-local-tag",
      verifiedSha: LATER_ON_MAIN,
      tagAt: LATER_ON_MAIN,
      localTagSha: LATER_ON_MAIN,
    });
    expect(held[0]?.description).toContain(`bun run release 3.8.11 --tag --at ${LATER_ON_MAIN}`);
    expect(held.map((step) => step.command).filter(Boolean)).toEqual([]);
  });

  it("plans a fetch that updates the origin/main remote-tracking ref", () => {
    const tagged = planRelease({
      targetVersion: "3.8.11",
      sourceBranch: "main",
      state: "tag-release",
      tag: true,
      verifiedSha: LATER_ON_MAIN,
      tagAt: LATER_ON_MAIN,
    });
    const fetch = tagged.map((step) => step.command).find((command) => command?.startsWith("git fetch"));
    expect(fetch).toContain("refs/remotes/origin/main");
  });
});
