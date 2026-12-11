import type { FactoryDefinition, FactoryWorker } from "./generated/factory-config.ts";
import type { SecretSource } from "./resolve-secret.ts";

export interface ReviewQuillRepositoryConfig {
  repoId: string;
  repoFullName: string;
  baseBranch: string;
  waitForGreenChecks: boolean;
  requiredChecks: string[];
  excludeBranches: string[];
  reviewDocs: string[];
  diffIgnore: string[];
  diffSummarizeOnly: string[];
  patchBodyBudgetTokens: number;
  // PR label that opts a PR out of carry-forward — release / changelog
  // PRs typically want a fresh review even when the patch is unchanged.
  // Default `review:no-cache` (resolved at consumer side).
  noCacheLabel?: string | undefined;
}

export interface PromptFileFragment {
  sourcePath: string;
  content: string;
}

export interface PromptCustomizationLayer {
  extraInstructions?: PromptFileFragment;
  replaceSections: Record<string, PromptFileFragment>;
}

export interface CodexAppServerConfig {
  bin: string;
  args: string[];
  shellBin?: string;
  sourceBashrc?: boolean;
  requestTimeoutMs?: number;
  /** Fork a validated prior review thread for a newer PR head, including rebases and metadata repairs. Default off. */
  forkPriorReviewThread?: boolean;
  /** Review execution strategy. Native two-pass keeps review reasoning separate from verdict serialization. */
  reviewMode?: "structured-turn" | "native-two-pass";
  model?: string;
  modelProvider?: string;
  serviceName?: string;
  approvalPolicy: "never" | "on-request" | "on-failure" | "untrusted";
  sandboxMode: "danger-full-access" | "workspace-write" | "read-only";
}

export interface ReviewQuillConfig {
  factory?: FactoryDefinition | undefined;
  server: {
    bind: string;
    port: number;
    publicBaseUrl?: string;
  };
  database: {
    path: string;
    wal: boolean;
  };
  logging: {
    level: "debug" | "info" | "warn" | "error";
  };
  reconciliation: {
    pollIntervalMs: number;
    heartbeatIntervalMs: number;
    staleQueuedAfterMs: number;
    staleRunningAfterMs: number;
    /** Delay before expensive work so rapid successive pushes coalesce. */
    headStabilizationMs: number;
    /**
     * Soft cap on parallel review executions. Each review materializes its
     * own tmp worktree, but executions still share the Codex app-server and
     * per-repo git cache. Defaults to 4 if unset.
     */
    maxConcurrentReviews?: number;
  };
  codex: CodexAppServerConfig;
  prompting: PromptCustomizationLayer;
  repositories: ReviewQuillRepositoryConfig[];
  secretSources: Record<string, SecretSource>;
}

export interface PullRequestSummary {
  number: number;
  title: string;
  body?: string;
  url: string;
  state: "OPEN" | "CLOSED" | "MERGED" | string;
  isDraft: boolean;
  headSha: string;
  headRefName: string;
  baseRefName: string;
  // GitHub's structured base commit for this PR snapshot. Capture it with
  // baseRefName so a review cannot drift if the base moves mid-run.
  baseSha: string;
  authorLogin?: string;
  mergedAt?: string;
  closedAt?: string;
  // Labels currently attached to the PR. Used by the carry-forward
  // gate to honor the no-cache opt-out (default `review:no-cache`).
  labels: string[];
}

export interface PullRequestFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
}

export interface PullRequestReviewRecord {
  id: number;
  state?: string;
  body?: string;
  authorLogin?: string;
  submittedAt?: string;
  commitId?: string;
}

export interface PullRequestReviewCommentRecord {
  id: number;
  reviewId?: number;
  body?: string;
  path?: string;
  line?: number;
  commitId?: string;
  authorLogin?: string;
  createdAt?: string;
}

export interface PullRequestConversationCommentRecord {
  id: number;
  body?: string;
  authorLogin?: string;
  authorAssociation?: string;
  createdAt?: string;
}

export interface PriorReviewClaim {
  authorLogin?: string;
  state?: string;
  commitId?: string;
  excerpt: string;
}

export interface PullRequestConversationClaim {
  authorLogin?: string;
  authorAssociation?: string;
  createdAt: string;
  excerpt: string;
}

export interface CheckRunRecord {
  id: number;
  name: string;
  status: string;
  conclusion?: string;
  detailsUrl?: string;
  outputTitle?: string;
  outputSummary?: string;
  outputText?: string;
}

