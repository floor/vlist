/**
 * vlist — Plugin Size Measurement + Tree-Shaking Verification
 * Builds each plugin combination with tree-shaking and reports gzipped sizes.
 * Also verifies that unused plugins are actually excluded from the bundle.
 *
 * A scenario that fails to compile fails the command. Every measured size the
 * README publishes has a gzip budget, so a plugin that doubles cannot pass CI
 * just because the table still printed.
 *
 * Usage:
 *   bun run scripts/size.ts
 */

import { gzipSync } from "bun";
import { brotliCompressSync } from "zlib";
import { mkdtempSync, rmSync } from "fs";
import { resolve } from "path";
import { lazyDriver } from "./lazy-driver";

const root = resolve(import.meta.dir, "..");
const entry = `${root}/src/index.ts`;

// ── All v2 plugin names ───────────────────────────────────────────

const ALL_PLUGINS = [
  "a11y", "selection", "data", "scrollbar", "sortable",
  "groups", "page", "snapshots", "transition",
  "autosize", "grid", "table", "columnPin", "columnReorder", "rowAttributes", "cellAttributes", "masonry", "tree", "search",
] as const;

type PluginName = (typeof ALL_PLUGINS)[number];

// ── Known cross-plugin dependencies ──────────────────────────────
//
// Some plugins legitimately import code from other modules.
// These markers may appear in the bundle even when the dependency
// plugin wasn't explicitly imported by the consumer.

const KNOWN_DEPS: Partial<Record<PluginName, readonly PluginName[]>> = {
  // selection does a dynamic getMethod("getGroupLayout") lookup — string only, no import
  // It also subscribes to data's load:end event to claim its placeholder ids
  // for every loaded item — the event name is a string, no import either.
  selection: ["groups", "data"],
  // transition does a dynamic hooks.get("getGroupLayout") lookup to clamp DOM
  // focus in layout space (headers included) — string only, no import.
  transition: ["groups"],
  // groups does dynamic getMethod lookups for grid/masonry — string only, no import
  groups: ["grid", "masonry"],
};

// ── Unique string markers per plugin ─────────────────────────────
//
// String literals that survive minification: CSS class fragments,
// registered method names, event names, addEventListener targets.

const PLUGIN_MARKERS: Record<PluginName, readonly string[]> = {
  a11y:       ['"a11y"'],
  grid:       ["-grid-item", "getGridLayout", "updateGrid"],
  selection:  ["selectAll", "clearSelection"],
  scrollbar:  ["-scrollbar__thumb"],
  page:       ["scrollPadding"],
  snapshots:  ["getScrollSnapshot", "restoreScroll"],
  transition: ["remove:end", "insert:end"],
  autosize:   ["getMeasuredCount", "setMeasuredSize"],
  table:      ["--table", "column:resize", "column:sort"],
  columnPin:  ["column:pin", "--pin-left", "setColumnPin"],
  columnReorder: ["column:reorder", "--col-reordering", "moveColumn"],
  rowAttributes: ['"rowAttributes"'],
  cellAttributes: ['"cellAttributes"'],
  groups:     ["--grouped", "getGroupLayout"],
  data:       ["load:start", "load:end"],
  masonry:    ["--masonry", "getMasonryLayout", "updateMasonry"],
  sortable:   ["sort:start", "sort:end", "--sorting"],
  tree:       ["--tree", "tree-node", "treeitem"],
  search:     ["-search-match", "search:change", "openSearch"],
};

// ── Scenarios ─────────────────────────────────────────────────────

