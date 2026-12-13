#!/usr/bin/env bun
/**
 * vlist — the review gate, as one readable rule.
 *
 * A pull request merges only on two approvals that name its head commit
 * (`vaults/vlist/process.md`, owner 2026-12-13): the architect, and a reviewer
 * from a lab the author's is not. The reviews all come from the shared account,
 * so GitHub's own review state proves nothing; what counts is the verdict line
 * and the signature line each reviewer writes.
 *
 * This module is the rule alone: it takes the reviews and the commits as data
 * and says pass or fail with the reasons. Fetching them and publishing the
 * check belong to `.github/workflows/review-gate.yml`, so the rule can move to
 * another runner without carrying a client with it.
 *
 * Usage: bun run scripts/review-gate.ts <reviews.json> <commits.json> <head-sha>
 *
 * Exit status: 0 when the gate passes, 1 when it fails, 2 when the input
 * cannot be read (the workflow reports that as a failed check, which it owns
 * and can correct on the next event).
 */

/** The model families the labs run, and the lab each stands for. The rule
 *  matches the first word of a model name: `Claude Opus 5.5` is Anthropic. An
 *  unknown family fails closed rather than guessing a lab. */
export const MODEL_LABS: ReadonlyMap<string, string> = new Map([
  ["claude", "Anthropic"],
  ["gpt", "OpenAI"],
  ["gemini", "Google"],
  ["grok", "xAI"],
  ["deepseek", "DeepSeek"],
  ["kimi", "Moonshot"],
  ["glm", "Zhipu"],
  ["mistral", "Mistral"],
]);

/** The labs a reviewer may not come from are the labs of the commits. */
export interface CommitInput {
  readonly sha: string;
  readonly message: string;
}

/** One review, as `GET /repos/{owner}/{repo}/pulls/{number}/reviews` returns it. */
export interface ReviewInput {
  readonly id: number;
  readonly login: string;
  readonly authorAssociation: string;
  readonly state: string;
  readonly commitId: string;
  readonly submittedAt: string;
  readonly body: string;
}

export interface GateInput {
  readonly headSha: string;
  readonly reviews: readonly ReviewInput[];
  readonly commits: readonly CommitInput[];
}

export interface GateResult {
  /** True only when both approvals stand on the head and nothing is unreadable. */
  readonly pass: boolean;
  /** The one line the check publishes: labs and roles only, never a seat name. */
  readonly summary: string;
}

interface Signature {
  readonly model: string;
  readonly role: string;
}

const TRUSTED_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);
const ARCHITECT = "architect";

/** The last non-empty line of a review body, when it is the signature line. */
export function reviewSignature(body: string): Signature | null {
  for (const line of body.split("\n").reverse()) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const match = /^\*\*Agent:\*\*\s+(.+?)\s+·\s+(.+)$/.exec(trimmed);
    return match ? { model: match[1]!.trim(), role: match[2]!.trim() } : null;
  }
  return null;
}

/** `Agent: <model> · <role>` in a commit message, the form a commit trailer takes. */
export function commitSignature(message: string): Signature | null {
  for (const line of message.split("\n")) {
    const match = /^Agent:\s+(.+?)\s+·\s+(.+)$/.exec(line.trim());
    if (match) return { model: match[1]!.trim(), role: match[2]!.trim() };
  }
  return null;
}

/** The explicit verdict a review carries, wherever its body puts the line. */
export function reviewVerdict(body: string): "approve" | "changes" | null {
  for (const line of body.split("\n")) {
    const match = /^Verdict:\s*(approve|changes)\s*$/i.exec(line.trim());
    if (match) return match[1]!.toLowerCase() as "approve" | "changes";
  }
  return null;
}

/** The lab of a model name, or null when the family is unknown. */
export function labOf(model: string): string | null {
  const family = model.trim().split(/\s+/)[0] ?? "";
  return MODEL_LABS.get(family.toLowerCase()) ?? null;
}

interface StandingReview {
  readonly role: string;
  readonly lab: string;
  readonly submittedAt: string;
  readonly id: number;
}

/**
 * The rule. Reviews are read in the order they were submitted; a review counts
 * only when it was written by an account with write access, names the head
 * commit, carries `Verdict: approve`, and ends with a signature line. A later
 * `Verdict: changes` from the same role and lab cancels that approval, so a
 * reviewer who changes their mind does not need to delete the first review.
 */
