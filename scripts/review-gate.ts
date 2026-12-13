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
import { createHash } from "node:crypto";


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

/** A signature is two or three parts around middle dots: `Claude Opus 5.5 · architect`,
 *  or `Gemini Neon 4 · high · architect` where the middle part is an effort level. The
 *  model is the first part and the role is the last, so a three-part line still names
 *  the architect. Anything else is not a signature line. */
function splitSignature(line: string): Signature | null {
  const parts = line.split(/\s+·\s+/).map((part) => part.trim());
  if (parts.length !== 2 && parts.length !== 3) return null;
  const model = parts[0];
  const role = parts[parts.length - 1];
  if (!model || !role) return null;
  return { model, role };
}

/** The last non-empty line of a review body, when it is the signature line. */
export function reviewSignature(body: string): Signature | null {
  for (const line of body.split("\n").reverse()) {
    const trimmed = line.trim();
    if (trimmed === "") continue;
    const match = /^\*\*Agent:\*\*\s+(.+)$/.exec(trimmed);
    return match ? splitSignature(match[1]!) : null;
  }
  return null;
}

/**
 * `Agent: <model> · <role>` in the last paragraph of a commit message — the
 * paragraph a commit reserves for its trailers. Only that paragraph is read: a
 * revert commit quotes another message, and the quoted signature is not this
 * commit's.
 */
export function commitSignature(message: string): Signature | null {
  // Trailing blank lines, with either line ending, must not hide the last
  // paragraph: a message that ends "\n\n" still ends with its trailers, and a
  // signature missed there reads as an outside author, which is weaker.
  const paragraphs = message.replace(/\r\n/g, "\n").trim().split(/\n\s*\n/);
  const trailers = paragraphs[paragraphs.length - 1] ?? "";
  for (const line of trailers.split("\n")) {
    const match = /^Agent:\s+(.+)$/.exec(line.trim());
    if (match) return splitSignature(match[1]!);
  }
  return null;
}

/** The explicit verdict a review carries: the last `Verdict:` line, because a
 *  review that quotes an earlier verdict must not outrank the one it writes. */
export function reviewVerdict(body: string): "approve" | "changes" | null {
  let verdict: "approve" | "changes" | null = null;
  for (const line of body.split("\n")) {
    const match = /^Verdict:\s*(approve|changes)\s*$/i.exec(line.trim());
    if (match) verdict = match[1]!.toLowerCase() as "approve" | "changes";
  }
  return verdict;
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
 * commit, carries a `Verdict:` line and ends with a signature line. Each role
 * and lab holds one standing verdict — its last one — so a reviewer who changes
 * their mind does not have to delete the first review. A standing `changes`
 * from any trusted reviewer stops the gate: two approvals are not enough while
 * someone has asked for a change.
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
  const blocking = [...standing.entries()]
    .filter(([, verdict]) => verdict === "changes")
    .map(([key]) => {
      const [role, lab] = key.split("\u0000");
      return { role: role ?? "", lab: lab ?? "" };
    });

  const architect = architectLab === null ? "missing" : "present";
  const independent = independentLab === null
    ? `missing${authorLabs.size === 0 ? "" : ` (author lab: ${[...authorLabs].join(", ")})`}`
    : `present (${independentLab})`;
  const reasons = [...problems, `architect approval at head: ${architect}`, `independent approval: ${independent}`];
  if (blocking.length > 0) {
    reasons.push(`standing changes verdict: present (${blocking.map((entry) => `${entry.lab}, ${entry.role}`).join("; ")})`);
  }
  return {
    pass: problems.length === 0 && architectLab !== null && independentLab !== null && blocking.length === 0,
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

/**
 * What one read of the reviews says, as one line: the id, state, commit and
 * body of every review, sorted and hashed. Two reads that answer with the same
 * digest are the same input, so a publish made from one holds for the other —
 * and a review that was edited or dismissed shows, because those keep their id
 * and change another field.
 */
export function reviewDigest(reviews: readonly ReviewInput[]): string {
  const rows = reviews
    .map((review) => [String(review.id), review.state, review.commitId, review.body].join("\u0000"))
    .sort();
  return createHash("sha256").update(rows.join("\u0001")).digest("hex");
}

/**
 * How many publish rounds a writer needs before its last publish is followed by
 * a read that confirms its own input. `snapshots[k]` is the k-th read; the round
 * that evaluates `snapshots[k-1]` is settled when `snapshots[k]` has its digest.
 * Two runs at the same head answer in any order, and the last one to publish
 * has read the reviews after every change it could have missed. Returns the
 * round count, or null when the reviews were still moving after the last
 * allowed round — the caller fails rather than publishing a verdict it cannot
 * stand behind.
 */
export function settledAfter(
  snapshots: readonly (readonly ReviewInput[])[],
  maxRounds = 3,
): number | null {
  for (let round = 1; round <= maxRounds; round += 1) {
    const evaluated = snapshots[round - 1];
    const confirmed = snapshots[round];
    if (evaluated === undefined || confirmed === undefined) return null;
    if (reviewDigest(evaluated) === reviewDigest(confirmed)) return round;
  }
  return null;
}

if (import.meta.main) {
  const args = Bun.argv.slice(2);
  if (args[0] === "--digest") {
    const path = args[1];
    if (!path) {
      console.error("usage: bun run scripts/review-gate.ts --digest <reviews.json>");
      process.exit(2);
    }
    console.log(reviewDigest(parseReviews(await Bun.file(path).json())));
    process.exit(0);
  }
  const [reviewsPath, commitsPath, headSha] = args;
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
