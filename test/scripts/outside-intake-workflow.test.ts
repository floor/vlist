// The workflow keeps its intake rules in the inline node script. This file lifts
// that script out of .github/workflows/outside-intake.yml and imports it, so the
// assertions run the exact functions the GitHub Actions job runs.
import { describe, test, expect } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

interface WorkflowStep { name?: string; uses?: string; run?: string }
interface Workflow {
  on: Record<string, unknown>;
  concurrency?: { group?: string; "cancel-in-progress"?: boolean };
  jobs: { acknowledge: { steps: WorkflowStep[] } };
}

interface Actor {
  user?: { type?: string; login?: string };
  author_association?: string;
}

interface CommentRecord extends Actor {
  id: number;
  body?: string;
}

interface IntakeDecision {
  postComment: boolean;
  labels: string[];
}

interface Logic {
  MESSAGES: {
    issue: (author: string, time: string) => string;
    pr: (author: string, time: string) => string;
    comment: (author: string, time: string) => string;
    footer: string;
  };
  isOutsideActor: (subject: Actor | null | undefined) => boolean;
  formatReplyBy: (createdAt: string) => string;
  buildMessage: (kind: "issue" | "pr" | "comment", marker: string, author: string, createdAt: string) => string;
  isIntakeAck: (comment: CommentRecord) => boolean;
  parsePullRecord: (text: string) => { number: number; action: string; headSha: string };
  decideIntake: (params: {
    isComment: boolean;
    isPull?: boolean;
    pullAction?: string;
    issueState: string;
    subject: Actor;
    subjectId: number;
    comments: CommentRecord[];
    priorMarkers: Set<string>;
  }) => IntakeDecision;
}

const workflowPath = resolve(import.meta.dir, "../../.github/workflows/outside-intake.yml");
const raw = readFileSync(workflowPath, "utf8");
const doc = Bun.YAML.parse(raw) as Workflow;

function extractScript(): string {
  const run = doc.jobs.acknowledge.steps.find((step) => typeof step.run === "string")?.run;
  if (typeof run !== "string" || run === "") throw new Error("missing run script");
  const header = "<<'JS'\n";
  const start = run.indexOf(header);
  const end = run.lastIndexOf("\nJS");
  if (start < 0 || end <= start) throw new Error("inline script not found");
  return run.slice(start + header.length, end) + "\n";
}

