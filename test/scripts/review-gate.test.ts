import { describe, it, expect } from "bun:test";
import {
  commitSignature,
  evaluateReviewGate,
  labOf,
  parseCommits,
  parseReviews,
  reviewSignature,
  reviewVerdict,
  type CommitInput,
  type ReviewInput,
} from "../../scripts/review-gate";

const HEAD = "9de3c8ea5d514f61b8e38de290d2739b7aa0972f";
const OLDER = "1d33673f0e9b0b7f6a9d3c1b0f2b4f3a5c6d7e8f";

const authorCommit = (message = "feat(carousel): a slide follows the hand"): CommitInput => ({
  sha: HEAD,
  message: `${message}\n\nAgent: DeepSeek V4.1 Flash · implementer`,
});

const review = (over: Partial<ReviewInput> = {}): ReviewInput => ({
  id: 1,
  login: "floor",
  authorAssociation: "COLLABORATOR",
  state: "COMMENTED",
  commitId: HEAD,
  submittedAt: "2026-12-13T10:00:00Z",
  body: "An export of the head, checked.\n\nVerdict: approve\n\n**Agent:** Claude Opus 5.5 · architect",
  ...over,
});

const independent = (over: Partial<ReviewInput> = {}): ReviewInput => ({
  ...review(),
  id: 2,
  submittedAt: "2026-12-13T11:00:00Z",
  body: "Second read of the same head.\n\nVerdict: approve\n\n**Agent:** GPT Sol 6.2 · reviewer",
  ...over,
});

describe("the two approvals", () => {
  it("passes on an architect and a reviewer from another lab, both naming the head", () => {
    const result = evaluateReviewGate({ headSha: HEAD, reviews: [review(), independent()], commits: [authorCommit()] });
    expect(result.pass).toBe(true);
    expect(result.summary).toEqual("architect approval at head: present; independent approval: present (OpenAI)");
  });

  it("fails without the architect, naming only the missing one", () => {
    const result = evaluateReviewGate({ headSha: HEAD, reviews: [independent()], commits: [authorCommit()] });
    expect(result.pass).toBe(false);
    expect(result.summary).toEqual("architect approval at head: missing; independent approval: present (OpenAI)");
  });

  it("fails without an independent reviewer, naming the author's lab", () => {
    const result = evaluateReviewGate({ headSha: HEAD, reviews: [review()], commits: [authorCommit()] });
    expect(result.pass).toBe(false);
    expect(result.summary).toEqual(
      "architect approval at head: present; independent approval: missing (author lab: DeepSeek)",
    );
  });

  it("does not let one review stand for both approvals", () => {
    const only = review({ body: "Verdict: approve\n\n**Agent:** Claude Opus 5.5 · architect" });
    const result = evaluateReviewGate({ headSha: HEAD, reviews: [only], commits: [authorCommit()] });
    expect(result.pass).toBe(false);
  });
});

describe("a review that does not count", () => {
  it("drops an approval written at an older head", () => {
    const result = evaluateReviewGate({
      headSha: HEAD,
      reviews: [review({ commitId: OLDER }), independent({ commitId: OLDER })],
      commits: [authorCommit()],
    });
    expect(result.pass).toBe(false);
    expect(result.summary).toContain("architect approval at head: missing");
  });

  it("drops a review from outside the write-access accounts", () => {
    const outside = { login: "someone", authorAssociation: "NONE", state: "COMMENTED" };
    const result = evaluateReviewGate({
      headSha: HEAD,
      reviews: [review(outside), independent(outside)],
      commits: [authorCommit()],
    });
    expect(result.pass).toBe(false);
  });

  it("drops a dismissed review", () => {
    const result = evaluateReviewGate({
      headSha: HEAD,
      reviews: [review({ state: "DISMISSED" }), independent()],
      commits: [authorCommit()],
    });
    expect(result.pass).toBe(false);
    expect(result.summary).toContain("architect approval at head: missing");
  });

  it("drops a review whose verdict line is missing or unreadable", () => {
    const result = evaluateReviewGate({
      headSha: HEAD,
      reviews: [review({ body: "Looks fine.\n\n**Agent:** Claude Opus 5.5 · architect" }), independent()],
      commits: [authorCommit()],
    });
    expect(result.pass).toBe(false);
  });

  it("drops a review whose signature is not its last line", () => {
    const result = evaluateReviewGate({
      headSha: HEAD,
      reviews: [review({ body: "Verdict: approve\n\n**Agent:** Claude Opus 5.5 · architect\n\n(typo fixed)" })],
      commits: [authorCommit()],
    });
    expect(result.pass).toBe(false);
  });
});

