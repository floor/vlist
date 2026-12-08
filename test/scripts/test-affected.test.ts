import { describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  BUILD_OUTPUT_MARKER,
  testsReachUnresolved,
  buildGraph,
  closureOf,
  formatSelection,
  guardTests,
  parseImports,
  pathsFromDiffStatus,
  readsSrcTree,
  selectAffected,
  type Graph,
  type Selection,
  type TestMap,
} from "../../scripts/test-affected";

const map: TestMap = {
  fullPrefixes: ["src/core/", ".github/", "test/helpers/"],
  fullFiles: ["src/types.ts", "package.json", "bun.lock", "build.ts", "test/preload.ts"],
  docPrefixes: ["docs/"],
  docSuffixes: [".md"],
  browsers: ["scripts/a-browser.mjs", "scripts/b-browser.mjs"],
};

/** Synthetic graph: plugin b imports a; test t-a imports a; t-b imports b; t-x imports t-helper. */
const graph = (extra: Partial<Graph> = {}): Graph => ({
  imports: new Map<string, string[]>([
    ["src/plugins/a/plugin.ts", []],
    ["src/plugins/a/util.ts", []],
    ["src/plugins/b/plugin.ts", ["src/plugins/a/plugin.ts"]],
    ["src/plugins/c/plugin.ts", []],
    ["src/plugins/d/plugin.ts", []],
    ["test/plugins/a/plugin.test.ts", ["src/plugins/a/plugin.ts"]],
    ["test/plugins/b/plugin.test.ts", ["src/plugins/b/plugin.ts"]],
    ["test/plugins/c/plugin.test.ts", ["src/plugins/c/plugin.ts"]],
    ["test/integration/guard.test.ts", []],
    ["test/integration/via-helper.test.ts", ["test/support/helper.ts"]],
    ["test/support/helper.ts", ["src/plugins/d/plugin.ts"]],
    ["scripts/a-browser.mjs", ["scripts/driver.mjs"]],
    ["scripts/b-browser.mjs", []],
    ["scripts/driver.mjs", []],
    ["scripts/other.ts", []],
  ]),
  unresolved: [],
  readsSrc: new Set<string>(["test/integration/guard.test.ts"]),
  entries: [],
  preloads: [],
  ...extra,
});

const selected = (
  files: string[],
  g: Graph = graph(),
  spec: TestMap = map,
): Extract<Selection, { kind: "selected" }> => {
  const result = selectAffected(files, spec, g);
  if (result.kind !== "selected") throw new Error(`expected a subset, got ${result.kind}`);
  return result;
};

