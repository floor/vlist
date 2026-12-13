// Fails when a workflow under .github/workflows starts on pull_request_target
// or on a schedule. The check reads the parsed trigger keys, so a historical
// marker string inside a script is not a trigger.
import { test, expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const dir = resolve(import.meta.dir, "../../.github/workflows");

interface WorkflowFile {
  name?: string;
  on?: Record<string, unknown>;
}

function load(name: string): WorkflowFile {
  return Bun.YAML.parse(readFileSync(resolve(dir, name), "utf8")) as WorkflowFile;
}

test("no workflow triggers on pull_request_target or a schedule", () => {
  const files = readdirSync(dir).filter((name) => name.endsWith(".yml") || name.endsWith(".yaml"));
  expect(files.length).toBeGreaterThan(0);
  expect(files).toContain("contributions.yml");
  expect(files).toContain("contributions-record.yml");
  expect(files).toContain("outside-intake.yml");
  for (const name of files) {
    const keys = Object.keys(load(name).on ?? {});
    expect(keys).not.toContain("pull_request_target");
    expect(keys).not.toContain("schedule");
  }
});

test("both writers follow the same pull request recorder", () => {
  const recorder = load("contributions-record.yml");
  const moves = load("contributions.yml");
  const intake = load("outside-intake.yml");
  expect(recorder.name).toBe("Outside contribution record");
  expect(recorder.on?.pull_request).toEqual({
    types: ["opened", "reopened", "ready_for_review", "synchronize"],
  });
  const recorded = { workflows: ["Outside contribution record"], types: ["completed"] };
  expect(moves.on?.workflow_run).toEqual(recorded);
  expect(intake.on?.workflow_run).toEqual(recorded);
  expect(Object.keys(intake.on ?? {})).not.toContain("pull_request");
});
