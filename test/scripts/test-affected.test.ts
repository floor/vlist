import { describe, expect, it } from "bun:test";
import { formatSelection, guardTests, pathsFromDiffStatus, selectAffected, type TestMap } from "../../scripts/test-affected";

const map: TestMap = {
  fullPrefixes: ["src/core/", ".github/", "test/helpers/"],
  fullFiles: ["src/types.ts", "package.json", "bun.lock", "build.ts", "test/preload.ts"],
  docPrefixes: ["docs/"],
  docSuffixes: [".md"],
  browsers: ["scripts/synthetic-browser.mjs", "scripts/autosize-identity-browser.mjs"],
  areas: [
    {
      prefix: "src/plugins/search/plugin.ts",
      unit: ["test/plugins/search/plugin.test.ts", "test/integration/search-navigate-selection.test.ts"],
      browser: ["scripts/autosize-identity-browser.mjs"],
      gates: ["size"],
    },
    {
      prefix: "src/plugins/search/",
      unit: ["test/plugins/search/plugin.test.ts"],
      browser: [],
      gates: ["size"],
    },
  ],
};

describe("selectAffected", () => {
  it("typechecks a docs-only change", () => {
    expect(selectAffected(["README.md", "docs/guide.md"], map)).toEqual({ kind: "typecheck" });
  });

  it("keeps the plugin tests when a doc changes beside the plugin", () => {
    expect(selectAffected(["README.md", "src/plugins/search/plugin.ts"], map, [])).toEqual({
      kind: "selected",
      unit: [
        "test/integration/search-navigate-selection.test.ts",
        "test/plugins/search/plugin.test.ts",
      ],
      browser: ["scripts/autosize-identity-browser.mjs"],
      gates: ["size"],
    });
  });

  it("uses the longest matching area", () => {
    expect(selectAffected(["src/plugins/search/match.ts"], map, []).kind).toBe("selected");
    const selected = selectAffected(["src/plugins/search/match.ts"], map, []);
    expect(selected).toEqual({
      kind: "selected",
      unit: ["test/plugins/search/plugin.test.ts"],
      browser: [],
      gates: ["size"],
    });
  });

  it("runs the full suite for shared code", () => {
    expect(selectAffected(["src/core/pipeline.ts"], map)).toEqual({ kind: "full" });
    expect(selectAffected(["src/types.ts", "src/plugins/search/plugin.ts"], map)).toEqual({ kind: "full" });
    expect(selectAffected(["package.json"], map)).toEqual({ kind: "full" });
    expect(selectAffected([".github/workflows/ci.yml"], map)).toEqual({ kind: "full" });
    expect(selectAffected(["test/helpers/factory.ts"], map)).toEqual({ kind: "full" });
  });

  it("runs the full suite for an unmapped source file", () => {
    expect(selectAffected(["src/not-in-the-map.ts"], map)).toEqual({ kind: "full" });
  });

  it("runs a changed test and prints a changed browser script", () => {
    expect(selectAffected(["test/plugins/grid/plugin.test.ts"], map)).toEqual({
      kind: "selected",
      unit: ["test/plugins/grid/plugin.test.ts"],
      browser: [],
      gates: [],
    });
    expect(selectAffected(["scripts/synthetic-browser.mjs"], map)).toEqual({
      kind: "selected",
      unit: [],
      browser: ["scripts/synthetic-browser.mjs"],
      gates: [],
    });
  });

  it("runs nothing for an empty change", () => {
    expect(selectAffected([], map)).toEqual({ kind: "selected", unit: [], browser: [], gates: [] });
  });

  it("uses the shipped map for the search plugin and for an unmapped file", () => {
    const selected = selectAffected(["src/plugins/search/plugin.ts"]);
    expect(selected.kind).toBe("selected");
    if (selected.kind !== "selected") return;
    expect(selected.unit).toContain("test/plugins/search/plugin.test.ts");
    expect(selected.browser).toContain("scripts/autosize-identity-browser.mjs");
    expect(selected.gates).toEqual(["size"]);
    expect(selectAffected(["src/does-not-exist.ts"])).toEqual({ kind: "full" });
  });

  it("discovers the checks that read src as a tree", () => {
    const guards = guardTests();
    expect(guards).toContain("test/integration/adapter-boundary.test.ts");
    expect(guards).toContain("test/scripts/shipped-exports.test.ts");
  });

  it("runs those checks for a plugin barrel", () => {
    const selected = selectAffected(["src/plugins/search/index.ts"]);
    expect(selected.kind).toBe("selected");
    if (selected.kind !== "selected") return;
    for (const guard of guardTests()) expect(selected.unit).toContain(guard);
  });

  it("runs the full suite for source that is not a plugin folder", () => {
    for (const file of [
      "src/react.ts",
      "src/vue.ts",
      "src/svelte.ts",
      "src/solid.ts",
      "src/native.ts",
      "src/synthetic.ts",
      "src/config.ts",
      "src/utils/padding.ts",
    ]) {
      expect(selectAffected([file])).toEqual({ kind: "full" });
    }
    const plan = formatSelection(selectAffected(["src/utils/padding.ts"]));
    expect(plan).toContain("scripts/scroll-mode-browser.mjs");
    expect(plan).toContain("scripts/table-header-browser.mjs");
  });

  it("runs the full suite for the shared emitter and lists every browser script", () => {
    expect(selectAffected(["src/events/emitter.ts"])).toEqual({ kind: "full" });
    expect(selectAffected(["src/events/index.ts"])).toEqual({ kind: "full" });
    expect(selectAffected(["src/core/pipeline.ts"])).toEqual({ kind: "full" });
    expect(selectAffected(["src/rendering/aria.ts"])).toEqual({ kind: "full" });
    const plan = formatSelection(selectAffected(["src/events/emitter.ts"]));
    expect(plan).toContain("scripts/scroll-mode-browser.mjs");
    expect(plan).toContain("scripts/table-header-browser.mjs");
  });

  it("runs the full suite for an unmapped source markdown file", () => {
    expect(selectAffected(["src/future.md"])).toEqual({ kind: "full" });
  });

  it("keeps the old path when source is renamed to markdown", () => {
    const status = "R100\tsrc/config.ts\tconfig-notes.md\nD\tsrc/plugins/search/plugin.ts\n";
    expect(pathsFromDiffStatus(status)).toEqual([
      "src/config.ts",
      "config-notes.md",
      "src/plugins/search/plugin.ts",
    ]);
    const renamed = selectAffected(["src/config.ts", "config-notes.md"]);
    expect(renamed).toEqual({ kind: "full" });
  });
});