export const SCENARIO_DEFS = [
  { name: "Base (createVList)", imports: ["createVList"] },
  { name: "synthetic", imports: ["createVList"] },
  { name: "synthetic + carousel", imports: ["createVList", "carousel"] },
  { name: "synthetic + sortable", imports: ["createVList", "sortable"] },
  { name: "createStats", imports: ["createVList", "createStats"] },
  { name: "synthetic + createStats", imports: ["createVList", "createStats"] },
  { name: "native", imports: ["createVList"] },
  { name: "a11y",              imports: ["createVList", "a11y"] },
  { name: "selection",         imports: ["createVList", "selection"] },
  { name: "data",              imports: ["createVList", "data"] },
  { name: "scrollbar",         imports: ["createVList", "scrollbar"] },
  { name: "sortable",          imports: ["createVList", "sortable"] },
  { name: "groups",            imports: ["createVList", "groups"] },
  { name: "page",              imports: ["createVList", "page"] },
  { name: "snapshots",         imports: ["createVList", "snapshots"] },
  { name: "transition",        imports: ["createVList", "transition"] },
  { name: "autosize",          imports: ["createVList", "autosize"] },
  { name: "grid",              imports: ["createVList", "grid"] },
  { name: "table",             imports: ["createVList", "table"] },
  { name: "table + columnPin", imports: ["createVList", "table", "columnPin"] },
  { name: "table + columnReorder", imports: ["createVList", "table", "columnReorder"] },
  { name: "table + rowAttributes", imports: ["createVList", "table", "rowAttributes"] },
  { name: "table + cellAttributes", imports: ["createVList", "table", "cellAttributes"] },
  { name: "masonry",           imports: ["createVList", "masonry"] },
  { name: "tree",              imports: ["createVList", "tree"] },
  { name: "search",            imports: ["createVList", "search"] },
  { name: "carousel",          imports: ["createVList", "carousel"] },
  // Framework entries (#328): the hook alone, the framework external.
  { name: "vue",               imports: ["useVList"] },
  { name: "svelte",            imports: ["vlist"] },
  { name: "svelte-attach",     imports: ["vlistAttachment"] },
  { name: "solid",             imports: ["createVList"] },
  { name: "react",             imports: ["useVList"] },
  { name: "react + grid",      imports: ["useVList", "grid"] },
] as const;

/** Framework scenarios import their first name from the entry, the rest from vlist. */
const FRAMEWORK_SCENARIO = /^(vue|svelte-attach|svelte|solid|react)\b/;
/** Optional peer dependencies: an app has them, the bundle does not. */
const FRAMEWORKS = ["react", "react-dom", "vue", "svelte", "svelte/attachments", "solid-js"];

export type ScenarioName = (typeof SCENARIO_DEFS)[number]["name"];

interface Scenario {
  name: ScenarioName;
  imports: readonly string[];
  mustNotContain: readonly PluginName[];
}

const excluded = (imported: readonly string[]): readonly PluginName[] => {
  const allowed = new Set<string>(imported);

  for (const name of imported) {
    const deps = KNOWN_DEPS[name as PluginName];
    if (deps) for (const dep of deps) allowed.add(dep);
  }

  return ALL_PLUGINS.filter((p) => !allowed.has(p));
};

const scenarios: Scenario[] = SCENARIO_DEFS.map((s) => ({
  name: s.name,
  imports: s.imports,
  mustNotContain: excluded(s.imports),
}));

// ── Byte budget ───────────────────────────────────────────────────
//
// The README publishes a gzipped size for every row this script measures.
// Only the 9.9 KB base target used to be enforced, so 22 of 23 sizes could
// double and CI would still pass. Ceilings are a measured run's 0.1 KB
// column plus 0.4 KB of slack — the same margin the 9.9 KB target had over
// the advertised 9.5 KB base. Base and native keep a fixed target; it moved
// from 9.9 kB to 10.0 kB on 2026-09-25 and to 10.3 kB on 2026-09-27 (see below).