describe("selectAffected over a fixed graph", () => {
  it("typechecks a docs-only change", () => {
    expect(selectAffected(["README.md", "docs/guide.md"], map, graph())).toEqual({ kind: "typecheck" });
  });

  it("selects the tests that import a changed file, directly and transitively", () => {
    const result = selected(["src/plugins/a/plugin.ts"]);
    expect(result.unit).toEqual([
      "test/integration/guard.test.ts",
      "test/plugins/a/plugin.test.ts",
      "test/plugins/b/plugin.test.ts",
    ]);
    expect(result.unit).not.toContain("test/plugins/c/plugin.test.ts");
  });

  it("follows a test helper that imports the changed source", () => {
    expect(selected(["src/plugins/d/plugin.ts"]).unit).toContain("test/integration/via-helper.test.ts");
  });

  it("lists every browser script for any plugin change, even one no script imports", () => {
    expect(selected(["src/plugins/c/plugin.ts"]).browser).toEqual(map.browsers.slice().sort());
  });

  it("runs the repo-level guards on any source change", () => {
    expect(selected(["src/plugins/c/plugin.ts"]).unit).toContain("test/integration/guard.test.ts");
  });

  it("keeps the heap and size gates with a source change", () => {
    expect(selected(["src/plugins/c/plugin.ts"]).gates).toEqual(["heap", "size"]);
  });

  it("selects a browser script and what imports its driver without listing the rest", () => {
    expect(selected(["scripts/driver.mjs"]).browser).toEqual(["scripts/a-browser.mjs"]);
    expect(selected(["scripts/b-browser.mjs"])).toEqual({
      kind: "selected",
      unit: ["test/integration/guard.test.ts"],
      browser: ["scripts/b-browser.mjs"],
      gates: [],
    });
  });

  it("runs a changed test", () => {
    expect(selected(["test/plugins/c/plugin.test.ts"]).unit).toEqual([
      "test/integration/guard.test.ts",
      "test/plugins/c/plugin.test.ts",
    ]);
  });

  it("runs nothing for an empty change", () => {
    expect(selectAffected([], map, graph())).toEqual({ kind: "selected", unit: [], browser: [], gates: [] });
  });

  it("runs the full suite for shared code", () => {
    for (const file of ["src/core/pipeline.ts", "src/types.ts", "package.json", ".github/workflows/ci.yml", "test/helpers/x.ts"]) {
      expect(selectAffected([file], map, graph())).toEqual({ kind: "full" });
    }
    expect(selectAffected(["src/types.ts", "src/plugins/c/plugin.ts"], map, graph())).toEqual({ kind: "full" });
  });

  it("runs the full suite for source outside a plugin folder", () => {
    for (const file of ["src/react.ts", "src/config.ts", "src/utils/padding.ts", "src/events/emitter.ts", "src/plugins/index.ts"]) {
      expect(selectAffected([file], map, graph())).toEqual({ kind: "full" });
    }
  });

  it("runs the full suite for a source file the graph never saw", () => {
    expect(selectAffected(["src/plugins/zzz/plugin.ts"], map, graph())).toEqual({ kind: "full" });
  });

  it("runs the full suite for non-TypeScript source and for markdown under src", () => {
    expect(selectAffected(["src/plugins/c/style.css"], map, graph())).toEqual({ kind: "full" });
    expect(selectAffected(["src/plugins/c/NOTES.md"], map, graph())).toEqual({ kind: "full" });
    expect(selectAffected(["src/future.md"], map, graph())).toEqual({ kind: "full" });
  });

  it("runs the full suite for a deleted or renamed file, counting the old path", () => {
    const status = "R100\tsrc/plugins/c/plugin.ts\tsrc/plugins/c/renamed.ts\nD\tsrc/plugins/gone/plugin.ts\n";
    const paths = pathsFromDiffStatus(status);
    expect(paths).toEqual(["src/plugins/c/plugin.ts", "src/plugins/c/renamed.ts", "src/plugins/gone/plugin.ts"]);
    expect(selectAffected(["src/plugins/gone/plugin.ts"], map, graph())).toEqual({ kind: "full" });
    expect(selectAffected(["src/plugins/c/old-name.ts", "src/plugins/c/plugin.ts"], map, graph())).toEqual({ kind: "full" });
    expect(selectAffected(["src/config.ts", "config-notes.md"], map, graph())).toEqual({ kind: "full" });
  });

  it("runs the full suite when any import cannot be resolved", () => {
    const broken = graph({ unresolved: ["test/plugins/c/plugin.test.ts"] });
    expect(selectAffected(["src/plugins/c/plugin.ts"], map, broken)).toEqual({ kind: "full" });
  });

  it("keeps a doc beside a plugin change from dropping the plugin tests", () => {
    expect(selected(["README.md", "src/plugins/a/plugin.ts"]).unit).toContain("test/plugins/a/plugin.test.ts");
  });
});

/** Writes a tiny repo (path to text) and returns its graph. */
const fixtureGraph = (files: Record<string, string>, browsers: readonly string[] = []): Graph => {
  const root = mkdtempSync(join(tmpdir(), "vlist-affected-"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), unmark(text));
  }
  return buildGraph(root, browsers);
};

const computed = ["await imp", "ort(moduleName);"].join("");

