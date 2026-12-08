/**
 * Select and run the unit tests that cover a change.
 *
 *   bun run test:affected [base]     # default base origin/main
 *   bun run test:affected --list
 *
 * Selection uses the reverse import graph:
 *
 * - Shared source (core, rendering, utils, events, types, constants, index,
 *   internals, styles, frameworks), any non-TypeScript file under src/, a
 *   renamed or deleted file, and any import the graph cannot resolve run the
 *   full suite.
 * - A change inside a plugin folder selects every test that imports a changed
 *   file directly or transitively, plus tests that can read source outside
 *   the import graph or start subprocesses.
 * - Any change under src/ lists every browser script: a subset cannot be
 *   proven, and a plugin can build on another (table on grid).
 * - A docs-only change typechecks.
 *
 * Only unit tests run here; browser scripts and the size and heap gates are
 * printed. CI is unchanged and runs the full gate.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative } from "node:path";
import ts from "typescript";
import map from "./test-map.json";

export interface TestMap {
  fullPrefixes: string[];
  fullFiles: string[];
  docPrefixes: string[];
  docSuffixes: string[];
  /** The scripts/*-browser.mjs files of the package.json test:browser script. */
  browsers: string[];
}

/** Import graph and command entry points. Paths are repo-relative. */
export interface Graph {
  /** file to the repo-relative files it imports, resolved */
  imports: Map<string, string[]>;
  /** files with an import that could not be resolved to a file */
  unresolved: string[];
  /** files that read src through the filesystem, a glob or the compiler, or start a subprocess */
  readsSrc: Set<string>;
  /** Files run by package scripts or workflows, except the dedicated browser lane. */
  entries: string[];
  /** Modules loaded before every test. */
  preloads: string[];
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

const SOURCE_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const isTypeScript = (file: string): boolean => /\.tsx?$/.test(file);
const isTest = (file: string): boolean => /[._](?:test|spec)\.(?:[cm]?[jt]s|[jt]sx)$/.test(file);

/** src/plugins/<name>/file — the only source that may select a subset. */
const pluginLeaf = (file: string): boolean => /^src\/plugins\/[^/]+\/.+/.test(file);

// ---------------------------------------------------------------- graph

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

function isLoader(expression: ts.Expression): boolean {
  if (ts.isIdentifier(expression)) return expression.text === "require";
  if (ts.isPropertyAccessExpression(expression)) {
    return expression.name.text === "require" ||
      (expression.name.text === "resolve" &&
        (ts.isMetaProperty(expression.expression) || expression.expression.getText() === "require"));
  }
  return expression.kind === ts.SyntaxKind.ImportKeyword;
}

/** Read module references from syntax, including type-only references. */
export function parseImports(raw: string, file = "module.ts"): ParsedImports {
  const source = ts.createSourceFile(file, raw, ts.ScriptTarget.Latest, true);
  const lines = raw.split("\n");
  const markedLines = new Set<number>();
  const specs: string[] = [];
  let dynamic = false;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier)) specs.push(node.moduleSpecifier.text);
    } else if (ts.isExternalModuleReference(node) && node.expression && ts.isStringLiteral(node.expression)) {
      specs.push(node.expression.text);
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) && ts.isStringLiteral(node.argument.literal)) {
      specs.push(node.argument.literal.text);
    } else if (ts.isCallExpression(node) && isLoader(node.expression)) {
      let target = node.arguments[0];
      while (target && ts.isParenthesizedExpression(target)) target = target.expression;
      if (target && ts.isStringLiteralLike(target)) {
        specs.push(target.text);
      } else {
        const { line } = source.getLineAndCharacterOfPosition(node.expression.getStart(source));
        if (lines[line - 1]?.trim() === `// ${BUILD_OUTPUT_MARKER}` && !markedLines.has(line)) markedLines.add(line);
        else dynamic = true;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { specs, dynamic };
}

const FS_API =
  /\b(?:readFileSync|readFile|readdirSync|readdir|statSync|existsSync|Bun\.file|Bun\.Glob|scanSync|globSync|glob|readConfigFile|createProgram)\b/;
const SRC_REF = /["'`/]src(?:["'`/]|$)/m;

// Even an aliased or destructured Bun API can read files or launch a process.
const RUNTIME_API = /\bBun\b|\$`/;
const GUARD_MODULE = /^(?:(?:node:)?(?:fs(?:\/promises)?|child_process|module)|bun|typescript|(?:fast-)?glob)$/;

/**
 * Reads src as data, not as an import, or starts a subprocess: a repo-level
 * guard when it is a test (or a helper a test imports).
 */
export const readsSrcTree = (text: string, specs = parseImports(text).specs): boolean => {
  // Comments are kept on purpose: over-detecting a guard is safe, missing one is not.
  return (
    (FS_API.test(text) && SRC_REF.test(text)) ||
    RUNTIME_API.test(text) ||
    specs.some((spec) => GUARD_MODULE.test(spec))
  );
};

export function buildGraph(root: string = ROOT, browsers: readonly string[] = typedMap.browsers): Graph {
  const imports = new Map<string, string[]>();
  const unresolved: string[] = [];
  const readsSrc = new Set<string>();
  const entries = commandEntries(root).filter((entry) => !browsers.includes(entry));
  const preloads = testPreloads(root);
  const readModule = (file: string): void => {
    if (imports.has(file)) return;
    if (!existsSync(join(root, file))) {
      unresolved.push(file);
      return;
    }
    const targets: string[] = [];
    imports.set(file, targets);
    if (!SOURCE_EXT.test(file)) {
      if (entries.includes(file)) unresolved.push(file);
      return;
    }

    const text = readFileSync(join(root, file), "utf8");
    const parsed = parseImports(text, file);
    let broken = parsed.dynamic;
    for (const spec of parsed.specs) {
      let resolved: string;
      try {
        resolved = Bun.resolveSync(spec, join(root, dirname(file)));
      } catch {
        broken = true;
        continue;
      }
      if (!isAbsolute(resolved)) continue;
      const target = relative(root, resolved);
      if (target.startsWith("../") || target.startsWith("node_modules/")) continue;
      if (target.startsWith("dist/")) readsSrc.add(file);
      else targets.push(target);
    }
    if (broken) unresolved.push(file);
    if (readsSrcTree(text, parsed.specs)) readsSrc.add(file);
    for (const target of targets) readModule(target);
  };
  const walk = (dir: string): void => {
    for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
      const rel = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith(".") && !["node_modules", "dist", "coverage"].includes(entry.name)) walk(rel);
      } else if (isTest(rel) || (SOURCE_EXT.test(rel) && /^(?:src|test|scripts)\//.test(rel))) {
        readModule(rel);
      }
    }
  };
  walk("");
  for (const file of [...entries, ...preloads, ...browsers]) readModule(file);
  return { imports, unresolved: uniq(unresolved), readsSrc, entries, preloads };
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
 * Tests that read files or invoke subprocesses, either directly or through
 * a helper that they import.
 */
export function guardTests(graph: Graph): string[] {
  if (graph.readsSrc.size === 0) return [];
  const guards = closureOf([...graph.readsSrc], graph);
  return uniq([...guards].filter(isTest));
}

// Match literal file arguments, including quoted paths and option values.
const COMMAND_WORD = /"([^"\n]*)"|'([^'\n]*)'|([^\s"';&|<>=]+)/g;
const COMMAND_FILE = /^[\w ./-]+\.(?:[cm]?[jt]s|[jt]sx|sh|py)$/;

function workflowCommands(workflow: unknown): string[] {
  if (!workflow || typeof workflow !== "object") return [];
  return Object.entries(workflow).flatMap(([key, value]) =>
    key === "run" && typeof value === "string" ? [value] : workflowCommands(value)
  );
}

function commandEntries(root: string): string[] {
  const packagePath = join(root, "package.json");
  const pkg = existsSync(packagePath)
    ? JSON.parse(readFileSync(packagePath, "utf8")) as { scripts?: Record<string, string> }
    : {};
  const commands = Object.values(pkg.scripts ?? {});
  const workflows = join(root, ".github/workflows");
  if (existsSync(workflows)) {
    for (const file of readdirSync(workflows)) {
      if (!/\.ya?ml$/.test(file)) continue;
      const workflow = Bun.YAML.parse(readFileSync(join(workflows, file), "utf8"));
      commands.push(...workflowCommands(workflow));
    }
  }
  const files: string[] = [];
  for (const command of commands) {
    for (const [, doubleQuoted, singleQuoted, word] of command.matchAll(COMMAND_WORD)) {
      const file = (doubleQuoted ?? singleQuoted ?? word) ?? "";
      if (!COMMAND_FILE.test(file)) continue;
      const rel = normalize(file);
      if (!isAbsolute(rel) && !rel.startsWith("../")) files.push(rel);
    }
  }
  return uniq(files);
}

function testPreloads(root: string): string[] {
  const path = join(root, "bunfig.toml");
  if (!existsSync(path)) return [];
  const config = Bun.TOML.parse(readFileSync(path, "utf8")) as { preload?: string[]; test?: { preload?: string[] } };
  return uniq([...(config.preload ?? []), ...(config.test?.preload ?? [])].map((file) => normalize(file)));
}

/** True when a test, preload or command reaches a file the graph cannot account for. */
export function testsReachUnresolved(graph: Graph): boolean {
  if (graph.unresolved.length === 0) return false;
  const broken = new Set(graph.unresolved);
  const seen = new Set<string>();
  const queue: string[] = [...graph.imports.keys()].filter(isTest);
  queue.push(...graph.entries, ...graph.preloads);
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
    // Not in the graph: a deleted, renamed or otherwise untracked file.
    if (!graph.imports.has(file)) return { kind: "full" };
    changed.push(file);
  }

  if (docsOnly) return { kind: "typecheck" };
  if (testsReachUnresolved(graph)) return { kind: "full" };

  const affected = closureOf(changed, graph);
  if (graph.preloads.some((file) => affected.has(file))) return { kind: "full" };
  const unit = new Set<string>([...affected].filter(isTest));
  for (const guard of guardTests(graph)) unit.add(guard);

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