/** Tenth-of-a-KB ceiling, matching how the README quotes sizes. */
// Budgets are fixed numbers. A budget catches a regression; it is not a
// rounding. When a scenario goes over, the change that grew it is trimmed, or
// the budget moves by the repo's own rule: a measured overrun moves the pin to
// measured + 1%, the next step, recorded in the pull request — never raised
// quietly. The routine headroom rule of
// 2026-09-18 — re-measure each budget, round up to the next 0.1 kB — is
// retired (2026-10-18): a number moves on a recorded decision, not on a
// re-measure. The sizes quoted in the README come from `bun run size`, never
// from this table.
//
// The base and native entries are a promise, pinned by
// test/scripts/size.test.ts; raising either is a product decision, not a
// chore. It was 9.9 kB until 2026-09-25: the 3.x fix cycle grew the core past
// it while the gate was dark behind a failing typecheck (#287 alone cost 43
// bytes), and 10.0 kB was chosen over trimming merged fixes. 10.0 kB
// leaves the base 40 bytes of room, so the next core growth is a decision
// again, on purpose. 10.3 kB since 2026-09-27: `scroll.mode` (RFC-015, #319)
// hands a list past the browser's size limit to synthetic input by itself,
// loading the driver only then. It costs the core 301 bytes, after a trim pass
// from 405; it was chosen over keeping the handoff opt-in. 10.59 kB since
// 2026-10-20: `remeasureItem` (#347) adds a core API every bundle includes,
// +189 to +248 bytes per scenario (the +177 to +236 logged on the pull request
// was final-minus-stub: its before-table was measured at the RED commit, which
// already held the stub), so every pin in this table moved by the
// repo's own rule — measured + 1%, ceiled, the smallest kb-macro value at or
// above it — in one recorded step, measured by CI on the pull request. Every
// other budget in the table was set by the retired rule; each moves by the
// repo's own rule now.
export const kb = (n: number): number => Math.floor(n * 1024);

