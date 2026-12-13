// The gate is two files: the rule in scripts/review-gate.ts and the workflow
// that feeds it and publishes the check. The rule is tested case by case in
// review-gate.test.ts; this file holds the workflow to the shape that makes the
// check land where the merge train reads it.
import { describe, it, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

interface Step {
  name?: string;
  uses?: string;
  with?: Record<string, string>;
  if?: string;
  env?: Record<string, string>;
  run?: string;
}
interface Job {
  name?: string;
  "runs-on"?: string;
  "timeout-minutes"?: number;
  steps: Step[];
}
interface Workflow {
  on: { pull_request: { types: string[] }; pull_request_review: { types: string[] } };
  permissions: Record<string, string>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  jobs: { rule: Job };
}

const path = resolve(import.meta.dir, "../../.github/workflows/review-gate.yml");
const raw = readFileSync(path, "utf8");
const workflow = Bun.YAML.parse(raw) as Workflow;
const job = workflow.jobs.rule;
const stepNamed = (name: string): Step => {
  const step = job.steps.find((candidate) => candidate.name === name);
  if (!step) throw new Error(`missing step: ${name}`);
  return step;
};

describe("what starts the gate", () => {
  it("runs on the pull request events that can change the verdict", () => {
    expect(workflow.on.pull_request.types).toEqual(["opened", "synchronize", "reopened", "ready_for_review"]);
    expect(workflow.on.pull_request_review.types).toEqual(["submitted", "edited", "dismissed"]);
  });

  it("never runs on pull_request_target", () => {
    expect(raw.includes("pull_request_target")).toBe(false);
  });

  it("queues runs for one pull request instead of cancelling them", () => {
    expect(workflow.concurrency["cancel-in-progress"]).toBe(false);
    expect(workflow.concurrency.group).toContain("github.event.pull_request.number");
  });

  it("asks for the reads it makes and the one write that publishes the check", () => {
    expect(workflow.permissions).toEqual({ contents: "read", "pull-requests": "read", checks: "write" });
  });
});

describe("what the job does", () => {
  it("is named apart from the check it publishes", () => {
    expect(job.name).toEqual("Review gate (rule)");
    expect(job.steps.some((step) => step.run?.includes('name="Review gate"'))).toBe(true);
  });

  it("takes the rule from the base branch, without credentials", () => {
    const checkout = job.steps.find((step) => step.uses === "actions/checkout@v6");
    expect(checkout?.with?.ref).toEqual("${{ github.event.pull_request.base.sha }}");
    expect(String(checkout?.with?.["persist-credentials"])).toEqual("false");
  });

  it("reads the head's own copy only for the pull request that first adds it", () => {
    const bootstrap = stepNamed("Take the rule from the head while this workflow is new");
    expect(bootstrap.if).toContain("hashFiles('scripts/review-gate.ts') == ''");
    expect(bootstrap.if).toContain("github.event.pull_request.head.repo.full_name == github.repository");
  });

  it("runs the rule on the head the reviews must name", () => {
    const evaluate = stepNamed("Evaluate the rule and publish the check");
    expect(evaluate.run).toContain("bun run scripts/review-gate.ts");
    expect(evaluate.env?.HEAD_SHA).toEqual("${{ github.event.pull_request.head.sha }}");
  });

  it("publishes one check per head: it updates the run it created before", () => {
    const run = stepNamed("Evaluate the rule and publish the check").run ?? "";
    expect(run).toContain("commits/$HEAD_SHA/check-runs?check_name=Review%20gate");
    expect(run).toContain("-X PATCH \"repos/$GITHUB_REPOSITORY/check-runs/$existing\"");
    expect(run).toContain('-X POST "repos/$GITHUB_REPOSITORY/check-runs"');
    expect(run).toContain('head_sha:$sha');
  });

  it("reports a verdict it cannot publish in the run's summary, not as a red check", () => {
    const run = stepNamed("Evaluate the rule and publish the check").run ?? "";
    expect(run).toContain("GITHUB_STEP_SUMMARY");
    expect(run).toContain("::warning::");
  });
});