describe("a computed import in a script a test reaches", () => {
  const files = {
    "src/plugins/p/plugin.ts": "export const p = 1;\n",
    "scripts/helper.ts": `export const load = async (moduleName: string) => {\n  ${computed}\n};\n`,
    "test/plugins/p/helper.test.ts": 'import { load } from "@./../../../scripts/helper";\nvoid load;\n',
    "test/plugins/p/other.test.ts": "export {};\n",
  };

  it("is unresolved, so a plugin change runs the full suite (the reviewer's case)", () => {
    const graph = fixtureGraph(files);
    expect(graph.unresolved).toEqual(["scripts/helper.ts"]);
    expect(selectAffected(["src/plugins/p/plugin.ts"], map, graph)).toEqual({ kind: "full" });
  });

  it("stays a subset when the script is a listed browser script or marks build output", () => {
    const browser = fixtureGraph(
      { ...files, "scripts/helper.ts": "export {};\n", "scripts/x-browser.mjs": `${computed}\n` },
      ["scripts/x-browser.mjs"],
    );
    expect(testsReachUnresolved(browser)).toBe(false);
    const marked = fixtureGraph({ ...files, "scripts/helper.ts": `// ${BUILD_OUTPUT_MARKER}\n${computed}\n` });
    expect(marked.unresolved).toEqual([]);
  });

  it("falls back when a unit test imports a listed browser script with a computed import", () => {
    const graph = fixtureGraph({ ...files, "scripts/helper.ts": `${computed}\n` }, ["scripts/helper.ts"]);
    expect(selectAffected(["src/plugins/p/plugin.ts"], map, graph)).toEqual({ kind: "full" });
  });

  it("does not let a marker cover a second computed import in the same file (review probe)", () => {
    const helper = `// ${BUILD_OUTPUT_MARKER}\n${computed}\nexport const other = async (moduleName: string) => {\n  ${computed}\n};\n`;
    const graph = fixtureGraph({ ...files, "scripts/helper.ts": helper });
    expect(graph.unresolved).toEqual(["scripts/helper.ts"]);
    expect(selectAffected(["src/plugins/p/plugin.ts"], map, graph)).toEqual({ kind: "full" });
  });

  it("does not exempt a helper that is only named like a browser script (review probe)", () => {
    const graph = fixtureGraph(
      {
        ...files,
        "scripts/helper.ts": "export {};\n",
        "scripts/x-browser.mjs": "export {};\n",
        "scripts/load-browser.mjs": `export const load = async (moduleName) => {\n  ${computed}\n};\n`,
        "test/plugins/p/helper.test.ts": 'import { load } from "@./../../../scripts/load-browser.mjs";\nvoid load;\n',
      },
      ["scripts/x-browser.mjs"],
    );
    expect(graph.unresolved).toEqual(["scripts/load-browser.mjs"]);
    expect(selectAffected(["src/plugins/p/plugin.ts"], map, graph)).toEqual({ kind: "full" });
  });
});

describe("review probes at 57676e74", () => {
  const plugin = { "src/plugins/p/plugin.ts": "export const p = 1;\n", "test/plugins/p/other.test.ts": "export {};\n" };

  it("finds a computed import split across a line break", () => {
    const split = ["await imp", "ort\n(moduleName);"].join("");
    const graph = fixtureGraph({
      ...plugin,
      "scripts/helper.ts": `export const load = async (moduleName: string) => {\n  ${split}\n};\n`,
      "test/plugins/p/helper.test.ts": 'import { load } from "@./../../../scripts/helper";\nvoid load;\n',
    });
    expect(graph.unresolved).toEqual(["scripts/helper.ts"]);
    expect(selectAffected(["src/plugins/p/plugin.ts"], map, graph)).toEqual({ kind: "full" });
  });

  it("counts a package.json entry point that reaches an unresolved file", () => {
    const graph = fixtureGraph({
      ...plugin,
      "package.json": JSON.stringify({ scripts: { heap: "bun run scripts/heap.ts" } }),
      "scripts/heap.ts": 'import "@./loader";\n',
      "scripts/loader.ts": `export const load = async (moduleName: string) => {\n  ${computed}\n};\n`,
    });
    expect(graph.entries).toEqual(["scripts/heap.ts"]);
    expect(testsReachUnresolved(graph)).toBe(true);
    expect(selectAffected(["src/plugins/p/plugin.ts"], map, graph)).toEqual({ kind: "full" });
  });

  it("makes a test that starts a subprocess a guard on any src change", () => {
    const spawnTest = ["import { spawnSync } from \"node:child", "_process\";\nvoid spawnSync;\n"].join("");
    const graph = fixtureGraph({ ...plugin, "scripts/noop.ts": "export {};\n", "test/scripts/heap.test.ts": spawnTest });
    const result = selectAffected(["src/plugins/p/plugin.ts"], map, graph);
    if (result.kind !== "selected") throw new Error(`expected a subset, got ${result.kind}`);
    expect(result.unit).toContain("test/scripts/heap.test.ts");
  });
});

describe("closureOf", () => {
  it("is transitive and includes the changed file", () => {
    const closure = closureOf(["src/plugins/a/plugin.ts"], graph());
    expect(closure.has("src/plugins/a/plugin.ts")).toBe(true);
    expect(closure.has("src/plugins/b/plugin.ts")).toBe(true);
    expect(closure.has("test/plugins/b/plugin.test.ts")).toBe(true);
    expect(closure.has("src/plugins/c/plugin.ts")).toBe(false);
  });
});