export const BUDGET_BYTES: Record<ScenarioName, number> = {
  "Base (createVList)": kb(10.59),
  synthetic: kb(13.22),
  // The carousel's own input engine (drag, throw, wheel landing): measured
  // 21572 B gzipped. +1% is 21787.72, so the pin is the smallest kb() value at
  // or above it. Loading the input half on demand is planned.
  "synthetic + carousel": kb(21.278),
  "synthetic + sortable": kb(16.86),
  createStats: kb(10.83),
  "synthetic + createStats": kb(13.46),
  native: kb(10.59),
  // #339: owner-only focus recovery, including engines without removal focusout.
  // #380: the groups index-space translators. Measured 12446 bytes gzipped,
  // 56 over the 12.1 kB ceiling; a one-time exception to 12.2 kB (12492) was
  // made on 2026-10-18 instead of trimming the fix's machinery.
  // A budget moves by the repo's own rule: a measured overrun moves the pin to
  // measured + 1%, recorded in the pull request.
  // #590: isDisabled keeps disabled items out of selection and focus. Measured
  // 13001 B gzipped; ceil(13001 * 1.01) = 13132, so the pin moves from
  // kb(12.641) (12944) to kb(12.825) (13132) per owner approval ("say yes";
  // standing rule 2026-11-19 "do not block because of the budget. just raise").
  a11y: kb(12.825),
  // #590: isDisabled keeps disabled items out of selection and focus. Measured
  // 14788 B gzipped; ceil(14788 * 1.01) = 14936, so the pin moves from
  // kb(14.231) (14572) to kb(14.586) (14936) per owner approval ("say yes";
  // standing rule 2026-11-19 "do not block because of the budget. just raise").
  selection: kb(14.586),
  data: kb(15.45),
  // Keeping a held thumb at the end while rows are measured: measured
  // 13922 B gzipped. +1% is 14061.22, so the pin is 14062.
  scrollbar: kb(13.733),
  sortable: kb(14.26),
  // #550 core inset: measured 16549 B gzipped. +1% is 16714.49, so the pin is
  // the smallest kb() value at or above it. #550 core inset.
  groups: kb(16.324),
  // #550 core inset: measured 11824 B gzipped. +1% is 11942.24, so the pin is
  // the smallest kb() value at or above it. #550 core inset.
  page: kb(11.664),
  snapshots: kb(11.75),
  // #588: captureFocus preserves virtual (_getFocusedId) and shadow-aware DOM
  // focus on item removal without stealing focus in finalize(); it also reads
  // _getIndexById/_getTotal (data() rows live in dataManager) and clamps DOM
  // focus by the groups layout total. Measured 13128 B gzipped (unchanged
  // after #586/#587 merged); +1% is 13259.28, so the pin moves from main's
  // kb(12.61) (12912) to kb(12.95) (13260).
  transition: kb(12.95),
  // #550 core inset: measured 12814 B gzipped. +1% is 12942.14, so the pin is
  // the smallest kb() value at or above it. #550 core inset.
  autosize: kb(12.64),
  // #550 core inset: measured 13571 B gzipped. +1% is 13706.71, so the pin is
  // the smallest kb() value at or above it. #550 core inset.
  grid: kb(13.386),
  // #577: measured 17235 B gzipped. The header follows a sideways scroll, and
  // the range sync plus the fallback listener cover engines without
  // timeline-scope. +1% is 17407.35, so the pin is 17407.
  // kb(16.9990234375) is that cap.
  table: kb(16.9990234375),
  // #577: measured 19179 B gzipped. Pinned header cells use that same offset.
  // +1% is 19370.79, so the pin is 19370.
  "table + columnPin": kb(18.916015625),
  // #577: measured 19527 B gzipped. +1% is 19722.27, so the pin is 19722.
  "table + columnReorder": kb(19.259765625),
  // Measured 17674 gzipped on this branch. +1% is 17850.74, so the pin is the
  // smallest kb() value at or above it: kb(17.44) = 17858.
  "table + rowAttributes": kb(17.44),
  // #577: measured 17956 B gzipped. +1% is 18135.56, so the pin is 18135.
  "table + cellAttributes": kb(17.7099609375),
  masonry: kb(15.08),
  tree: kb(15.94),
  // #550 core inset: measured 14636 B gzipped. +1% is 14782.36, so the pin is
  // the smallest kb() value at or above it. #550 core inset.
  search: kb(14.437),
  // The carousel's own input engine: measured 19523 B gzipped. +1% is
  // 19718.23, so the pin is the smallest kb() value at or above it. Loading
  // the input half on demand is planned.
  carousel: kb(19.257),
  vue: kb(10.77),
  svelte: kb(10.67),
  // #573 Svelte 5 attachment entry: measured 10824 B gzipped. +1% is 10932.24,
  // so the pin is the smallest kb() value at or above it.
  "svelte-attach": kb(10.677),
  solid: kb(10.73),
  react: kb(10.78),
  // #550 core inset: measured 13763 B gzipped. +1% is 13900.63, so the pin is
  // the smallest kb() value at or above it. #550 core inset.
  "react + grid": kb(13.576),
};

export interface SizeGateInput {
  readonly buildFailures: readonly string[];
  readonly treeShakeFailures: readonly unknown[];
  readonly overBudget: readonly string[];
}

/** The command fails if any scenario failed to build, leaked, or grew past its budget. */
export const sizeGateFails = (input: SizeGateInput): boolean =>
  input.buildFailures.length > 0
  || input.treeShakeFailures.length > 0
  || input.overBudget.length > 0;

export const missingMeasuredScenarios = (
  measuredNames: readonly string[],
): readonly ScenarioName[] => {
  const measured = new Set(measuredNames);
  return SCENARIO_DEFS.map((s) => s.name).filter((name) => !measured.has(name));
};

// ── Build & measure ───────────────────────────────────────────────

