// The gate is three files: the rule in scripts/review-gate.ts (tested case by
// case in review-gate.test.ts), the recorder that runs on a pull request's own
// events with an empty token, and the writer that runs from the default branch
// on that record and publishes the check. These are the shapes that keep the
// check on the pull request's head and keep a fork from reaching the write.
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
  if?: string;
  "runs-on"?: string;
  "timeout-minutes"?: number;
  permissions?: Record<string, string>;
  steps: Step[];
}
interface Recorder {
  name: string;
  on: { pull_request: { types: string[] }; pull_request_review: { types: string[] } };
  permissions: Record<string, string>;
  jobs: { record: Job };
}
interface Writer {
  name: string;
  on: { workflow_run: { workflows: string[]; types: string[] } };
  permissions: Record<string, string>;
  jobs: { gate: Job };
}

const read = (file: string): { raw: string; text: Record<string, unknown> } => {
  const path = resolve(import.meta.dir, `../../.github/workflows/${file}`);
  const raw = readFileSync(path, "utf8");
  return { raw, text: Bun.YAML.parse(raw) as Record<string, unknown> };
};

const recorderFile = read("review-gate-record.yml");
const writerFile = read("review-gate.yml");
const recorder = recorderFile.text as unknown as Recorder;
const writer = writerFile.text as unknown as Writer;

const stepNamed = (job: Job, name: string): Step => {
  const step = job.steps.find((candidate) => candidate.name === name);
  if (!step) throw new Error(`missing step: ${name}`);
  return step;
};

describe("the recorder: a pull request's own events, an empty token", () => {
  it("runs on the events that can change the verdict", () => {
    expect(recorder.on.pull_request.types).toEqual(["opened", "synchronize", "reopened", "ready_for_review"]);
    expect(recorder.on.pull_request_review.types).toEqual(["submitted", "edited", "dismissed"]);
  });

  it("holds no permission and never checks the pull request out", () => {
    expect(recorder.permissions).toEqual({});
    expect(recorder.jobs.record.steps.some((step) => step.uses?.startsWith("actions/checkout"))).toBe(false);
  });

  it("records the number, the event and the head, and uploads it", () => {
    const run = stepNamed(recorder.jobs.record, "Record the event").run ?? "";
    expect(run).toContain("review-gate-event.json");
    expect(run).toContain("headSha");
    expect(stepNamed(recorder.jobs.record, "Upload the record").with?.name).toEqual("review-gate-event");
  });

  it("does not use pull_request_target", () => {
    expect(recorderFile.raw.includes("pull_request_target")).toBe(false);
    expect(writerFile.raw.includes("pull_request_target")).toBe(false);
  });
});