async function loadLogic(): Promise<Logic> {
  const code = extractScript();
  if (!code.includes("export function decideIntake")) {
    throw new Error("extracted script has no exported decideIntake");
  }
  const dir = mkdtempSync(join(tmpdir(), "outside-intake-workflow-"));
  try {
    const file = join(dir, "logic.mjs");
    writeFileSync(file, code);
    return await import(pathToFileURL(file).href) as Logic;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const logic = await loadLogic();

const botAck = (id: number, marker = "<!-- outside-intake:issue_comment:1 -->"): CommentRecord => ({
  id,
  user: { type: "Bot", login: "github-actions[bot]" },
  author_association: "NONE",
  body: `${marker}\n\nThanks, @alice. We're looking at it and will reply here by Dec 18, 01:15 UTC.\n\n_This is an automatic message._`,
});

const outsideUser = (login = "alice", association = "NONE"): Actor => ({
  user: { type: "User", login },
  author_association: association,
});

describe("outside-intake workflow logic", () => {
  test("counts COLLABORATOR as outside, excludes OWNER, MEMBER, floor, drjonze, and bots", () => {
    expect(logic.isOutsideActor(outsideUser("reporter", "COLLABORATOR"))).toBe(true);
    expect(logic.isOutsideActor(outsideUser("newcomer", "FIRST_TIME_CONTRIBUTOR"))).toBe(true);
    expect(logic.isOutsideActor(outsideUser("alice", "NONE"))).toBe(true);

    expect(logic.isOutsideActor(outsideUser("boss", "OWNER"))).toBe(false);
    expect(logic.isOutsideActor(outsideUser("teammate", "MEMBER"))).toBe(false);
    expect(logic.isOutsideActor(outsideUser("floor", "COLLABORATOR"))).toBe(false);
    expect(logic.isOutsideActor(outsideUser("drjonze", "COLLABORATOR"))).toBe(false);
    expect(logic.isOutsideActor({ user: { type: "Bot", login: "dependabot[bot]" }, author_association: "NONE" })).toBe(false);
    expect(logic.isOutsideActor({ user: { type: "User", login: "custom[bot]" }, author_association: "NONE" })).toBe(false);
  });

  test("a COLLABORATOR comment on an open, already-acknowledged issue gets an acknowledgement and triage:new", () => {
    const res = logic.decideIntake({
      isComment: true,
      issueState: "open",
      subject: outsideUser("reporter", "COLLABORATOR"),
      subjectId: 20,
      comments: [
        botAck(10, "<!-- outside-intake:issues:106 -->"),
        { id: 15, ...outsideUser("drjonze", "OWNER"), body: "We checked this." },
        { id: 20, ...outsideUser("reporter", "COLLABORATOR"), body: "Still happens on 3.12." },
      ],
      priorMarkers: new Set(["<!-- outside-intake:issue_comment:20 -->"]),
    });
    expect(res.postComment).toBe(true);
    expect(res.labels).toEqual(["triage:new", "triage:acknowledged"]);
  });

  test("a second (and third) comment right after our acknowledgement gets no repeat ack, but still sets triage:new", () => {
    const second = logic.decideIntake({
      isComment: true,
      issueState: "open",
      subject: outsideUser("reporter", "COLLABORATOR"),
      subjectId: 22,
      comments: [
        botAck(21, "<!-- outside-intake:issue_comment:20 -->"),
        { id: 22, ...outsideUser("reporter", "COLLABORATOR"), body: "One more detail." },
      ],
      priorMarkers: new Set(["<!-- outside-intake:issue_comment:22 -->"]),
    });
    expect(second.postComment).toBe(false);
    expect(second.labels).toEqual(["triage:new"]);

    const third = logic.decideIntake({
      isComment: true,
      issueState: "open",
      subject: outsideUser("reporter", "COLLABORATOR"),
      subjectId: 23,
      comments: [
        botAck(21, "<!-- outside-intake:issue_comment:20 -->"),
        { id: 22, ...outsideUser("reporter", "COLLABORATOR"), body: "One more detail." },
        { id: 23, ...outsideUser("reporter", "COLLABORATOR"), body: "And a screenshot." },
      ],
      priorMarkers: new Set(["<!-- outside-intake:issue_comment:23 -->"]),
    });
    expect(third.postComment).toBe(false);
    expect(third.labels).toEqual(["triage:new"]);
  });

  test("a member comment gets nothing", () => {
    const res = logic.decideIntake({
      isComment: true,
      issueState: "open",
      subject: outsideUser("teammate", "MEMBER"),
      subjectId: 30,
      comments: [{ id: 30, ...outsideUser("teammate", "MEMBER"), body: "Looking now." }],
      priorMarkers: new Set(["<!-- outside-intake:issue_comment:30 -->"]),
    });
    expect(res.postComment).toBe(false);
    expect(res.labels).toEqual([]);
  });

  test("a comment on a closed issue gets nothing", () => {
    const res = logic.decideIntake({
      isComment: true,
      issueState: "closed",
      subject: outsideUser("reporter", "COLLABORATOR"),
      subjectId: 40,
      comments: [{ id: 40, ...outsideUser("reporter", "COLLABORATOR"), body: "Thanks!" }],
      priorMarkers: new Set(["<!-- outside-intake:issue_comment:40 -->"]),
    });
    expect(res.postComment).toBe(false);
    expect(res.labels).toEqual([]);
  });

  test("formats created_at + 4 hours in UTC as 'Mon D, HH:MM UTC' and builds exact messages", () => {
    expect(logic.formatReplyBy("2026-12-17T21:15:00Z")).toBe("Dec 18, 01:15 UTC");
    expect(logic.formatReplyBy("2026-01-05T05:03:00Z")).toBe("Jan 5, 09:03 UTC");
    expect(logic.formatReplyBy("2026-12-31T22:30:00Z")).toBe("Jan 1, 02:30 UTC");

    const marker = "<!-- outside-intake:issues:106 -->";
    expect(logic.buildMessage("issue", marker, "alice", "2026-12-17T21:15:00Z")).toBe(
      `${marker}\n\nThanks for opening this, @alice. We're looking at it and will reply here by Dec 18, 01:15 UTC.\n\n_This is an automatic message._`,
    );
    expect(logic.buildMessage("pr", marker, "alice", "2026-12-17T21:15:00Z")).toBe(
      `${marker}\n\nThanks for this pull request, @alice. We're looking at it and will reply here by Dec 18, 01:15 UTC. We may ask for changes or tests before it merges.\n\n_This is an automatic message._`,
    );
    expect(logic.buildMessage("comment", marker, "alice", "2026-12-17T21:15:00Z")).toBe(
      `${marker}\n\nThanks, @alice. We're looking at it and will reply here by Dec 18, 01:15 UTC.\n\n_This is an automatic message._`,
    );
  });

  test("another bot comment between our acknowledgement and an outside comment does not trigger a second ack", () => {
    const res = logic.decideIntake({
      isComment: true,
      issueState: "open",
      subject: outsideUser("reporter", "COLLABORATOR"),
      subjectId: 35,
      comments: [
        botAck(30, "<!-- outside-intake:issue_comment:29 -->"),
        { id: 32, user: { type: "Bot", login: "codecov[bot]" }, author_association: "NONE", body: "Coverage 95%" },
        { id: 35, ...outsideUser("reporter", "COLLABORATOR"), body: "Following up." },
      ],
      priorMarkers: new Set(["<!-- outside-intake:issue_comment:35 -->"]),
    });
    expect(res.postComment).toBe(false);
    expect(res.labels).toEqual(["triage:new"]);
  });

  test("rapid outside comments where our ack id is greater than the second comment id get only one ack and serialize per item", () => {
    const group = doc.concurrency?.group ?? "";
    expect(group).not.toContain("comment.id");
    expect(group).toContain("issue.number");
    expect(group).toContain("pull_requests[0].number");

    const res = logic.decideIntake({
      isComment: true,
      issueState: "open",
      subject: outsideUser("reporter", "COLLABORATOR"),
      subjectId: 51,
      comments: [
        { id: 50, ...outsideUser("reporter", "COLLABORATOR"), body: "First comment." },
        { id: 51, ...outsideUser("reporter", "COLLABORATOR"), body: "Second comment right after." },
        botAck(52, "<!-- outside-intake:issue_comment:50 -->"),
      ],
      priorMarkers: new Set(["<!-- outside-intake:issue_comment:51 -->"]),
    });
    expect(res.postComment).toBe(false);
    expect(res.labels).toEqual(["triage:new"]);
  });

  test("detects intake markers separated by CRLF line endings", () => {
    const crlfAck: CommentRecord = {
      id: 60,
      user: { type: "Bot", login: "github-actions[bot]" },
      author_association: "NONE",
      body: "<!-- outside-intake:issue_comment:59 -->\r\n\r\nThanks, @alice.\r\n\r\n_This is an automatic message._",
    };
    expect(logic.isIntakeAck(crlfAck)).toBe(true);
    const res = logic.decideIntake({
      isComment: true,
      issueState: "open",
      subject: outsideUser("alice", "NONE"),
      subjectId: 59,
      comments: [crlfAck],
      priorMarkers: new Set(["<!-- outside-intake:issue_comment:59 -->"]),
    });
    expect(res.postComment).toBe(false);
    expect(res.labels).toEqual([]);
  });

  test("workflow_run PR path: opened gets PR message + both labels, synchronize gets nothing", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    const openedRec = logic.parsePullRecord(JSON.stringify({ number: 77, action: "opened", headSha: sha }));
    expect(openedRec).toEqual({ number: 77, action: "opened", headSha: sha });

    const opened = logic.decideIntake({
      isComment: false,
      isPull: true,
      pullAction: openedRec.action,
      issueState: "open",
      subject: outsideUser("contributor", "FIRST_TIME_CONTRIBUTOR"),
      subjectId: 77,
      comments: [],
      priorMarkers: new Set(["<!-- outside-intake:pull_request:77 -->"]),
    });
    expect(opened.postComment).toBe(true);
    expect(opened.labels).toEqual(["triage:new", "triage:acknowledged"]);
    expect(logic.buildMessage("pr", "<!-- outside-intake:pull_request:77 -->", "contributor", "2026-12-17T21:15:00Z"))
      .toContain("Thanks for this pull request, @contributor.");

    const syncRec = logic.parsePullRecord(JSON.stringify({ number: 77, action: "synchronize", headSha: sha }));
    const synced = logic.decideIntake({
      isComment: false,
      isPull: true,
      pullAction: syncRec.action,
      issueState: "open",
      subject: outsideUser("contributor", "FIRST_TIME_CONTRIBUTOR"),
      subjectId: 77,
      comments: [],
      priorMarkers: new Set(["<!-- outside-intake:pull_request:77 -->"]),
    });
    expect(synced.postComment).toBe(false);
    expect(synced.labels).toEqual([]);
  });

  test("main() entry guard runs on stdin (as Actions does) and does not run when imported", () => {
    const code = extractScript();
    // On stdin with a nonexistent GITHUB_EVENT_PATH, main() is invoked and fails trying to read it.
    const stdinProc = Bun.spawnSync(["node", "--input-type=module"], {
      stdin: new TextEncoder().encode(code),
      env: { ...process.env, GITHUB_EVENT_PATH: "/nonexistent/outside-intake-event.json" },
    });
    expect(stdinProc.exitCode).not.toBe(0);

    // When imported as a module file (even with GITHUB_EVENT_PATH set), main() does not run.
    const dir = mkdtempSync(join(tmpdir(), "outside-intake-guard-"));
    try {
      const file = join(dir, "logic.mjs");
      writeFileSync(file, code);
      const importProc = Bun.spawnSync(["node", "--input-type=module", "-e", `await import(${JSON.stringify(pathToFileURL(file).href)});`], {
        env: { ...process.env, GITHUB_EVENT_PATH: "/nonexistent/outside-intake-event.json" },
      });
      expect(importProc.exitCode).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