interface Result {
  name: ScenarioName;
  /** Exact bytes, kept because the README quotes them and the budget gates on them. */
  minBytes: number;
  gzBytes: number;
  /** Reported beside gzip; budgets gate on gzip. */
  brBytes: number;
  minKB: number;
  gzKB: number;
  deltaKB: number;
}

interface TreeShakeFailure {
  scenario: string;
  leaked: string;
  marker: string;
}

const main = async (): Promise<void> => {
  const scratch = mkdtempSync("/tmp/vlist-size-");
  const results: Result[] = [];
  const treeShakeFailures: TreeShakeFailure[] = [];
  const buildFailures: ScenarioName[] = [];

  for (const scenario of scenarios) {
    const imports = scenario.imports.join(", ");
    const framework = FRAMEWORK_SCENARIO.exec(scenario.name)?.[1];
    const code = framework
      ? `import { ${scenario.imports[0]} } from "${root}/src/${framework}.ts";${scenario.imports.length > 1 ? ` import { ${scenario.imports.slice(1).join(", ")} } from "${entry}";` : ""} globalThis._v = [${imports}];`
      : scenario.name.startsWith("synthetic +")
      ? `import { createVList } from "${root}/src/synthetic.ts"; import { ${scenario.imports.slice(1).join(", ")} } from "${entry}"; globalThis._v = [${imports}];`
      : `import { ${imports} } from "${["native", "synthetic"].includes(scenario.name) ? `${root}/src/${scenario.name}.ts` : entry}"; globalThis._v = [${imports}];`;
    const tmpFile = `${scratch}/${scenario.name.replace(/[^a-zA-Z0-9]/g, "_")}.ts`;

    await Bun.write(tmpFile, code);

    const build = await Bun.build({
      entrypoints: [tmpFile],
      minify: true,
      target: "browser",
      format: "esm",
      plugins: [lazyDriver],
      external: FRAMEWORKS,
      define: {
        "process.env.NODE_ENV": '"production"',
      },
    });

    if (!build.success) {
      console.error(`  ✗ ${scenario.name} — build failed`);
      for (const log of build.logs) console.error("   ", log);
      buildFailures.push(scenario.name);
      continue;
    }

    const output = await build.outputs[0]!.arrayBuffer();
    const minBytes = output.byteLength;
    const gzBytes = gzipSync(new Uint8Array(output)).byteLength;
    const brBytes = brotliCompressSync(new Uint8Array(output)).byteLength;

    results.push({
      name: scenario.name,
      minBytes,
      gzBytes,
      brBytes,
      minKB: minBytes / 1024,
      gzKB: gzBytes / 1024,
      deltaKB: 0,
    });

    const syntheticMarker = "pan-x pinch-zoom";
    if (new TextDecoder().decode(output).includes(syntheticMarker) !== (scenario.name.startsWith("synthetic"))) {
      treeShakeFailures.push({ scenario: scenario.name, leaked: "synthetic", marker: syntheticMarker });
    }

    // The carousel's own engine belongs exclusively to the carousel plugin.
    // Its touch-action write distinguishes it from the synthetic driver's.
    const engineMarker = "pinch-zoom pan-";
    if (new TextDecoder().decode(output).includes(engineMarker) !== (scenario.imports.includes("carousel"))) {
      treeShakeFailures.push({ scenario: scenario.name, leaked: "carousel engine", marker: engineMarker });
    }

    // ── Tree-shaking verification ─────────────────────────────────

    if (scenario.mustNotContain.length > 0) {
      const bundleText = new TextDecoder().decode(output);

      for (const pluginName of scenario.mustNotContain) {
        const markers = PLUGIN_MARKERS[pluginName];

        for (const marker of markers) {
          if (bundleText.includes(marker)) {
            treeShakeFailures.push({
              scenario: scenario.name,
              leaked: pluginName,
              marker,
            });
            break;
          }
        }
      }
    }
  }

  // ── Compute deltas ────────────────────────────────────────────────

  const baseGz = results[0]?.gzKB ?? 0;

  for (const r of results) {
    r.deltaKB = r.gzKB - baseGz;
  }

  // ── Output: Size table ────────────────────────────────────────────

  const COL_NAME = 22;
  const COL_MIN = 10;
  const COL_GZ = 9;
  const COL_BR = 9;
  const COL_DELTA = 12;
  const LINE_W = COL_NAME + COL_MIN + COL_GZ + COL_DELTA + 4 + COL_BR + 2;

  const pad = (s: string, n: number) => s.padStart(n);
  const sep = "─".repeat(LINE_W);

  console.log("");
  console.log("  vlist — Plugin Sizes");
  console.log("");
  console.log(`  ${"Plugin".padEnd(COL_NAME)}  ${"Minified".padStart(COL_MIN)}  ${"Gzipped".padStart(COL_GZ)}  ${"Brotli".padStart(COL_BR)}  ${"Delta".padStart(COL_DELTA)}`);
  console.log(`  ${sep}`);

  for (const r of results) {
    const min = `${r.minKB.toFixed(1)} KB`;
    const gz = `${r.gzKB.toFixed(1)} KB`;
    const br = `${(r.brBytes / 1024).toFixed(1)} KB`;
    const delta = r.name.startsWith("Base") ? "" : `${r.deltaKB >= 0 ? "+" : ""}${r.deltaKB.toFixed(1)} KB`;

    console.log(
      `  ${r.name.padEnd(COL_NAME)}  ${pad(min, COL_MIN)}  ${pad(gz, COL_GZ)}  ${pad(br, COL_BR)}  ${pad(delta, COL_DELTA)}`,
    );
  }

  console.log(`  ${sep}`);

  console.log("");

  if (buildFailures.length > 0) {
    console.log(`  ✗ Build: ${buildFailures.length} scenario(s) failed to compile`);
    for (const name of buildFailures) {
      console.log(`    ${name}`);
    }
    console.log("");
  }

  // ── Output: Tree-shaking results ──────────────────────────────────

  if (treeShakeFailures.length === 0) {
    const checked = results.length;
    if (checked === scenarios.length) {
      console.log(`  ✓ Tree-shaking: all ${scenarios.length} scenarios clean — unused plugins excluded`);
    } else {
      console.log(`  ✓ Tree-shaking: ${checked} measured scenario(s) clean`);
    }
  } else {
    console.log(`  ✗ Tree-shaking: ${treeShakeFailures.length} leak(s) detected`);
    console.log("");
    for (const f of treeShakeFailures) {
      console.log(`    ${f.scenario}: leaked ${f.leaked} (marker: "${f.marker}")`);
    }
  }

  console.log("");

  const overBudget: string[] = [];

  for (const scenario of scenarios) {
    const budget = BUDGET_BYTES[scenario.name];
    const r = results.find((x) => x.name === scenario.name);
    if (!r) {
      console.log(`  ✗ ${scenario.name}: not measured (build failed)`);
      continue;
    }
    const over = r.gzBytes > budget;
    if (over) overBudget.push(r.name);
    console.log(
      `  ${over ? "✗" : "✓"} ${r.name}: ${r.gzBytes} bytes gzipped (budget ${budget})`,
    );
  }

  console.log("");

  rmSync(scratch, { recursive: true, force: true });

  // A failed scenario that was logged and skipped still fails the command.
  // Checking measured names as well covers a dropped result that never made
  // it into buildFailures — the original bug, where Base vanishing also
  // silenced the only budget.
  for (const name of missingMeasuredScenarios(results.map((r) => r.name))) {
    if (!buildFailures.includes(name)) buildFailures.push(name);
  }

  // ── Exit code ─────────────────────────────────────────────────────

  if (sizeGateFails({ buildFailures, treeShakeFailures, overBudget })) {
    process.exit(1);
  }
};

if (import.meta.main) {
  await main();
}