describe("the writer: the default branch, on the record", () => {
  it("runs on the recorder's completion", () => {
    expect(writer.on.workflow_run.workflows).toEqual(["Review gate record"]);
    expect(writer.on.workflow_run.types).toEqual(["completed"]);
  });

  it("runs only for a successful pull request or review record", () => {
    const condition = writer.jobs.gate.if ?? "";
    expect(condition).toContain("github.event.workflow_run.conclusion == 'success'");
    expect(condition).toContain("github.event.workflow_run.event == 'pull_request_review'");
  });

  it("holds no permission at the top and only what the publish needs in the job", () => {
    expect(writer.permissions).toEqual({});
    expect(writer.jobs.gate.permissions).toEqual({
      actions: "read",
      contents: "read",
      "pull-requests": "read",
      checks: "write",
    });
  });

  it("runs the rule from the default branch, never from the pull request", () => {
    const checkout = writer.jobs.gate.steps.find((step) => step.uses === "actions/checkout@v6");
    expect(String(checkout?.with?.["persist-credentials"])).toEqual("false");
    expect(checkout?.with?.ref).toBeUndefined();
    expect(stepNamed(writer.jobs.gate, "Evaluate the rule and publish the check").run).toContain(
      "bun run scripts/review-gate.ts",
    );
  });

  it("checks out before it downloads: the checkout cleans a record downloaded earlier", () => {
    const steps = writer.jobs.gate.steps;
    const checkout = steps.findIndex((step) => step.uses === "actions/checkout@v6");
    const download = steps.findIndex((step) => step.uses?.startsWith("actions/download-artifact"));
    expect(checkout).toBeGreaterThanOrEqual(0);
    expect(download).toBeGreaterThan(checkout);
  });

  it("downloads the record of the run that triggered it, outside the workspace", () => {
    const download = stepNamed(writer.jobs.gate, "Download the record");
    expect(download.with?.["run-id"]).toEqual("${{ github.event.workflow_run.id }}");
    expect(download.with?.name).toEqual("review-gate-event");
    expect(download.with?.path).toEqual("${{ runner.temp }}/record");
  });

  it("reads the file the recorder wrote, under the directory it downloaded to", () => {
    // Derived, not spelled out twice: the recorder names the file it writes,
    // the writer names the directory it downloads to, and the read has to be
    // the two together. ${{ runner.temp }} and $RUNNER_TEMP are one directory.
    const recorded = /writeFile\('([^']+)'/.exec(stepNamed(recorder.jobs.record, "Record the event").run ?? "");
    const fileName = recorded?.[1] ?? "";
    expect(fileName).toEqual("review-gate-event.json");
    const downloadedTo = (stepNamed(writer.jobs.gate, "Download the record").with?.path ?? "")
      .replace("${{ runner.temp }}", "$RUNNER_TEMP");
    expect(downloadedTo).toEqual("$RUNNER_TEMP/record");
    const run = stepNamed(writer.jobs.gate, "Evaluate the rule and publish the check").run ?? "";
    expect(run).toContain(`record="${downloadedTo}/${fileName}"`);
    expect(run.includes('record=record/')).toBe(false);
  });

  it("publishes only when the record, the pull request and the run name one head", () => {
    const step = stepNamed(writer.jobs.gate, "Evaluate the rule and publish the check");
    const run = step.run ?? "";
    expect(step.env?.RUN_HEAD).toEqual("${{ github.event.workflow_run.head_sha }}");
    expect(run).toContain('pull_head=$(gh api "repos/$GITHUB_REPOSITORY/pulls/$number"');
    expect(run).toContain('if [ "$pull_head" != "$RUN_HEAD" ] || [ "$recorded" != "$RUN_HEAD" ]');
  });

  it("fails closed: an error stops the run instead of reporting a pass", () => {
    const run = stepNamed(writer.jobs.gate, "Evaluate the rule and publish the check").run ?? "";
    expect(run).toContain("set -euo pipefail");
    expect(run.includes("::warning::")).toBe(false);
    expect(run).toContain("the rule could not read the reviews and commits");
    expect(run).toContain("exit 1");
  });

  it("publishes one check per head: it updates the run it created before", () => {
    const run = stepNamed(writer.jobs.gate, "Evaluate the rule and publish the check").run ?? "";
    expect(run).toContain("commits/$RUN_HEAD/check-runs?check_name=Review%20gate");
    expect(run).toContain('-X PATCH "repos/$GITHUB_REPOSITORY/check-runs/$existing"');
    expect(run).toContain('-X POST "repos/$GITHUB_REPOSITORY/check-runs"');
    expect(run).toContain("head_sha:$sha");
  });

  it("has no concurrency group on the recorder, where a cancelled run would sit on the head", () => {
    expect(recorderFile.text["concurrency"]).toBeUndefined();
  });

  it("serializes the writer per head, where a cancelled run sits outside the rollup", () => {
    expect(writerFile.text["concurrency"]).toEqual({
      group: "review-gate-${{ github.event.workflow_run.head_sha }}",
      "cancel-in-progress": false,
    });
  });
});

describe("what CONTRIBUTING.md promises the gate reads", () => {
  const guide = readFileSync(resolve(import.meta.dir, "../../CONTRIBUTING.md"), "utf8");
  const section = guide.slice(guide.indexOf("### Maintainer reviews"), guide.indexOf("## Reporting Issues"));

  it("says any new head resets both approvals, and why", () => {
    expect(section).toContain("any new head resets both, including a clean merge of `main`");
    expect(section).toContain("textually clean");
  });

  it("asks for a pull request review, not an issue comment", () => {
    expect(section).toContain("**pull request review**");
    expect(section).toContain("gh pr review --comment");
    expect(section).toContain("never an issue comment");
  });

  it("names the three-part signature and the standing changes verdict", () => {
    expect(section).toContain("Gemini Neon 4 · high · architect");
    expect(section).toContain("standing verdict is `changes`");
  });
});

describe("the race between two writers at one head", () => {
  const run = stepNamed(writer.jobs.gate, "Evaluate the rule and publish the check").run ?? "";

  it("re-reads after publishing and publishes again until a read confirms its input", () => {
    expect(run).toContain('read_digest=$(bun run scripts/review-gate.ts --digest "$RUNNER_TEMP/reviews.json")');
    expect(run).toContain('next_digest=$(bun run scripts/review-gate.ts --digest "$RUNNER_TEMP/reviews.next.json")');
    expect(run).toContain('if [ "$read_digest" = "$next_digest" ]');
  });

  it("stops after three rounds and fails rather than publishing a stale verdict", () => {
    expect(run).toContain("for round in 1 2 3; do");
    expect(run).toContain("the reviews kept changing across three rounds: no verdict stands");
    expect(run).toContain('if [ "$settled" -ne 1 ]; then');
  });
});