describe("valid dependency syntax and command roots", () => {
  const plugin = { "src/plugins/p/plugin.ts": "export const p = 1;\n" };
  const changed = Object.keys(plugin);

  it("selects a test whose static import has an inline comment", () => {
    const graph = fixtureGraph({
      ...plugin,
      "scripts/noop.ts": "export {};\n",
      "test/integration/commented.test.ts": 'import { p } from /* fixture source */ "@./../../src/plugins/p/plugin";\nvoid p;\n',
    });
    expect(selected(changed, graph).unit).toContain("test/integration/commented.test.ts");
  });

  it("keeps a test using destructured Bun.spawnSync as a source guard", () => {
    const graph = fixtureGraph({
      ...plugin,
      "scripts/check.ts": 'import "@./../src/plugins/p/plugin";\n',
      "test/integration/process.test.ts": 'const { spawnSync } = Bun;\nspawnSync(["bun", "scripts/check.ts"]);\n',
    });
    expect(selected(changed, graph).unit).toContain("test/integration/process.test.ts");
    expect(selected(["scripts/check.ts"], graph).unit).toContain("test/integration/process.test.ts");
  });

  it("follows dependencies of the package build command outside scripts", () => {
    const graph = fixtureGraph({
      ...plugin,
      "package.json": JSON.stringify({ scripts: { build: "bun run build.ts" } }),
      "build.ts": 'import "@./tools/loader";\n',
      "tools/loader.ts": `${computed}\n`,
      "scripts/noop.ts": "export {};\n",
      "test/integration/other.test.ts": "export {};\n",
    });
    expect(graph.entries).toContain("build.ts");
    expect(selectAffected(changed, map, graph)).toEqual({ kind: "full" });
  });

  it("follows a workflow-only script to an unresolved import", () => {
    const graph = fixtureGraph({
      ...plugin,
      ".github/workflows/ci.yml": 'jobs:\n  test:\n    steps:\n      - name: Example build.ts\n        run: bun "@./tools/check source.ts"\n',
      "tools/check source.ts": `${computed}\n`,
      "scripts/noop.ts": "export {};\n",
      "test/integration/other.test.ts": "export {};\n",
    });
    expect(graph.entries).toEqual(["tools/check source.ts"]);
    expect(selectAffected(changed, map, graph)).toEqual({ kind: "full" });
  });

  it("runs all tests when a plugin is imported by the configured test preload", () => {
    const graph = fixtureGraph({
      ...plugin,
      "bunfig.toml": '[test]\npreload = ["@./test/setup.ts"]\n',
      "test/setup.ts": 'import "@./../src/plugins/p/plugin";\n',
      "scripts/noop.ts": "export {};\n",
      "test/integration/other.test.ts": "export {};\n",
    });
    expect(selectAffected(changed, map, graph)).toEqual({ kind: "full" });
  });

  it("finds Bun tests outside test/ with a spec or test suffix", () => {
    const graph = fixtureGraph({
      ...plugin,
      "root_test.ts": 'import "@./src/plugins/p/plugin";\n',
      "tools/plugin.spec.mjs": 'import "@./../src/plugins/p/plugin";\n',
    });
    expect(selected(changed, graph).unit).toEqual(["root_test.ts", "tools/plugin.spec.mjs"]);
  });
});

// Fixtures name a relative import as "@./x" so this file does not import it;
// unmark() restores the real specifier before parsing.
const unmark = (text: string): string => text.split("@./").join("./");

describe("parseImports", () => {
  it("reads static, re-export, side-effect, dynamic and require forms", () => {
    const parsed = parseImports(unmark(`
      import { a } from "@./a";
      import type { B } from '@./b';
      export * from "@./c";
      export { d } from "@./d";
      import "@./e";
      const f = await import("@./f");
      const g = require("@./g");
      // import { z } from "@./commented";
    `));
    expect(parsed.specs.sort()).toEqual(["./a", "./b", "./c", "./d", "./e", "./f", "./g"]);
    expect(parsed.dynamic).toBe(false);
  });

  it("flags a computed import", () => {
    expect(parseImports(unmark(["await imp", "ort(path);"].join(""))).dynamic).toBe(true);
    expect(parseImports(unmark(["await imp", "ort(`@./x/${name}`);"].join(""))).dynamic).toBe(true);
  });

  it("looks at syntax instead of comment or string text", () => {
    const parsed = parseImports(unmark(`
      export { p } from /* explanation */ "@./plugin";
      const sample = 'import "@./missing"';
      const generated = \`import(name)\`;
      // import(name);
    `));
    expect(parsed).toEqual({ specs: ["./plugin"], dynamic: false });
  });
});

