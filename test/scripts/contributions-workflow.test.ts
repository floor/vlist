// The workflow keeps its label rules in the inline node script. This file lifts
// that script out of the workflow and imports it, so the assertions run the
// same functions the job runs.
import { test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

interface WorkflowStep { name?: string; uses?: string; run?: string }
interface WorkflowJob {
  "runs-on"?: string;
  "timeout-minutes"?: number;
  permissions?: Record<string, string>;
  steps: WorkflowStep[];
}
interface Workflow {
  on: {
    issues: { types: string[] };
    pull_request_target: { types: string[] };
    issue_comment: { types: string[] };
    pull_request_review: { types: string[] };
    pull_request_review_comment: { types: string[] };
    schedule: { cron: string }[];
    workflow_dispatch: Record<string, never>;
  };
  permissions: Record<string, string>;
  concurrency: { group: string; "cancel-in-progress": boolean };
  jobs: { label: WorkflowJob };
}

interface Actor { type?: string; login?: string; author_association?: string }
interface TimelineEvent { event: string; label?: { name?: string }; created_at?: string }
interface Move { kind: string; byAuthor: boolean; bot: boolean; label?: string }
interface LabelState {
  outside: boolean;
  open: boolean;
  labels: string[];
  whoseMoveAppliedAt: string | null;
  now: string;
}
interface Delta { add: string[]; remove: string[] }
interface LabelDef { name: string; color: string; description: string }
interface ParsedMove { kind: string; byAuthor: boolean; bot: boolean; label: string }
interface Payload {
  action?: string;
  sender?: Actor;
  label?: { name?: string };
  issue?: { user?: Actor; state?: string; number?: number };
  pull_request?: { user?: Actor; state?: string; number?: number };
  comment?: { user?: Actor };
  review?: { user?: Actor };
}
interface Logic {
  LABEL_DEFS: LabelDef[];
  US_LIMIT_MS: number;
  AUTHOR_LIMIT_MS: number;
  isOutsideActor: (actor: Actor | null) => boolean;
  lastAppliedAt: (events: TimelineEvent[], label: string) => string | null;
  activeWhoseMove: (labels: string[]) => string | null;
  nextLabels: (state: LabelState, move: Move) => Delta;
  moveFor: (eventName: string, event: Payload) => ParsedMove | null;
}

const workflowPath = resolve(import.meta.dir, "../../.github/workflows/contributions.yml");
const raw = readFileSync(workflowPath, "utf8");
const doc = Bun.YAML.parse(raw) as Workflow;

function script(): string {
  const run = doc.jobs.label.steps[0]?.run;
  if (typeof run !== "string" || run === "") throw new Error("missing run script");
  return run;
}

async function loadLogic(): Promise<Logic> {
  const run = script();
  const header = "<<'JS'\n";
  const start = run.indexOf(header);
  const end = run.lastIndexOf("\nJS");
  if (start < 0 || end <= start) throw new Error("inline script not found");
  const code = run.slice(start + header.length, end) + "\n";
  if (!code.includes("export function nextLabels")) throw new Error("extracted script has no nextLabels");
  const dir = mkdtempSync(join(tmpdir(), "contributions-workflow-"));
  try {
    const file = join(dir, "logic.mjs");
    writeFileSync(file, code);
    return await import(pathToFileURL(file).href) as Logic;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const logic = await loadLogic();
const NOW = "2026-12-12T12:00:00.000Z";
const HAND_BACK = ["comment", "review", "review-comment", "push", "ready"];

function ago(ms: number): string {
  return new Date(Date.parse(NOW) - ms).toISOString();
}

function move(kind: string, options?: { byAuthor?: boolean; bot?: boolean; label?: string }): Move {
  const result: Move = {
    kind,
    byAuthor: options?.byAuthor === true,
    bot: options?.bot === true,
  };
  if (typeof options?.label === "string") result.label = options.label;
  return result;
}

function decide(labels: string[], fields: Move, extra?: {
  outside?: boolean;
  open?: boolean;
  whoseMoveAppliedAt?: string | null;
  now?: string;
}): Delta {
  const applied = extra?.whoseMoveAppliedAt;
  return logic.nextLabels({
    outside: extra?.outside !== false,
    open: extra?.open !== false,
    labels,
    whoseMoveAppliedAt: typeof applied === "string" ? applied : null,
    now: extra?.now ?? NOW,
  }, fields);
}

function expectDelta(actual: Delta, add: string[], remove: string[]): void {
  expect(actual.add.includes("waiting-on-author")).toBe(false);
  expect(actual.remove.includes("contribution")).toBe(false);
  expect(actual.add.some((name) => actual.remove.includes(name))).toBe(false);
  expect([...actual.add].sort()).toEqual([...add].sort());
  expect([...actual.remove].sort()).toEqual([...remove].sort());
}

test("triggers are the outside move, the review, and the hourly sweep", () => {
  expect(Object.keys(doc.on).sort()).toEqual([
    "issue_comment",
    "issues",
    "pull_request_review",
    "pull_request_review_comment",
    "pull_request_target",
    "schedule",
    "workflow_dispatch",
  ]);
  expect(doc.on.issues.types).toEqual(["opened", "reopened", "labeled"]);
  expect(doc.on.pull_request_target.types).toEqual([
    "opened",
    "reopened",
    "ready_for_review",
    "synchronize",
    "labeled",
  ]);
  expect(doc.on.issue_comment.types).toEqual(["created"]);
  expect(doc.on.pull_request_review.types).toEqual(["submitted"]);
  expect(doc.on.pull_request_review_comment.types).toEqual(["created"]);
  expect(doc.on.schedule).toEqual([{ cron: "0 * * * *" }]);
  expect(doc.on.workflow_dispatch).toEqual({});
});

test("the workflow does not listen for check results", () => {
  const names = Object.keys(doc.on);
  expect(names).not.toContain("check_suite");
  expect(names).not.toContain("check_run");
  expect(names).not.toContain("status");
});

test("permissions are empty at the top and write only on the job", () => {
  expect(doc.permissions).toEqual({});
  expect(Object.keys(doc.jobs)).toEqual(["label"]);
  expect(doc.jobs.label.permissions).toEqual({
    issues: "write",
    "pull-requests": "write",
    contents: "read",
  });
  expect(doc.jobs.label["runs-on"]).toBe("ubuntu-latest");
  expect(doc.jobs.label["timeout-minutes"]).toBe(10);
  expect(doc.concurrency).toEqual({
    group: "contributions-${{ github.event.issue.number || github.event.pull_request.number || 'sweep' }}",
    "cancel-in-progress": false,
  });
});

test("the job does not check out, install, or paste the event into the shell", () => {
  const steps = doc.jobs.label.steps;
  expect(steps).toHaveLength(1);
  expect(steps[0]?.uses).toBeUndefined();
  expect(steps[0]?.name).toBe("Update contribution labels");
  expect(raw.includes("actions/")).toBe(false);
  const run = script();
  expect(run.includes("github.event")).toBe(false);
  expect(run.includes("${{")).toBe(false);
  expect(run.includes("/comments")).toBe(false);
  expect(run.includes("console.")).toBe(false);
  expect(run.includes("\"PUT\"")).toBe(false);
  expect(run.startsWith("node --input-type=module <<'JS'\n")).toBe(true);
  expect(run).toContain("if (!process.argv[1] || import.meta.url.includes(\"[eval\")) await main();");
  expect(run).toContain("author_association: item.author_association");
  expect(run).not.toContain("comment.author_association");
  expect(run).toContain("eventName === \"schedule\"");
  expect(run).toContain("eventName === \"workflow_dispatch\"");
});

test("the workflow file names no internal place or role", () => {
  const lower = raw.toLowerCase();
  const hidden = [
    "builder-cursor",
    "orchestrator",
    "herdr",
    "hetzner",
    "teamcli",
    "atlas",
    "md3.io",
    "material",
    "seat",
    "floor-agents",
  ];
  for (const word of hidden) expect(lower).not.toContain(word);
  expect(lower).not.toMatch(/\bteam\b/);
  expect(lower).not.toMatch(/\blab\b/);
  expect(lower).not.toMatch(/\bserver\b/);
  expect(lower).not.toMatch(/\bfloor\b/);
  expect(lower).not.toMatch(/\bvlist\b/);
});

test("the extracted script exports the label rules", () => {
  expect(typeof logic.nextLabels).toBe("function");
  expect(typeof logic.moveFor).toBe("function");
  expect(typeof logic.isOutsideActor).toBe("function");
  expect(typeof logic.lastAppliedAt).toBe("function");
  expect(typeof logic.activeWhoseMove).toBe("function");
  expect(logic.LABEL_DEFS.map((def) => def.name)).toEqual([
    "contribution",
    "waiting-on-us",
    "waiting-on-author",
    "overdue",
  ]);
  for (const def of logic.LABEL_DEFS) {
    expect(def.color).toMatch(/^[0-9a-f]{6}$/);
    expect(def.description.length).toBeGreaterThan(10);
    expect(def.description.length).toBeLessThanOrEqual(100);
  }
});

test("overdue limits are 24 hours on us and 5 days on the author", () => {
  expect(logic.US_LIMIT_MS).toBe(24 * 60 * 60 * 1000);
  expect(logic.AUTHOR_LIMIT_MS).toBe(5 * 24 * 60 * 60 * 1000);
});

test("an outside person is a user who is not an owner, member, or collaborator", () => {
  const actor = (association: string, login = "ada", type = "User"): Actor => ({
    type,
    login,
    author_association: association,
  });
  expect(logic.isOutsideActor(actor("NONE"))).toBe(true);
  expect(logic.isOutsideActor(actor("CONTRIBUTOR"))).toBe(true);
  expect(logic.isOutsideActor(actor("FIRST_TIME_CONTRIBUTOR"))).toBe(true);
  expect(logic.isOutsideActor(actor("OWNER"))).toBe(false);
  expect(logic.isOutsideActor(actor("MEMBER"))).toBe(false);
  expect(logic.isOutsideActor(actor("COLLABORATOR"))).toBe(false);
  expect(logic.isOutsideActor(actor("NONE", "dependabot[bot]", "Bot"))).toBe(false);
  expect(logic.isOutsideActor(actor("NONE", "helper[bot]"))).toBe(false);
  expect(logic.isOutsideActor(actor("NONE", "Helper[BOT]"))).toBe(false);
  expect(logic.isOutsideActor(actor("NONE", ""))).toBe(false);
  expect(logic.isOutsideActor({ type: "User", login: "ada" })).toBe(false);
  expect(logic.isOutsideActor(null)).toBe(false);
});

test("a collaborator is not an outside actor", () => {
  expect(logic.isOutsideActor({
    type: "User",
    login: "ada",
    author_association: "COLLABORATOR",
  })).toBe(false);
});

test("the clock starts at the latest labeled event for that label", () => {
  expect(logic.lastAppliedAt([
    { event: "labeled", label: { name: "waiting-on-us" }, created_at: "2026-12-05T00:00:00Z" },
    { event: "commented", label: { name: "waiting-on-us" }, created_at: "2026-12-10T00:00:00Z" },
    { event: "labeled", label: { name: "overdue" }, created_at: "2026-12-11T00:00:00Z" },
    { event: "labeled", label: { name: "waiting-on-us" }, created_at: "not-a-date" },
    { event: "labeled", label: { name: "waiting-on-us" }, created_at: "2026-12-01T00:00:00Z" },
  ], "waiting-on-us")).toBe("2026-12-05T00:00:00Z");
  expect(logic.lastAppliedAt([], "waiting-on-us")).toBe(null);
});

test("the author label is the clock when both whose-move labels are present", () => {
  expect(logic.activeWhoseMove(["waiting-on-us", "waiting-on-author"])).toBe("waiting-on-author");
  expect(logic.activeWhoseMove(["waiting-on-us"])).toBe("waiting-on-us");
  expect(logic.activeWhoseMove(["waiting-on-author"])).toBe("waiting-on-author");
  expect(logic.activeWhoseMove(["contribution"])).toBe(null);
  expect(logic.activeWhoseMove([])).toBe(null);
});

test("an outside open starts on us", () => {
  expectDelta(decide([], move("opened", { byAuthor: true })), ["contribution", "waiting-on-us"], []);
});

test("an outside open clears a stale overdue label when it starts the clock", () => {
  expectDelta(
    decide(["overdue"], move("opened", { byAuthor: true })),
    ["contribution", "waiting-on-us"],
    ["overdue"],
  );
});

test("an outside open that already waits on the author does not also wait on us", () => {
  expectDelta(
    decide(["waiting-on-author"], move("opened", { byAuthor: true })),
    ["contribution"],
    [],
  );
});

test("a closed or inside item is left alone", () => {
  expectDelta(decide([], move("opened", { byAuthor: true }), { outside: false }), [], []);
  expectDelta(
    decide(["contribution", "waiting-on-author"], move("comment", { byAuthor: true }), { open: false }),
    [],
    [],
  );
});

test("adding waiting-on-author takes the move off us", () => {
  expectDelta(
    decide(
      ["contribution", "waiting-on-us", "waiting-on-author", "overdue"],
      move("labeled", { label: "waiting-on-author" }),
    ),
    [],
    ["overdue", "waiting-on-us"],
  );
});

test("adding waiting-on-us takes the move off the author", () => {
  expectDelta(
    decide(
      ["contribution", "waiting-on-author", "waiting-on-us", "overdue"],
      move("labeled", { label: "waiting-on-us" }),
    ),
    [],
    ["overdue", "waiting-on-author"],
  );
});

test("another label does not move the item", () => {
  expectDelta(
    decide(["contribution", "waiting-on-us"], move("labeled", { label: "contribution" })),
    [],
    [],
  );
  expectDelta(
    decide(["contribution", "waiting-on-us", "overdue"], move("labeled", { label: "overdue" })),
    [],
    [],
  );
});

test("a maintainer comment leaves waiting-on-us in place", () => {
  expectDelta(
    decide(["contribution", "waiting-on-us"], move("comment", { byAuthor: false })),
    [],
    [],
  );
});

test("an author comment while the move is already ours changes nothing", () => {
  expectDelta(
    decide(["contribution", "waiting-on-us"], move("comment", { byAuthor: true })),
    [],
    [],
  );
});

test("an author push leaves waiting-on-us in place", () => {
  expectDelta(
    decide(["contribution", "waiting-on-us"], move("push", { byAuthor: true })),
    [],
    [],
  );
});

for (const kind of HAND_BACK) {
  test("author " + kind + " while waiting on the author hands the move back", () => {
    expectDelta(
      decide(
        ["contribution", "waiting-on-author", "overdue"],
        move(kind, { byAuthor: true }),
      ),
      ["waiting-on-us"],
      ["overdue", "waiting-on-author"],
    );
  });
}

test("an author comment restores contribution if it is missing", () => {
  expectDelta(
    decide(["waiting-on-author"], move("comment", { byAuthor: true })),
    ["contribution", "waiting-on-us"],
    ["waiting-on-author"],
  );
});

for (const kind of ["comment", "review", "review-comment", "push", "ready", "reopened"]) {
  test("a maintainer " + kind + " changes nothing", () => {
    expectDelta(
      decide(
        ["contribution", "waiting-on-us", "waiting-on-author", "overdue"],
        move(kind, { byAuthor: false }),
      ),
      [],
      [],
    );
  });
}

test("a bot event changes nothing", () => {
  expectDelta(
    decide(["contribution", "waiting-on-author"], move("comment", { byAuthor: true, bot: true })),
    [],
    [],
  );
  expectDelta(decide([], move("opened", { byAuthor: true, bot: true })), [], []);
  expectDelta(
    decide(
      ["contribution", "waiting-on-us"],
      move("sweep", { bot: true }),
      { whoseMoveAppliedAt: ago(logic.US_LIMIT_MS + 1) },
    ),
    [],
    [],
  );
});

test("an author reopen while waiting on the author hands the move back", () => {
  expectDelta(
    decide(["contribution", "waiting-on-author", "overdue"], move("reopened", { byAuthor: true })),
    ["waiting-on-us"],
    ["overdue", "waiting-on-author"],
  );
});

test("an author reopen with no whose-move label starts on us", () => {
  expectDelta(
    decide(["overdue"], move("reopened", { byAuthor: true })),
    ["contribution", "waiting-on-us"],
    ["overdue"],
  );
});

test("an author reopen that is already waiting on us keeps the existing labels", () => {
  expectDelta(
    decide(["contribution", "waiting-on-us", "overdue"], move("reopened", { byAuthor: true })),
    [],
    [],
  );
});

test("waiting-on-us becomes overdue only after 24 hours", () => {
  const late = { whoseMoveAppliedAt: ago(logic.US_LIMIT_MS + 1) };
  const exact = { whoseMoveAppliedAt: ago(logic.US_LIMIT_MS) };
  const early = { whoseMoveAppliedAt: ago(logic.US_LIMIT_MS - 1) };
  expectDelta(
    decide(["contribution", "waiting-on-us"], move("sweep"), late),
    ["overdue"],
    [],
  );
  expectDelta(
    decide(["contribution", "waiting-on-us"], move("sweep"), exact),
    [],
    [],
  );
  expectDelta(
    decide(["contribution", "waiting-on-us", "overdue"], move("sweep"), exact),
    [],
    ["overdue"],
  );
  expectDelta(
    decide(["contribution", "waiting-on-us", "overdue"], move("sweep"), early),
    [],
    ["overdue"],
  );
});

test("waiting-on-us is overdue after four days", () => {
  expectDelta(
    decide(
      ["contribution", "waiting-on-us"],
      move("sweep"),
      { whoseMoveAppliedAt: ago(4 * 24 * 60 * 60 * 1000) },
    ),
    ["overdue"],
    [],
  );
});

test("waiting-on-author becomes overdue only after 5 days", () => {
  const late = { whoseMoveAppliedAt: ago(logic.AUTHOR_LIMIT_MS + 1) };
  const exact = { whoseMoveAppliedAt: ago(logic.AUTHOR_LIMIT_MS) };
  const early = { whoseMoveAppliedAt: ago(23 * 60 * 60 * 1000) };
  expectDelta(
    decide(["contribution", "waiting-on-author"], move("sweep"), late),
    ["overdue"],
    [],
  );
  expectDelta(
    decide(["contribution", "waiting-on-author"], move("sweep"), exact),
    [],
    [],
  );
  expectDelta(
    decide(["contribution", "waiting-on-author", "overdue"], move("sweep"), exact),
    [],
    ["overdue"],
  );
  expectDelta(
    decide(["contribution", "waiting-on-author", "overdue"], move("sweep"), early),
    [],
    ["overdue"],
  );
});

test("a sweep with no timestamp does not add or clear overdue", () => {
  expectDelta(
    decide(["contribution", "waiting-on-us", "overdue"], move("sweep"), { whoseMoveAppliedAt: null }),
    [],
    [],
  );
  expectDelta(
    decide(["waiting-on-us", "overdue"], move("sweep"), { whoseMoveAppliedAt: null }),
    ["contribution"],
    [],
  );
  expectDelta(
    decide(["contribution", "waiting-on-us", "overdue"], move("sweep"), { whoseMoveAppliedAt: "not-a-date" }),
    [],
    [],
  );
});

test("a sweep with neither whose-move label starts on us and does not mark overdue", () => {
  expectDelta(decide([], move("sweep")), ["contribution", "waiting-on-us"], []);
  expectDelta(
    decide(["overdue"], move("sweep")),
    ["contribution", "waiting-on-us"],
    ["overdue"],
  );
});

test("when both whose-move labels are present the author limit applies", () => {
  expectDelta(
    decide(
      ["contribution", "waiting-on-us", "waiting-on-author"],
      move("sweep"),
      { whoseMoveAppliedAt: ago(2 * 24 * 60 * 60 * 1000) },
    ),
    [],
    [],
  );
  expectDelta(
    decide(
      ["contribution", "waiting-on-us", "waiting-on-author"],
      move("sweep"),
      { whoseMoveAppliedAt: ago(logic.AUTHOR_LIMIT_MS + 1) },
    ),
    ["overdue"],
    [],
  );
});

test("a sweep of an inside item does not mark it overdue", () => {
  expectDelta(
    decide(
      ["waiting-on-us"],
      move("sweep"),
      { outside: false, whoseMoveAppliedAt: ago(logic.AUTHOR_LIMIT_MS + 1) },
    ),
    [],
    [],
  );
});

test("synchronize uses the sender, and only the author pushes the move back", () => {
  const author = logic.moveFor("pull_request_target", {
    action: "synchronize",
    sender: { login: "Ada", type: "User" },
    pull_request: { number: 7, state: "open", user: { login: "ada", type: "User" } },
  });
  const maintainer = logic.moveFor("pull_request_target", {
    action: "synchronize",
    sender: { login: "maintainer", type: "User" },
    pull_request: { number: 7, state: "open", user: { login: "ada", type: "User" } },
  });
  expect(author).toEqual({ kind: "push", byAuthor: true, bot: false, label: "" });
  expect(maintainer).toEqual({ kind: "push", byAuthor: false, bot: false, label: "" });
  if (!author || !maintainer) return;
  expectDelta(
    decide(["contribution", "waiting-on-author", "overdue"], author),
    ["waiting-on-us"],
    ["overdue", "waiting-on-author"],
  );
  expectDelta(
    decide(["contribution", "waiting-on-author", "overdue"], maintainer),
    [],
    [],
  );
});

test("a review by the author is an author move and a review by someone else is not", () => {
  const author = logic.moveFor("pull_request_review", {
    action: "submitted",
    sender: { login: "ada", type: "User" },
    review: { user: { login: "ada", type: "User" } },
    pull_request: { number: 4, state: "open", user: { login: "ada", type: "User" } },
  });
  const member = logic.moveFor("pull_request_review", {
    action: "submitted",
    sender: { login: "maintainer", type: "User" },
    review: { user: { login: "maintainer", type: "User" } },
    pull_request: { number: 4, state: "open", user: { login: "ada", type: "User" } },
  });
  expect(author).toEqual({ kind: "review", byAuthor: true, bot: false, label: "" });
  expect(member).toEqual({ kind: "review", byAuthor: false, bot: false, label: "" });
});

test("a review comment by the author is an author move", () => {
  expect(logic.moveFor("pull_request_review_comment", {
    action: "created",
    sender: { login: "ada", type: "User" },
    comment: { user: { login: "ada", type: "User" } },
    pull_request: { number: 4, state: "open", user: { login: "ada", type: "User" } },
  })).toEqual({ kind: "review-comment", byAuthor: true, bot: false, label: "" });
});

test("marking a pull request ready is an author move when the sender is the author", () => {
  const author = logic.moveFor("pull_request_target", {
    action: "ready_for_review",
    sender: { login: "ada", type: "User" },
    pull_request: { number: 4, state: "open", user: { login: "ada", type: "User" } },
  });
  expect(author).toEqual({ kind: "ready", byAuthor: true, bot: false, label: "" });
  if (!author) return;
  expectDelta(
    decide(["contribution", "waiting-on-author"], author),
    ["waiting-on-us"],
    ["waiting-on-author"],
  );
});

test("an issue comment is an author move only when the sender is the issue author", () => {
  expect(logic.moveFor("issue_comment", {
    action: "created",
    sender: { login: "ada", type: "User" },
    comment: { user: { login: "ada", type: "User" } },
    issue: { number: 3, state: "open", user: { login: "ada", type: "User" } },
  })).toEqual({ kind: "comment", byAuthor: true, bot: false, label: "" });
  expect(logic.moveFor("issue_comment", {
    action: "created",
    sender: { login: "maintainer", type: "User" },
    comment: { user: { login: "maintainer", type: "User" } },
    issue: { number: 3, state: "open", user: { login: "ada", type: "User" } },
  })).toEqual({ kind: "comment", byAuthor: false, bot: false, label: "" });
  expect(logic.moveFor("issue_comment", { action: "edited", issue: { number: 3 } })).toBe(null);
});

test("a labeled event carries the label name and ignores the sender", () => {
  expect(logic.moveFor("issues", {
    action: "labeled",
    label: { name: "waiting-on-author" },
    sender: { login: "maintainer", type: "User" },
    issue: { number: 3, state: "open", user: { login: "ada", type: "User" } },
  })).toEqual({ kind: "labeled", byAuthor: false, bot: false, label: "waiting-on-author" });
  expect(logic.moveFor("issues", {
    action: "closed",
    issue: { number: 3, user: { login: "ada", type: "User" } },
  })).toBe(null);
});

test("a bot account changes nothing even when its login matches the author", () => {
  const parsed = logic.moveFor("issue_comment", {
    action: "created",
    sender: { login: "helper[bot]", type: "User" },
    comment: { user: { login: "helper[bot]", type: "User" } },
    issue: { number: 9, state: "open", user: { login: "helper[bot]", type: "User" } },
  });
  expect(parsed).toEqual({ kind: "comment", byAuthor: true, bot: true, label: "" });
  if (!parsed) return;
  expectDelta(
    decide(["contribution", "waiting-on-author"], parsed),
    [],
    [],
  );
});