describe("a reviewer who changes their mind", () => {
  it("cancels the architect's approval with a later changes verdict from the same role and lab", () => {
    const changes = review({
      id: 3,
      submittedAt: "2026-12-13T12:00:00Z",
      body: "The second column is off by one.\n\nVerdict: changes\n\n**Agent:** Claude Opus 5.5 · architect",
    });
    const result = evaluateReviewGate({ headSha: HEAD, reviews: [review(), changes, independent()], commits: [authorCommit()] });
    expect(result.pass).toBe(false);
    expect(result.summary).toContain("architect approval at head: missing");
  });

  it("keeps the architect's approval when another role says changes", () => {
    const changes = independent({
      body: "Verdict: changes\n\n**Agent:** GPT Sol 6.2 · reviewer",
    });
    const result = evaluateReviewGate({ headSha: HEAD, reviews: [review(), changes], commits: [authorCommit()] });
    expect(result.pass).toBe(false);
    expect(result.summary).toContain("architect approval at head: present");
    expect(result.summary).toContain("independent approval: missing (author lab: DeepSeek)");
  });

  it("lets a later approve restore the approval", () => {
    const changes = review({ id: 3, submittedAt: "2026-12-13T12:00:00Z", body: "Verdict: changes\n\n**Agent:** Claude Opus 5.5 · architect" });
    const again = review({ id: 4, submittedAt: "2026-12-13T13:00:00Z" });
    const result = evaluateReviewGate({ headSha: HEAD, reviews: [review(), changes, again, independent()], commits: [authorCommit()] });
    expect(result.pass).toBe(true);
  });
});

describe("which labs count as independent", () => {
  it("refuses a reviewer from the author's own lab", () => {
    const sameLab = independent({ body: "Verdict: approve\n\n**Agent:** DeepSeek V4.1 Flash · reviewer" });
    const result = evaluateReviewGate({ headSha: HEAD, reviews: [review(), sameLab], commits: [authorCommit()] });
    expect(result.pass).toBe(false);
    expect(result.summary).toContain("independent approval: missing (author lab: DeepSeek)");
  });

  it("refuses a reviewer from any of several labs that wrote the commits", () => {
    const commits = [authorCommit(), { sha: OLDER, message: "test(carousel): the tail\n\nAgent: Grok 4.7 · builder" }];
    const fromAnAuthorLab = independent({ body: "Verdict: approve\n\n**Agent:** Grok 4.7 · reviewer" });
    const refused = evaluateReviewGate({ headSha: HEAD, reviews: [review(), fromAnAuthorLab], commits });
    expect(refused.pass).toBe(false);
    expect(refused.summary).toContain("author lab: DeepSeek, xAI");

    const third = independent();
    const accepted = evaluateReviewGate({ headSha: HEAD, reviews: [review(), third], commits });
    expect(accepted.pass).toBe(true);
    expect(accepted.summary).toContain("independent approval: present (OpenAI)");
  });

  it("asks an outside human's pull request for a non-architect reviewer from any lab", () => {
    const commits = [{ sha: HEAD, message: "fix: a typo in the readme\n\nThanks!" }];
    const architect = review({ body: "Verdict: approve\n\n**Agent:** Claude Opus 5.5 · architect" });
    const alone = evaluateReviewGate({ headSha: HEAD, reviews: [architect], commits });
    expect(alone.pass).toBe(false);
    expect(alone.summary).toContain("independent approval: missing");

    const approved = evaluateReviewGate({ headSha: HEAD, reviews: [architect, independent()], commits });
    expect(approved.pass).toBe(true);
  });
});