describe("readsSrcTree", () => {
  it("finds a filesystem read of src and ignores an import of it", () => {
    expect(readsSrcTree(`readdirSync(join(root, "src"))`)).toBe(true);
    expect(readsSrcTree(`readFileSync(resolve(root, "src/plugins/x.ts"), "utf8")`)).toBe(true);
    expect(readsSrcTree(`new Bun.Glob("src/**/*.ts")`)).toBe(true);
    expect(readsSrcTree(unmark(`import { x } from "@./src/x";`))).toBe(false);
    expect(readsSrcTree(`readFileSync("package.json")`)).toBe(false);
  });
});

describe("the real repository", () => {
  const real = buildGraph();
  const shippedMap = JSON.parse(readFileSync(resolve(import.meta.dir, "../../scripts/test-map.json"), "utf8")) as TestMap;

  it("has no unresolved import that a test reaches", () => {
    // tree-search-browser.mjs is a browser script outside test:browser: no test
    // or gate runs it, so its computed driver import cannot hide a dependency.
    expect(real.unresolved).toContain("scripts/tree-search-browser.mjs");
    expect(testsReachUnresolved(real)).toBe(false);
  });

  it("keeps the browser list equal to the test:browser script", () => {
    const pkg = JSON.parse(readFileSync(resolve(import.meta.dir, "../../package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };
    const fromScript = [...(pkg.scripts["test:browser"] ?? "").matchAll(/bun (scripts\/[\w-]+-browser\.mjs)/g)]
      .map((match) => match[1] ?? "")
      .sort();
    expect(shippedMap.browsers.slice().sort()).toEqual(fromScript);
    expect(fromScript.length).toBeGreaterThan(0);
  });

  it("finds the checks that read src from the files, not a list", () => {
    const guards = guardTests(real);
    expect(guards).toContain("test/integration/adapter-boundary.test.ts");
    expect(guards).toContain("test/scripts/shipped-exports.test.ts");
  });

  // Reviewer probes: each change below was once judged safe by a hand map while
  // a check the map left out would have failed.
  it("a grid-only change selects the table tests that build on grid and every browser script", () => {
    const result = selected(["src/plugins/grid/plugin.ts"], real, shippedMap);
    expect(result.unit).toContain("test/integration/table-a11y-focus.test.ts");
    expect(result.unit).toContain("test/integration/table-aria.test.ts");
    expect(result.browser).toContain("scripts/table-a11y-tab-stop-browser.mjs");
    expect(result.browser).toContain("scripts/synthetic-browser.mjs");
    expect(result.browser).toEqual(shippedMap.browsers.slice().sort());
  });

  it("a search re-export runs the shipped-exports check and the adapter boundary", () => {
    for (const file of ["src/plugins/search/index.ts", "src/plugins/search/plugin.ts"]) {
      const result = selected([file], real, shippedMap);
      expect(result.unit).toContain("test/scripts/shipped-exports.test.ts");
      expect(result.unit).toContain("test/integration/adapter-boundary.test.ts");
    }
  });

  it("the React entry, the shared emitter and core padding run the full suite with every browser script", () => {
    for (const file of ["src/react.ts", "src/events/emitter.ts", "src/core/pipeline.ts", "src/utils/padding.ts"]) {
      const result = selectAffected([file], shippedMap, real);
      expect(result).toEqual({ kind: "full" });
      const plan = formatSelection(result);
      expect(plan).toContain("scripts/scroll-mode-browser.mjs");
      expect(plan).toContain("scripts/table-header-browser.mjs");
    }
  });

  it("engine-coordinate access in a plugin runs the adapter-boundary check", () => {
    expect(selected(["src/plugins/selection/plugin.ts"], real, shippedMap).unit).toContain(
      "test/integration/adapter-boundary.test.ts",
    );
  });

  it("source markdown and a rename out of src run the full suite", () => {
    expect(selectAffected(["src/future.md"], shippedMap, real)).toEqual({ kind: "full" });
    expect(selectAffected(["src/config.ts", "config-notes.md"], shippedMap, real)).toEqual({ kind: "full" });
  });
});