export interface GitHubRefRecord {
  ref: string;
  sha: string;
}

export interface GitHubCommitRecord {
  sha: string;
  message: string;
  parentShas: string[];
  authorLogin?: string;
  committerLogin?: string;
}

export interface GuidanceDoc {
  path: string;
  text: string;
}

export type DiffClassification = "full_patch" | "summarize" | "ignore";

export interface DiffFileInventoryEntry {
  path: string;
  previousPath?: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  isBinary: boolean;
  classification: DiffClassification;
  reason?: string;
}

export interface DiffFilePatchEntry extends DiffFileInventoryEntry {
  classification: "full_patch";
  patch: string;
}

export interface DiffSuppressedEntry extends DiffFileInventoryEntry {
  classification: "summarize" | "ignore";
  reason: string;
}

export interface ReviewWorkspace {
  repoFullName: string;
  cachePath: string;
  worktreePath: string;
  baseRef: string;
  diffBaseRef?: string;
  diffTarget?: "head" | "working-tree";
  headRef: string;
  headSha: string;
  prBaseSha?: string;
}

export interface ReviewDiffContext {
  inventory: DiffFileInventoryEntry[];
  patches: DiffFilePatchEntry[];
  suppressed: DiffSuppressedEntry[];
}

export interface PromptContext {
  guidanceDocs: GuidanceDoc[];
  conversationClaims?: PullRequestConversationClaim[];
  priorReviewClaims: PriorReviewClaim[];
  followUpReviewClaims?: PriorReviewClaim[];
  issueKeys: string[];
}

export interface ReviewContext {
  factoryWorker?: FactoryWorker;
  factoryProvenance?: string;
  workspaceMode: "checkout";
  workspace: ReviewWorkspace;
  repo: ReviewQuillRepositoryConfig;
  pr: PullRequestSummary;
  diff: ReviewDiffContext;
  promptCustomization: PromptCustomizationLayer;
  promptContext: PromptContext;
  prompt: string;
  followUpPrompt?: string;
  developerInstructions?: string;
  nativeReviewPrompt?: string;
  nativeFollowUpReviewPrompt?: string;
}

export type ReviewAttemptStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "superseded";

export type ReviewAttemptConclusion = "approved" | "declined" | "skipped" | "error";

export interface ReviewAttemptRecord {
  id: number;
  repoFullName: string;
  prNumber: number;
  headSha: string;
  status: ReviewAttemptStatus;
  conclusion?: ReviewAttemptConclusion;
  summary?: string;
  prTitle?: string;
  // Fingerprint of mutable prompt inputs for this review attempt. A same-head
  // attempt still dedupes by head SHA, but carry-forward requires this to match
  // so title/body-only fixes get a fresh review on the next pushed head.
  promptFingerprint?: string;
  threadId?: string;
  turnId?: string;
  externalCheckRunId?: number;
  // Identity of the reviewed head-only change. patchId is
  // `git patch-id --stable` of the PR diff against diffBaseSha.
  patchId?: string;
  prBaseSha?: string;
  diffBaseSha?: string;
  // Set on a carry-forward row to point at the original approved attempt
  // whose verdict we re-emitted. NULL on the original.
  priorAttemptId?: number;
  // The body and event re-emittable by carry-forward. Populated on approved
  // rows only.
  reviewBody?: string;
  reviewEvent?: "APPROVE" | "REQUEST_CHANGES" | "COMMENT";
  publicationMode?: "body_only";
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  stale?: boolean;
  staleReason?: string;
}

export interface WebhookEventRecord {
  deliveryId: string;
  eventType: string;
  repoFullName?: string;
  receivedAt: string;
  processedAt?: string;
  ignoredReason?: string;
}

export interface ReviewEligibility {
  eligible: boolean;
  reason?: string;
  checkRuns?: CheckRunRecord[];
}

export interface ReviewQuillPendingReview {
  repoId: string;
  repoFullName: string;
  prNumber: number;
  headSha: string;
  headRefName: string;
  prTitle?: string;
  reason: "checks_running" | "checks_failed" | "checks_unknown";
  failedChecks: string[];
  pendingChecks: string[];
  updatedAt: string;
}

export type ReviewFindingSeverity = "blocking" | "nit";

