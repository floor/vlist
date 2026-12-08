/**
 * Select and run the unit tests that cover a change.
 *
 *   bun run test:affected [base]     # default base origin/main
 *   bun run test:affected --list
 *
 * The selection is safe by construction, not by a hand-kept map:
 *
 * - Shared source (core, rendering, utils, events, types, constants, index,
 *   internals, styles, frameworks), any non-TypeScript file under src/, a
 *   renamed or deleted file, and any import the graph cannot resolve run the
 *   full suite.
 * - A change inside a plugin folder selects every test that imports a changed
 *   file directly or transitively (reverse import graph over src/, test/ and
 *   scripts/), plus every test that reads src as a tree (a repo-level guard).
 * - Any change under src/ lists every browser script: a subset cannot be
 *   proven, and a plugin can build on another (table on grid).
 * - A docs-only change typechecks.
 *
 * Only unit tests run here; browser scripts and the size and heap gates are
 * printed. CI is unchanged and runs the full gate.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, relative } from "node:path";
import map from "./test-map.json";

export interface TestMap {
  fullPrefixes: string[];
  fullFiles: string[];
  docPrefixes: string[];
  docSuffixes: string[];
  /** The scripts/*-browser.mjs files of the package.json test:browser script. */
  browsers: string[];
}

/** The import graph of src/, test/ and scripts/. Paths are repo-relative. */
export interface Graph {
  /** file to the repo-relative files it imports, resolved */
  imports: Map<string, string[]>;
  /** files with an import that could not be resolved to a file */
  unresolved: string[];
  /** files that read src through the filesystem, a glob or the compiler, or start a subprocess */
  readsSrc: Set<string>;
  /** scripts/ files that package.json scripts run (CI entry points) */
  entries: string[];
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

const uniq = (paths: Iterable<string>): string[] => [...new Set(paths)].sort();

const ROOT = join(import.meta.dir, "..");

const SOURCE_EXT = /\.(?:ts|tsx|mjs|js)$/;
const isTypeScript = (file: string): boolean => /\.tsx?$/.test(file);
const isTest = (file: string): boolean => file.startsWith("test/") && file.endsWith(".test.ts");

/** src/plugins/<name>/file — the only source that may select a subset. */
const pluginLeaf = (file: string): boolean => /^src\/plugins\/[^/]+\/.+/.test(file);

// ---------------------------------------------------------------- graph

// Only comments that start a line: a glob such as "src/**/*.ts" holds a block
// comment opener and closer, and stripping it would hide code from the parser.
const stripComments = (text: string): string =>
  text.replace(/^[ \t]*\/\*[\s\S]*?\*\//gm, "").replace(/^\s*\/\/.*$/gm, "");

interface ParsedImports {
  specs: string[];
  /** an import or require whose target is not a string literal and carries no marker */
  dynamic: boolean;
}

/**
 * A comment on the line just above one computed import, saying that this
 * import loads built output, never src. It covers that one import only: any
 * other computed import in the same file still counts as unresolved.
 */
export const BUILD_OUTPUT_MARKER = "test-affected: computed import loads build output";

const COMPUTED_IMPORT = /\b(?:import|require)\s*\(\s*(?!["'][^"'`]*["']\s*\))/g;

/** True when a computed import in the text is not covered by a marker on the line above it. */
function hasUnmarkedComputedImport(raw: string): boolean {
  const lines = raw.split("\n");
  // Blank comment-only lines but keep the line count, then match over the whole
  // text: `import` and `(` may sit on different lines.
  const masked = lines.map((line) => (/^\s*(?:\/\/|\*|\/\*)/.test(line) ? "" : line)).join("\n");
  const perLine = new Map<number, number>();
  for (const match of masked.matchAll(COMPUTED_IMPORT)) {
    const line = masked.slice(0, match.index).split("\n").length - 1;
    perLine.set(line, (perLine.get(line) ?? 0) + 1);
  }
  for (const [line, count] of perLine) {
    // A marker covers exactly one computed import, starting on the next line.
    const marked = (lines[line - 1] ?? "").includes(BUILD_OUTPUT_MARKER);
    if (!marked || count > 1) return true;
  }
  return false;
}

/** Static, re-export, side-effect, dynamic-literal and require specifiers. */
export function parseImports(raw: string): ParsedImports {
  const text = stripComments(raw);
  const specs: string[] = [];
  const patterns = [
    /\bfrom\s*["']([^"']+)["']/g,
    /\bimport\s*["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) if (match[1]) specs.push(match[1]);
  }
  return { specs, dynamic: hasUnmarkedComputedImport(raw) };
}

const FS_API =
  /\b(?:readFileSync|readFile|readdirSync|readdir|statSync|existsSync|Bun\.file|Bun\.Glob|scanSync|globSync|glob|readConfigFile|createProgram)\b/;
const SRC_REF = /["'`/]src(?:["'`/]|$)/m;

/** Starts a subprocess, which may load any source or build output: the graph cannot follow it. */
const SPAWN_API = /\bBun\.spawn(?:Sync)?\b|child_process|\bBun\.\$|\$`/;

/**
 * Reads src as data, not as an import, or starts a subprocess: a repo-level
 * guard when it is a test (or a helper a test imports).
 */
export const readsSrcTree = (text: string): boolean => {
  // Comments are kept on purpose: over-detecting a guard is safe, missing one is not.
  return (
    (FS_API.test(text) && SRC_REF.test(text)) ||
    (/readConfigFile\s*\(/.test(text) && /tsconfig/.test(text)) ||
    SPAWN_API.test(text)
  );
};

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** The repo-relative file a relative specifier names, or null. */
function resolveSpec(root: string, from: string, spec: string): string | null {
  const base = normalize(join(dirname(from), spec));
  const swapped = base.replace(/\.m?js$/, "");
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mjs`,
    `${base}.js`,
    `${swapped}.ts`,
    join(base, "index.ts"),
    join(base, "index.js"),
  ];
  for (const candidate of candidates) {
    if (isFile(join(root, candidate))) return candidate;
  }
  return null;
}

export function buildGraph(root: string = ROOT, browsers: readonly string[] = typedMap.browsers): Graph {
  const imports = new Map<string, string[]>();
  const unresolved: string[] = [];
  const readsSrc = new Set<string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${entry.name}`;
      if (entry.isDirectory()) {
        walk(rel);
        continue;
      }
      if (!SOURCE_EXT.test(entry.name)) continue;
      const text = readFileSync(join(root, rel), "utf8");
      const parsed = parseImports(text);
      const targets: string[] = [];
      // A computed import may load any module, a plugin included, so the graph
      // cannot account for it: the full suite runs. Two exceptions only: a
      // browser script listed in test:browser (every src change already runs
      // them all; a helper that only looks like one is not exempt), and one
      // import marked on the line above as loading build output.
      let broken = parsed.dynamic && !browsers.includes(rel);
      for (const spec of parsed.specs) {
        if (!spec.startsWith(".")) continue;
        const target = resolveSpec(root, rel, spec);
        if (target) targets.push(target);
        else broken = true;
      }
      imports.set(rel, uniq(targets));
      if (broken) unresolved.push(rel);
      if (!rel.startsWith("src/") && readsSrcTree(text)) readsSrc.add(rel);
    }
  };
  for (const dir of ["src", "test", "scripts"]) walk(dir);
  return { imports, unresolved: uniq(unresolved), readsSrc, entries: packageScriptEntries(root) };
}

/** reverse edges: file to the files that import it */
function dependentsOf(graph: Graph): Map<string, string[]> {
  const reverse = new Map<string, string[]>();
  for (const [file, targets] of graph.imports) {
    for (const target of targets) {
      const list = reverse.get(target);
      if (list) list.push(file);
      else reverse.set(target, [file]);
    }
  }
  return reverse;
}

/** The changed files and everything that imports one of them, transitively. */
export function closureOf(changed: readonly string[], graph: Graph): Set<string> {
  const reverse = dependentsOf(graph);
  const seen = new Set<string>(changed);
  const queue: string[] = [...changed];
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    for (const dependent of reverse.get(next) ?? []) {
      if (seen.has(dependent)) continue;
      seen.add(dependent);
      queue.push(dependent);
    }
  }
  return seen;
}

/**
 * Tests that read src as a tree, found from the files themselves: the test
 * reads it, or imports (transitively, outside src) a helper that does.
 */
export function guardTests(graph: Graph): string[] {
  if (graph.readsSrc.size === 0) return [];
  const guards = closureOf([...graph.readsSrc], graph);
  return uniq([...guards].filter(isTest));
}

/** The scripts/ files that package.json scripts run, as repo-relative paths. */
export function packageScriptEntries(root: string = ROOT): string[] {
  let scripts: Record<string, string> = {};
  try {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts?: Record<string, string> };
    scripts = pkg.scripts ?? {};
  } catch {
    return [];
  }
  const entries: string[] = [];
  for (const command of Object.values(scripts)) {
    for (const match of command.matchAll(/(?:^|[\s"'])(scripts\/[\w./-]+\.(?:ts|mjs|js))/g)) {
      if (match[1]) entries.push(match[1]);
    }
  }
  return uniq(entries);
}

/**
 * True when a test or a package.json entry point imports, directly or transitively, a file the graph cannot
 * account for. A file no test reaches cannot change a test's outcome; listed
 * browser scripts are exempt in buildGraph and run in full on any src change.
 */
export function testsReachUnresolved(graph: Graph): boolean {
  if (graph.unresolved.length === 0) return false;
  const broken = new Set(graph.unresolved);
  const seen = new Set<string>();
  const queue: string[] = [...graph.imports.keys()].filter(isTest);
  // CI and package.json entry points (bun run heap, size, docs:check, ...)
  // run scripts that are not tests: they count as roots too.
  for (const entry of graph.entries) if (graph.imports.has(entry)) queue.push(entry);
  for (let next = queue.pop(); next !== undefined; next = queue.pop()) {
    if (seen.has(next)) continue;
    seen.add(next);
    if (broken.has(next)) return true;
    for (const target of graph.imports.get(next) ?? []) queue.push(target);
  }
  return false;
}

// ------------------------------------------------------------ selection

/** What to run for these paths. `files` is a repo-relative list, already split. */
export function selectAffected(
  files: readonly string[],
  spec: TestMap = typedMap,
  graph: Graph = buildGraph(),
): Selection {
  if (files.length === 0) return { kind: "selected", unit: [], browser: [], gates: [] };

  const changed: string[] = [];
  const browser: string[] = [];
  let sourceChanged = false;
  let docsOnly = true;

  for (const file of files) {
    // A path under src/ is source even when it ends in .md. Doc suffixes apply
    // only outside src/, so an unmapped src/*.md cannot skip the suite.
    const source = file.startsWith("src/");
    if (!source && isDoc(file, spec)) continue;
    docsOnly = false;

    if (isFullPath(file, spec)) return { kind: "full" };
    if (source) {
      if (!pluginLeaf(file) || !isTypeScript(file)) return { kind: "full" };
      sourceChanged = true;
    }
    // Not in the graph: a deleted or renamed file, or one the graph never saw
    // (css, html, json, anything outside src, test and scripts).
    if (!graph.imports.has(file)) return { kind: "full" };
    changed.push(file);
  }

  if (docsOnly) return { kind: "typecheck" };
  if (testsReachUnresolved(graph)) return { kind: "full" };

  const affected = closureOf(changed, graph);
  const unit = new Set<string>([...affected].filter(isTest));
  if (sourceChanged) for (const guard of guardTests(graph)) unit.add(guard);

  if (sourceChanged) browser.push(...spec.browsers);
  else for (const file of affected) if (spec.browsers.includes(file)) browser.push(file);

  return {
    kind: "selected",
    unit: uniq(unit),
    browser: uniq(browser),
    gates: sourceChanged ? ["heap", "size"] : [],
  };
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
    .filter((line) => line.length > 0 && !line.startsWith("node_modules/") && line !== "node_modules");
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
