/**
 * Select and run the unit tests that cover a change.
 *
 *   bun run test:affected [base]     # default base origin/main
 *   bun run test:affected --list
 *
 * The map is scripts/test-map.json. Shared code (core, rendering, events,
 * types, constants, styles, the package entry, the lockfile, CI) runs the
 * full unit suite. A source file the map does not name does too. Every other
 * change under src/ also runs the shipped-exports check: a barrel can drop a
 * public name and still pass the tests named for that folder. A docs-only
 * change typechecks and does not run tests. Browser scripts and the size and
 * heap gates are printed; this command runs unit tests only. CI is unchanged.
 */

import { execFileSync, spawnSync } from "node:child_process";
import map from "./test-map.json";

export interface Area {
  prefix: string;
  unit: string[];
  browser: string[];
  gates: string[];
}

export interface TestMap {
  fullPrefixes: string[];
  fullFiles: string[];
  docPrefixes: string[];
  docSuffixes: string[];
  browsers: string[];
  areas: Area[];
}

export type Selection =
  | { kind: "typecheck" }
  | { kind: "full" }
  | { kind: "selected"; unit: string[]; browser: string[]; gates: string[] };

const typedMap = map as TestMap;

const starts = (file: string, prefix: string): boolean =>
  prefix.endsWith("/") ? file.startsWith(prefix) : file === prefix;

const isDoc = (file: string, spec: TestMap): boolean =>
  spec.docSuffixes.some((suffix) => file.endsWith(suffix)) ||
  spec.docPrefixes.some((prefix) => file.startsWith(prefix));

const isFullPath = (file: string, spec: TestMap): boolean =>
  spec.fullFiles.includes(file) || spec.fullPrefixes.some((prefix) => starts(file, prefix));

const areaFor = (file: string, spec: TestMap): Area | null => {
  let best: Area | null = null;
  for (const area of spec.areas) {
    if (!starts(file, area.prefix)) continue;
    if (!best || area.prefix.length > best.prefix.length) best = area;
  }
  return best;
};

const uniq = (paths: string[]): string[] => [...new Set(paths)].sort();

/** A public re-export can change the package surface without failing a plugin test. */
const SHIPPED_EXPORTS = "test/scripts/shipped-exports.test.ts";

/** What to run for these paths. `files` is a repo-relative list, already split. */
export function selectAffected(files: readonly string[], spec: TestMap = typedMap): Selection {
  if (files.length === 0) return { kind: "selected", unit: [], browser: [], gates: [] };

  const unit: string[] = [];
  const browser: string[] = [];
  const gates: string[] = [];
  let docsOnly = true;

  for (const file of files) {
    // A path under src/ is source even when it ends in .md. Doc suffixes apply
    // only outside src/, so an unmapped src/*.md cannot skip the suite.
    const source = file.startsWith("src/");
    if (!source && isDoc(file, spec)) continue;
    docsOnly = false;

    if (isFullPath(file, spec)) return { kind: "full" };

    const area = areaFor(file, spec);
    if (area) {
      unit.push(...area.unit);
      browser.push(...area.browser);
      gates.push(...area.gates);
      continue;
    }

    if (!source && spec.browsers.includes(file)) {
      browser.push(file);
      continue;
    }

    if (!source && file.startsWith("test/") && file.endsWith(".test.ts")) {
      unit.push(file);
      continue;
    }

    // A source file the map does not name, or any other unmapped path.
    return { kind: "full" };
  }

  if (docsOnly) return { kind: "typecheck" };
  if (files.some((file) => file.startsWith("src/"))) unit.push(SHIPPED_EXPORTS);
  return { kind: "selected", unit: uniq(unit), browser: uniq(browser), gates: uniq(gates) };
}

/**
 * Paths from `git diff --name-status`. A rename or copy contributes both
 * sides, so deleting or renaming a file under src/ still counts the old path.
 */
export function pathsFromDiffStatus(status: string): string[] {
  const paths: string[] = [];
  for (const line of status.split("\n")) {
    if (line.length === 0) continue;
    const parts = line.split("\t");
    const kind = parts[0] ?? "";
    if (kind.startsWith("R") || kind.startsWith("C")) {
      if (parts[1]) paths.push(parts[1]);
      if (parts[2]) paths.push(parts[2]);
      continue;
    }
    const path = parts.length > 1 ? parts[1] : parts[0];
    if (path) paths.push(path);
  }
  return paths;
}

export function formatSelection(selection: Selection, spec: TestMap = typedMap): string {
  if (selection.kind === "typecheck") return "typecheck\n";
  if (selection.kind === "full") {
    const lines = ["full suite", "browser:"];
    for (const file of spec.browsers) lines.push(`  ${file}`);
    lines.push("gates:", "  heap", "  size", "");
    return lines.join("\n");
  }
  const lines = ["unit:"];
  for (const file of selection.unit) lines.push(`  ${file}`);
  lines.push("browser:");
  for (const file of selection.browser) lines.push(`  ${file}`);
  lines.push("gates:");
  for (const gate of selection.gates) lines.push(`  ${gate}`);
  lines.push("");
  return lines.join("\n");
}

function changedFiles(base: string): string[] {
  const text = (args: string[]): string => execFileSync("git", args, { encoding: "utf8" });
  const committed = pathsFromDiffStatus(text(["diff", "--name-status", `${base}...HEAD`]));
  const unstaged = pathsFromDiffStatus(text(["diff", "--name-status"]));
  const staged = pathsFromDiffStatus(text(["diff", "--name-status", "--cached"]));
  const untracked = text(["ls-files", "--others", "--exclude-standard"])
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  return uniq([...committed, ...unstaged, ...staged, ...untracked]);
}

function run(command: string, args: string[]): number {
  const child = spawnSync(command, args, { stdio: "inherit" });
  return child.status ?? 1;
}

function main(): void {
  const args = process.argv.slice(2);
  const listOnly = args.includes("--list");
  const base = args.find((arg) => arg !== "--list") ?? "origin/main";
  const selection = selectAffected(changedFiles(base));
  process.stdout.write(formatSelection(selection));
  if (listOnly) return;
  if (selection.kind === "typecheck") process.exit(run("bun", ["run", "typecheck"]));
  if (selection.kind === "full") process.exit(run("bun", ["test"]));
  if (selection.unit.length === 0) return;
  process.exit(run("bun", ["test", ...selection.unit]));
}

if (import.meta.main) main();