export interface ReviewFinding {
  path: string;
  line: number;
  severity: ReviewFindingSeverity;
  message: string;
  // 0-100. review-quill drops findings below a confidence threshold
  // before posting. If omitted by the model, treated as 100.
  confidence?: number;
  // Optional committable fix. Only honored when the entire issue can be
  // resolved by this one snippet and the snippet is ≤6 lines long.
  suggestion?: string;
}

export interface ReviewArchitecturalConcern {
  severity: ReviewFindingSeverity;
  // Free-form category label. Common values: "intent", "regression",
  // "convention", "product". Not enforced — any short label is fine.
  category: string;
  message: string;
}

export interface ReviewVerdict {
  // 2-4 paragraph wide narrative: what this PR does, author's intent,
  // how it fits into the codebase, notable risks. Goes into the review
  // body (top of the review).
  walkthrough: string;
  // Cross-file or product-level concerns that don't pin to one line.
  // Rendered into the review body after the walkthrough.
  architectural_concerns: ReviewArchitecturalConcern[];
  // Line-level findings. Each becomes one inline comment on the PR.
  findings: ReviewFinding[];
  // Final verdict. Review Quill is a binary gate in the merge pipeline:
  // approve when the PR is safe to merge, request changes otherwise.
  verdict: "approve" | "request_changes";
  // One-sentence rationale for the verdict. Appears at the bottom of
  // the review body so humans see why the bot decided what it decided.
  verdict_reason: string;
}

export interface CodexThreadSummary {
  id: string;
  turns: CodexTurnSummary[];
}

export interface CodexTurnSummary {
  id: string;
  status: string;
  items: CodexThreadItem[];
  /** Turn-level failure reported by the Codex app-server (e.g. account
   *  usage-limit errors). Present even when the turn status is "completed" —
   *  a turn can complete carrying an error event instead of a message. */
  error?: { message: string };
}

export type CodexThreadItem =
  | { type: "agentMessage"; id: string; text: string }
  | { type: string; id: string; [key: string]: unknown };

export interface ReviewQuillRuntimeStatus {
  /**
   * Last time a discovery pass began for any reason (timer / webhook /
   * explicit trigger). Multiple passes can run concurrently; this is the
   * most recent start.
   */
  lastReconcileStartedAt: string | null;
  /**
   * Last time a discovery pass finished. Independent of the start time —
   * a long-running discovery doesn't block a new one from starting.
   */
  lastReconcileCompletedAt: string | null;
  lastReconcileOutcome: "idle" | "running" | "succeeded" | "degraded" | "failed";
  lastReconcileError: string | null;
  /**
   * Number of review executions currently in flight. Bounded by
   * `reconciliation.maxConcurrentReviews` (default 4).
   */
  inFlightReviews: number;
  /**
   * Last time each repo finished a discovery pass (all open PRs walked).
   * Populated lazily — entries appear only once the repo has been walked
   * at least once. Surfaced so operators can spot stalled discovery.
   */
  repoLastReconciledAt: Record<string, string>;
  /**
   * Most recent discovery failure per repo. Entries are cleared after a
   * successful discovery for that repo.
   */
  repoLastReconcileErrors: Record<string, string>;
  /**
   * ISO deadline of the active Codex capacity pause, or null when reviews
   * are running normally. Set when a review attempt hits the account-level
   * Codex usage limit; all review dispatch is suspended until it passes.
   */
  codexLimitedUntil: string | null;
}

export interface ReviewQuillRepoSummary {
  repoId: string;
  repoFullName: string;
  baseBranch: string;
  totalAttempts: number;
  queuedAttempts: number;
  runningAttempts: number;
  completedAttempts: number;
  failedAttempts: number;
  latestAttemptAt: string | null;
  latestConclusion: ReviewAttemptConclusion | null;
}

export interface ReviewQuillWatchSummary {
  totalRepos: number;
  totalAttempts: number;
  queuedAttempts: number;
  runningAttempts: number;
  completedAttempts: number;
  failedAttempts: number;
}

export interface ReviewQuillWatchSnapshot {
  summary: ReviewQuillWatchSummary;
  runtime: ReviewQuillRuntimeStatus;
  repos: ReviewQuillRepoSummary[];
  attempts: ReviewAttemptRecord[];
  recentWebhooks: WebhookEventRecord[];
  pendingReviews: ReviewQuillPendingReview[];
}

export interface ReviewAttemptDetail {
  attempt: ReviewAttemptRecord;
  relatedAttempts: ReviewAttemptRecord[];
  currentPullRequest?: PullRequestSummary;
}