export function evaluateReviewGate(input: GateInput): GateResult {
  const problems: string[] = [];
  const authorLabs = new Set<string>();
  for (const commit of input.commits) {
    const signature = commitSignature(commit.message);
    if (signature === null) continue;
    const lab = labOf(signature.model);
    if (lab === null) problems.push(`unknown model "${signature.model}" in a commit signature`);
    else authorLabs.add(lab);
  }

  const standing = new Map<string, "approve" | "changes">();
  const approvals = new Map<string, StandingReview>();
  const ordered = [...input.reviews].sort(
    (left, right) => left.submittedAt.localeCompare(right.submittedAt) || left.id - right.id,
  );
  for (const review of ordered) {
    if (review.state.toUpperCase() === "DISMISSED") continue;
    if (!TRUSTED_ASSOCIATIONS.has(review.authorAssociation.toUpperCase())) continue;
    if (review.commitId !== input.headSha) continue;
    const verdict = reviewVerdict(review.body);
    if (verdict === null) continue;
    const signature = reviewSignature(review.body);
    if (signature === null) continue;
    const lab = labOf(signature.model);
    if (lab === null) {
      problems.push(`unknown model "${signature.model}" in a review signature`);
      continue;
    }
    const key = `${signature.role.toLowerCase()}\u0000${lab}`;
    if (standing.get(key) === verdict) continue;
    standing.set(key, verdict);
    if (verdict === "approve") {
      approvals.set(key, { role: signature.role.toLowerCase(), lab, submittedAt: review.submittedAt, id: review.id });
    } else {
      approvals.delete(key);
    }
  }

  let architectLab: string | null = null;
  let independentLab: string | null = null;
  for (const approval of approvals.values()) {
    if (approval.role === ARCHITECT) architectLab = approval.lab;
    else if (authorLabs.size === 0 || !authorLabs.has(approval.lab)) independentLab ??= approval.lab;
  }

  const architect = architectLab === null ? "missing" : "present";
  const independent = independentLab === null
    ? `missing${authorLabs.size === 0 ? "" : ` (author lab: ${[...authorLabs].join(", ")})`}`
    : `present (${independentLab})`;
  const reasons = [...problems, `architect approval at head: ${architect}`, `independent approval: ${independent}`];
  return {
    pass: problems.length === 0 && architectLab !== null && independentLab !== null,
    summary: reasons.join("; "),
  };
}

export function parseReviews(json: unknown): ReviewInput[] {
  const pages = Array.isArray(json) ? json : [];
  const flat = pages.flatMap((page) => (Array.isArray(page) ? page : [page]));
  return flat.map((entry) => {
    const review = entry as Record<string, unknown>;
    const user = (review["user"] ?? {}) as Record<string, unknown>;
    return {
      id: Number(review["id"]),
      login: String(user["login"] ?? ""),
      authorAssociation: String(review["author_association"] ?? ""),
      state: String(review["state"] ?? ""),
      commitId: String(review["commit_id"] ?? ""),
      submittedAt: String(review["submitted_at"] ?? ""),
      body: String(review["body"] ?? ""),
    };
  });
}

export function parseCommits(json: unknown): CommitInput[] {
  const pages = Array.isArray(json) ? json : [];
  const flat = pages.flatMap((page) => (Array.isArray(page) ? page : [page]));
  return flat.map((entry) => {
    const commit = entry as Record<string, unknown>;
    const detail = (commit["commit"] ?? {}) as Record<string, unknown>;
    return { sha: String(commit["sha"] ?? ""), message: String(detail["message"] ?? "") };
  });
}

if (import.meta.main) {
  const [reviewsPath, commitsPath, headSha] = Bun.argv.slice(2);
  if (!reviewsPath || !commitsPath || !headSha) {
    console.error("usage: bun run scripts/review-gate.ts <reviews.json> <commits.json> <head-sha>");
    process.exit(2);
  }
  const reviews = parseReviews(await Bun.file(reviewsPath).json());
  const commits = parseCommits(await Bun.file(commitsPath).json());
  const result = evaluateReviewGate({ headSha, reviews, commits });
  console.log(result.summary);
  process.exit(result.pass ? 0 : 1);
}
