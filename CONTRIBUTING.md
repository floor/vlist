# Contributing to vlist

Outside issues and pull requests receive an [automated acknowledgement](.github/workflows/outside-intake.yml) before the team verifies the report on the base branch and shares its verdict in the thread.

Thanks for your interest in contributing to vlist! This guide will help you get started.

## Getting Started

### Prerequisites

- [Bun](https://bun.sh/) v1.0+
- Node.js 18+ (for editor tooling)

### Setup

```bash
# Clone the repository
git clone https://github.com/floor/vlist.git
cd vlist

# Install dependencies
bun install

# Run tests
bun test

# Type check
bun run typecheck

# Build the library
bun run build
```

Interactive examples and documentation are available at **[vlist.io](https://vlist.io)** (source: [github.com/floor/vlist.io](https://github.com/floor/vlist.io)).

## Project Structure

```
vlist/
├── src/
│   ├── index.ts              # Main entry — exports everything
│   ├── internals.ts          # Low-level exports for advanced users
│   ├── synthetic.ts          # vlist/synthetic entry (opt-in owned input)
│   ├── native.ts             # vlist/native — deprecated alias of the default entry
│   ├── config.ts             # vlist/config — the declarative layer the adapters use
│   ├── types.ts              # Public type definitions
│   ├── constants.ts          # Shared constants and defaults
│   ├── core/                 # Core engine + factory
│   │   ├── index.ts          #   Core entry
│   │   ├── create.ts         #   createVList() factory
│   │   ├── types.ts          #   PluginContext, VListPlugin, VList, CreateVListConfig
│   │   ├── pipeline.ts       #   2-phase render pipeline (calculate → commit)
│   │   ├── hooks.ts          #   Hook compilation (plugin hooks → linear arrays)
│   │   ├── state.ts          #   EngineState (TypedArray-based hot-path state)
│   │   ├── sizes.ts          #   Size cache (prefix sums, O(1) lookups)
│   │   ├── dom.ts            #   DOM structure creation (root, viewport, content)
│   │   ├── pool.ts           #   Element pool (DOM recycling)
│   │   ├── scroll.ts         #   Native scroll handler
│   │   ├── scroll-source.ts  #   Shared commit + smooth-scroll for both entries
│   │   ├── adapter.ts        #   External scroll source contract
│   │   └── velocity.ts       #   Scroll velocity tracking
│   ├── plugins/              # Composable plugins (opt-in via plugins array)
│   │   ├── a11y/             #   Keyboard navigation, focus and ARIA roles
│   │   ├── autosize/         #   Auto-measure items via ResizeObserver
│   │   ├── carousel/         #   Looping carousel with wrap
│   │   ├── data/             #   Async data adapter (infinite scroll)
│   │   ├── grid/             #   2D grid / card layout
│   │   ├── groups/           #   Sticky group headers
│   │   ├── masonry/          #   Pinterest-style layout
│   │   ├── page/             #   Document / window scrolling
│   │   ├── scrollbar/        #   Custom overlay scrollbar
│   │   ├── search/           #   In-list filtering
│   │   ├── selection/        #   Selection state management
│   │   ├── snapshots/        #   Scroll save/restore
│   │   ├── sortable/         #   Drag-and-drop reordering
│   │   ├── table/            #   Data table with columns + sorting
│   │   ├── transition/       #   FLIP-based enter/exit animations
│   │   └── tree/             #   Expandable tree nodes
│   ├── rendering/            # Renderer, ARIA and sort helpers
│   ├── utils/                # Padding, grid navigation, stats
│   ├── events/               # Event emitter
│   └── styles/               # CSS files
│       ├── vlist.css          #   Core styles
│       ├── vlist-table.css    #   Table plugin styles
│       ├── vlist-grid.css     #   Grid plugin styles
│       ├── vlist-masonry.css  #   Masonry plugin styles
│       ├── vlist-carousel.css #   Carousel plugin styles
│       ├── vlist-search.css   #   Search plugin styles
│       ├── vlist-tree.css     #   Tree plugin styles
│       └── vlist-extras.css   #   Optional variants
├── test/                     # Tests (mirrors src/ structure)
│   ├── helpers/              #   setupDOM, createPluginMockContext, timer utils
│   ├── core/                 #   Core engine tests
│   ├── plugins/              #   One folder per plugin
│   ├── integration/          #   Cross-plugin, memory and performance tests
│   ├── config/               #   vlist/config resolver tests
│   ├── types/                #   Type-level assertions
│   ├── rendering/
│   ├── events/
│   └── utils/
├── scripts/                  # Build & measurement scripts
├── build.ts                  # Build script
├── package.json
└── tsconfig.json
```

> **Note:** Sandbox examples and documentation live in the [vlist.io](https://github.com/floor/vlist.io) repository.

### Architecture

vlist uses a **factory + plugin architecture**. The core provides virtual scrolling essentials, and everything else is opt-in via composable plugins.

```
createVList(config, [       → VList instance
  grid(),                      (plugins composed at creation)
  selection(),
])
```

- **Core** (`src/core/`) — The `createVList()` factory creates the DOM structure, scroll handling, element pooling, and 2-phase render pipeline. Plugins are set up during creation and their hooks are compiled into linear arrays for zero-overhead iteration.
- **Plugins** (`src/plugins/`) — Self-contained capabilities that compose via `PluginContext` hooks. Each plugin receives the context in `setup()` and wires event handlers, DOM modifications, and public methods.
- **Events** (`src/events/`) — Typed event emitter.

#### Option, feature, or plugin

- **Option.** A small behaviour is an option of its plugin. Multi-sort is an option of `table()`. If it needs bytes beyond that plugin's budget, the size raise is the owner's call.
- **Feature.** A large optional capability of a plugin is a feature inside it, as in a future `features` list on `table()` (`table({ features: [...] })`) for a data-grid capability. Each feature is a tree-shaken function exported next to its plugin, so an app that does not import it pays nothing.
- **Plugin.** A new top-level plugin is only for a capability that stands on its own. `grid()`, `table()` and `search()` are plugins.

**Key patterns:**

- **EngineState** — TypedArray-based state singleton. All hot-path data (`visibleIndices`, `visibleOffsets`, `visibleSizes`, `visibleCount`, `scrollPosition`, `containerSize`) lives in typed arrays — zero allocation per frame.
- **2-Phase Pipeline** — Phase 1 (`onCalculate`) fills TypedArrays with visible range and positions. Phase 2 (`onCommit`) reads the buffers and updates DOM. Plugins hook into either phase.
- **`PluginContext`** — The context object passed to every plugin's `setup()`, grouped by capability: `ctx.dom`, `ctx.scroll`, `ctx.items`, `ctx.sizes`, `ctx.render`, `ctx.hooks` and `ctx.nav`, plus `config`, `emitter`, `template`, `pool` and `getState()` at the top level. Plugins register handlers through `ctx.hooks.onClick` / `onKeydown` / `onDestroy`, add public methods with `ctx.hooks.method`, and replace core functions through the `set*` members of the capability that owns them (`ctx.sizes.setConfig`, `ctx.render.setFn`, `ctx.items.setGetFn`). One owner per hook: a second plugin claiming the same one is how several 3.0 composition bugs began.
- **`VListPlugin`** — The interface every plugin implements: `name`, optional `priority` (lower runs first), optional `conflicts` array, `setup(ctx)`, optional `hooks` object (`onCalculate`, `onCommit`, `onAfterScroll`, `onIdle`, `onResize`), optional `destroy()`.

## Development Workflow

### Making Changes

1. **Find the right domain** — most changes live in a specific domain folder
2. **Write tests first** — add tests in `test/` before implementing
3. **Run tests** — `bun test` (runs all), `bun test test/plugins/grid/` (runs one folder)
4. **Type check** — `bun run typecheck`
5. **Build** — `bun run build`
6. **Test visually** — check relevant examples at [vlist.io](https://vlist.io/sandbox/)

### Running Tests

```bash
# All tests
bun test

# All tests in parallel (~2x faster) — also gated in CI
bun test --concurrent

# Specific file
bun test test/plugins/grid/plugin.test.ts

# Specific folder
bun test test/plugins/grid/

# Watch mode
bun test --watch
```

Tests use [Bun's test runner](https://bun.sh/docs/cli/test) with JSDOM for DOM testing. Every domain has corresponding tests mirroring the `src/` structure. Plugin tests use the `createPluginMockContext()` helper from `test/helpers/plugin-context.ts`.

#### Writing tests that survive `--concurrent`

`--concurrent` runs the tests **within each file** at the same time, so a test
that reaches module-level state is reading and writing its neighbours'. CI runs
the suite both ways; a test that passes alone and fails interleaved fails the
build. Two rules keep it green:

1. **A test owns what it builds.** Create the list, container and fixture inside
   the test (or in a helper that returns them) and tear it down in a `finally`.
   Do not park a `let list` / `let container` at module scope with an
   `afterEach` that destroys it — under concurrency that hook fires while
   another test is still using it.
2. **If the test owns a process global, mark it `it.serial` / `test.serial`**
   and say which global in a comment. `document.activeElement`, an
   `HTMLElement.prototype` geometry getter driven by a mutable variable, a
   single mocked `ResizeObserver` callback, and `window.dispatchEvent(...)` are
   all one-per-process — no amount of fixture hygiene isolates them. Note that
   `describe.serial` is **not** honoured by Bun 1.4; only the per-test form is.

### Building

```bash
# Build library (single bundle + CSS)
bun run build

# Build with type declarations
bun run build --types
```

The build produces:
- `dist/index.js` — full bundle (ESM, minified)
- `dist/index.d.ts` — TypeScript declarations
- `dist/vlist.css` + `dist/vlist-table.css` + `dist/vlist-extras.css` — stylesheets

### Measuring Bundle Size

```bash
bun run size
```

## Code Standards

### TypeScript

- **Strict mode** — all compiler checks enabled (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`)
- **Explicit types** — type all function parameters and return values
- **No `any`** — use `unknown` or proper interfaces
- **Pure functions** — prefer pure functions over stateful classes
- **JSDoc comments** — document all public APIs

### Style

- Use `const` over `let` where possible
- Prefer early returns over deep nesting
- Use descriptive names — clarity over brevity
- Keep functions small and focused
- Comment **why**, not **what**

### Performance

Performance is critical in a virtual scrolling library. The scroll handler runs on every frame.

- **Zero allocations on the scroll hot path** — reuse objects, mutate in place
- **No object creation per frame** — avoid spreading (`...`), `.map()`, `.filter()` in handlers
- **Prefer direct property access** over getter functions in hot paths
- **Cache calculations** — don't recompute what hasn't changed
- **Measure before optimizing** — use the sandbox for real-world testing

### CSS

- No inline styles in components — use external CSS files
- Follow BEM naming: `vlist-{block}__{element}--{modifier}`
- Use CSS custom properties for theming
- Keep specificity low
- Support dark mode via `prefers-color-scheme` and `.dark` class

### UI Text (no inline human language)

vlist is a UI library, not an application — it ships **no inline human-language strings** (see [RFC-010: Externalized UI Text](https://vlist.io/docs/rfcs/RFC-010-Externalized-UI-Text)). All consumer-facing text is either supplied by the consumer or isolated to a single, documented, overridable default constant per plugin.

- **Never inline human text** in a plugin — no literal accessible names, button labels, status messages, or copy in `*.ts`.
- If a plugin needs text, expose a single flat `text` config object and one `DEFAULT_*_TEXT` constant (the lone language surface). Use formatter functions (`(n) => string`) for any dynamic/pluralized text — never build sentences from concatenation.
- Prefer **removing** the need for a string over adding one: make purely decorative icons `aria-hidden` (not labeled controls), reuse `role`, and leave landmarks unnamed unless the consumer names them.
- Visible copy always comes from the consumer's `template`.

The `search` plugin is the reference implementation (`SearchText` + `DEFAULT_SEARCH_TEXT`).

### Zero Dependencies

vlist has **zero runtime dependencies** by design. Do not add external packages. Everything is built from scratch — this keeps the bundle small and eliminates supply chain risk.

Dev dependencies (testing, building) are fine.

## Adding a New Plugin

Plugins are the primary extension mechanism. Each plugin is a self-contained module in `src/plugins/`.

### 1. Create the plugin directory

```
src/plugins/{name}/
├── plugin.ts     # VListPlugin implementation
├── feature.ts    # Core logic
├── index.ts      # Public exports
├── types.ts      # Type definitions (if needed)
└── ...           # Supporting files (layout.ts, renderer.ts, etc.)
```

### 2. Implement `VListPlugin`

```typescript
// src/plugins/{name}/plugin.ts
import type { VListItem } from "../../types";
import type { VListPlugin, PluginContext } from "../../core/types";

export const myPlugin = <
  T extends VListItem = VListItem,
>(): VListPlugin<T> => {
  return {
    name: "myPlugin",
    priority: 50, // Lower runs first. Use 5-10 for early, 50 for standard, 90+ for late.

    // Optional: declare conflicts with other plugins
    conflicts: ["grid"], // Cannot combine with grid

    setup(ctx: PluginContext<T>): void {
      const { dom, config, emitter } = ctx;
      const sizeCache = ctx.sizes.cache;

      // Register click/keydown handlers:
      ctx.hooks.onClick((event: MouseEvent) => {
        // Attached as DOM click listener on the root element
      });

      ctx.hooks.onKeydown((event: KeyboardEvent) => {
        // Attached as DOM keydown listener on the root element
      });

      ctx.hooks.onDestroy(() => {
        // Cleanup: remove listeners, free resources
      });

      // Add public API methods:
      ctx.hooks.method("myMethod", () => {
        // Accessible as list.myMethod() on the VList instance
      });
    },

    // Hot-path hooks — compiled into linear arrays, iterated per frame
    hooks: {
      onCalculate(state) {
        // Phase 1: mutate EngineState TypedArrays
      },
      onCommit(state) {
        // Phase 2: read state, update DOM
      },
      onAfterScroll(scrollPosition, direction) {
        // Runs after both phases complete
      },
      onIdle() {
        // Runs when scrolling stops
      },
      onResize(width, height) {
        // Runs on container resize
      },
    },

    destroy(): void {
      // Final cleanup
    },
  };
};
```

### 3. Add tests

Create matching test files in `test/plugins/{name}/`:

```
test/plugins/{name}/
├── plugin.test.ts     # Plugin tests using createPluginMockContext()
├── layout.test.ts     # Unit tests for layout logic (if applicable)
└── ...
```

### 4. Export from `src/index.ts`

```typescript
export { myPlugin } from "./plugins/{name}";
```

### 5. Add package.json export (if sub-module import is needed)

In `package.json` exports map — only if the plugin needs a standalone import path.

### 6. Create a sandbox example

Add an interactive example in the [vlist.io](https://github.com/floor/vlist.io) repository.

**Reference implementations:**
- `src/plugins/page/` — simple plugin (single file, ~180 lines)
- `src/plugins/selection/` — medium plugin (state management + keyboard)
- `src/plugins/grid/` — complex plugin (layout engine + custom renderer)
- `src/plugins/table/` — complex plugin (columns, headers, sorting, resizing)

## Commit Messages

Follow [Conventional Commits](https://www.conventionalcommits.org/):

```
type(scope): description

# Examples
feat(grid): add 2D grid layout mode
fix(scroll): prevent jitter on fast scroll
docs(readme): update API reference
test(groups): add sticky header edge cases
refactor(core): simplify pipeline
perf(core): reduce allocations in scroll handler
chore(deps): update dev dependencies
```

**Types:** `feat`, `fix`, `docs`, `test`, `refactor`, `style`, `chore`, `perf`

**Scopes:** `core`, `render`, `styles`, `config`, or specific plugin names (`a11y`, `autosize`, `carousel`, `data`, `grid`, `groups`, `masonry`, `page`, `scrollbar`, `search`, `selection`, `snapshots`, `sortable`, `table`, `transition`, `tree`). Also: `deps`, `readme`.

## Pull Requests

1. Fork the repository
2. Create a feature branch from `main`: `git checkout -b feat/my-feature`
3. Make your changes following the standards above
4. Ensure all checks pass:
   ```bash
   bun test          # All tests pass
   bun run typecheck # No type errors
   bun run build     # Builds cleanly
   ```
5. Open a PR against `main`
6. Describe what changed and why

Every pull request, from any author, lands on the same evidence as an issue fix. The reviewer, not only the author, shows that the new test or check fails on the base branch.

### PR Checklist

- [ ] Tests added or updated
- [ ] All tests pass (`bun test`)
- [ ] Type check passes (`bun run typecheck`)
- [ ] Build succeeds (`bun run build`)
- [ ] Sandbox example updated or added at [vlist.io](https://github.com/floor/vlist.io) (if user-facing)
- [ ] No new runtime dependencies added
- [ ] Commit messages follow conventional commits

### Maintainer reviews

A pull request merges on two approvals that name its head commit: the architect, and a reviewer from a lab the author's is not. The [review gate](.github/workflows/review-gate.yml) reads them and reports one check on the head; it is a normal check, not a required one, and the merge itself stays the operator's, pinned to that head.

The approvals are head-exact: any new head resets both, including a clean merge of `main` into the branch. A merge can be textually clean and still change what the code does — a size regression, a semantic clash with what landed on `main` — so the head that was reviewed is the only head that counts, and a merged-in `main` is reviewed again or merged as it is.

Every maintainer review is a **pull request review** (a comment review, the form `gh pr review --comment` writes), never an issue comment: a review carries the commit it read, and an issue comment does not. From the shared account its GitHub state proves nothing, so the body carries the answer instead:

- a line `Verdict: approve` or `Verdict: changes`, in any case; the last one in the body is the one that counts. Each role and lab holds one standing verdict, so a reviewer who changes their mind writes a later review instead of deleting the first.
- the last line is the signature the pull requests already use: `**Agent:** <model> · <role>` — two parts, or three with an effort level before the role, as in `**Agent:** Gemini Neon 4 · high · architect`. The model tells the gate which lab the reviewer comes from; the role is `architect` for the architect and another role for the independent reviewer.

A review counts only while it names the current head, and only from an account with write access. While any trusted reviewer's standing verdict is `changes`, the gate stays closed whatever approvals stand. An unknown model fails the gate closed rather than guessing its lab.

## Reporting Issues

- Use [GitHub Issues](https://github.com/floor/vlist/issues)
- Include a minimal reproduction
- Mention browser, OS, and vlist version
- For performance issues, include measurements

### Issue Triage

A report is where a fix starts, not its proof. A maintainer checks the problem on the current base branch with their own failing test or their own browser measurement, and writes the verdict on the issue with that evidence: **confirmed**, **not reproduced**, or **not a defect**. Every report gets a verdict, including one that does not reproduce. Work on a fix starts only after a maintainer has reproduced the problem on the current base with their own failing test or their own browser measurement.

## License

By contributing, you agree that your contributions will be licensed under the [MIT License](LICENSE).