describe("a model the table does not know", () => {
  it("fails closed and names the model", () => {
    const unknown = independent({ body: "Verdict: approve\n\n**Agent:** Llama 4 Behemoth · reviewer" });
    const result = evaluateReviewGate({ headSha: HEAD, reviews: [review(), unknown], commits: [authorCommit()] });
    expect(result.pass).toBe(false);
    expect(result.summary).toContain('unknown model "Llama 4 Behemoth" in a review signature');
  });

  it("fails closed when a commit trailer names an unknown model", () => {
    const commits = [{ sha: HEAD, message: "feat: change\n\nAgent: Llama 4 Behemoth · builder" }];
    const result = evaluateReviewGate({ headSha: HEAD, reviews: [review(), independent()], commits });
    expect(result.pass).toBe(false);
    expect(result.summary).toContain('unknown model "Llama 4 Behemoth" in a commit signature');
  });
});

describe("the lines a review is read from", () => {
  it("reads a signature with bold markers and a middle dot", () => {
    expect(reviewSignature("a\n\n**Agent:** DeepSeek V4.1 Flash · implementer")).toEqual({
      model: "DeepSeek V4.1 Flash",
      role: "implementer",
    });
  });

  it("reads a commit trailer without the bold markers", () => {
    expect(commitSignature("subject\n\nCo-authored-by: x <x@example.com>\nAgent: GPT Sol 6.2 · builder")).toEqual({
      model: "GPT Sol 6.2",
      role: "builder",
    });
  });

  it("reads the verdict in either case", () => {
    expect(reviewVerdict("VERDICT: APPROVE")).toBe("approve");
    expect(reviewVerdict("  verdict:   Changes  ")).toBe("changes");
    expect(reviewVerdict("no verdict line")).toBe(null);
  });

  it("maps a model family to its lab, ignoring the version words", () => {
    expect(labOf("Claude Opus 5.5")).toBe("Anthropic");
    expect(labOf("Grok 4.7")).toBe("xAI");
    expect(labOf("llama 4")).toBe(null);
  });
});

describe("the API shapes the CLI reads", () => {
  it("flattens the pages gh api --paginate --slurp produces", () => {
    const page = [
      {
        id: 7,
        user: { login: "floor" },
        author_association: "MEMBER",
        state: "COMMENTED",
        commit_id: HEAD,
        submitted_at: "2026-12-13T10:00:00Z",
        body: "Verdict: approve\n\n**Agent:** Claude Opus 5.5 · architect",
      },
    ];
    const [review] = parseReviews([page, page]);
    expect(review).toEqual({
      id: 7,
      login: "floor",
      authorAssociation: "MEMBER",
      state: "COMMENTED",
      commitId: HEAD,
      submittedAt: "2026-12-13T10:00:00Z",
      body: "Verdict: approve\n\n**Agent:** Claude Opus 5.5 · architect",
    });
  });

  it("reads a commit's message from the nested commit object", () => {
    const [commit] = parseCommits([[{ sha: HEAD, commit: { message: "feat: x\n\nAgent: GPT Sol 6.2 · builder" } }]]);
    expect(commit).toEqual({ sha: HEAD, message: "feat: x\n\nAgent: GPT Sol 6.2 · builder" });
  });

  it("reads an empty answer as no reviews and no commits", () => {
    expect(parseReviews([])).toEqual([]);
    expect(parseCommits([[]])).toEqual([]);
  });
});
