import { expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

const root = join(import.meta.dir, "../../src/plugins");
const forbidden = new Set(["scrollPosition", "baseOffset", "prevBaseOffset"]);

// Plugins use the adapter and core commit seam for all scroll coordinates.
// One file is not a plugin's code in that sense: the carousel's handler is a
// logical scroll handler (core/logical), the writer of those coordinates by
// contract, as synthetic/handler.ts is. It lives with the only plugin that
// loads it, so no other bundle pays for it. The count is exact: one more
// access there, or one anywhere else, fails.
const allowed: Record<string, number> = { "carousel/handler.ts": 4 };

it("rejects direct engine scroll coordinates in every plugin", () => {
  const found: Record<string, number> = {};
  const accesses: string[] = [];
  function scan(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.isDirectory()) { scan(file); continue; }
      if (!file.endsWith(".ts")) continue;
      const path = relative(root, file);
      const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      function visit(node: ts.Node): void {
        const member = ts.isPropertyAccessExpression(node) ? node.name.text
          : ts.isElementAccessExpression(node) && node.argumentExpression && ts.isStringLiteral(node.argumentExpression)
            ? node.argumentExpression.text : undefined;
        if (member && forbidden.has(member)) {
          found[path] = (found[path] ?? 0) + 1;
          accesses.push(`${path}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText(source)}`);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
  }
  scan(root);
  expect(found, accesses.join("\n")).toEqual(allowed);
});
