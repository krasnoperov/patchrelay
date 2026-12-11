import assert from "node:assert/strict";
import test from "node:test";
import { SqliteStore } from "../src/db/sqlite-store.ts";
import { selectPriorReviewThread } from "../src/prior-review-thread-selector.ts";
import type { CodexThreadSummary, ReviewAttemptRecord } from "../src/types.ts";

const transcript: CodexThreadSummary = {
  id: "thread-1",
  turns: [{ id: "turn-1", status: "completed", items: [] }],
};
const attempt: ReviewAttemptRecord = {
  id: 1,
  repoFullName: "owner/repo",
  prNumber: 7,
  headSha: "old-head",
  status: "completed",
  conclusion: "approved",
  promptFingerprint: "prompt-1",
  threadId: "thread-1",
  turnId: "turn-1",
  diffBaseSha: "base-1",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  completedAt: "2026-01-01T00:01:00.000Z",
};

function select(overrides: {
  enabled?: boolean;
  identity?: { patchId: string; prBaseSha: string; diffBaseSha: string };
  currentHeadSha?: string;
  promptFingerprint?: string;
  attempt?: ReviewAttemptRecord;
  transcript?: CodexThreadSummary;
} = {}) {
  return selectPriorReviewThread({
    enabled: overrides.enabled ?? true,
    identity: overrides.identity ?? { patchId: "patch-2", prBaseSha: "pr-base-1", diffBaseSha: "base-1" },
    currentHeadSha: overrides.currentHeadSha ?? "new-head",
    promptFingerprint: overrides.promptFingerprint ?? "prompt-1",
    latest: { attempt: overrides.attempt ?? attempt, transcript: overrides.transcript ?? transcript },
  });
}

test("selectPriorReviewThread accepts only a completed terminal transcript boundary", () => {
  assert.deepEqual(select(), {
    kind: "selected",
    candidate: {
      sourceAttemptId: 1,
      threadId: "thread-1",
      lastTurnId: "turn-1",
      priorHeadSha: "old-head",
      priorDiffBaseSha: "base-1",
      promptFingerprint: "prompt-1",
      completedAt: "2026-01-01T00:01:00.000Z",
    },
  });
  assert.equal(select({ attempt: { ...attempt, conclusion: "declined" } }).kind, "selected");
});

test("selectPriorReviewThread rejects each unsafe identity and transcript mismatch", () => {
  const cases: Array<[string, ReturnType<typeof select>]> = [
    ["disabled", select({ enabled: false })],
    ["same_head", select({ currentHeadSha: "old-head" })],
    ["prior_not_decisive", select({ attempt: { ...attempt, status: "failed" } })],
    ["carry_forward_attempt", select({ attempt: { ...attempt, priorAttemptId: 99 } })],
    ["missing_thread_state", select({ attempt: { ...attempt, threadId: undefined } })],
    ["thread_mismatch", select({ transcript: { ...transcript, id: "other-thread" } })],
    ["terminal_turn_mismatch", select({ transcript: { ...transcript, turns: [...transcript.turns, { id: "turn-2", status: "completed", items: [] }] } })],
    ["terminal_turn_mismatch", select({ transcript: { ...transcript, turns: [{ id: "turn-1", status: "failed", items: [] }] } })],
  ];
  for (const [reason, result] of cases) assert.deepEqual(result, { kind: "miss", reason });
  assert.deepEqual(selectPriorReviewThread({
    enabled: true,
    currentHeadSha: "new-head",
    promptFingerprint: "prompt-1",
  }), { kind: "miss", reason: "identity_unavailable" });
});

test("selectPriorReviewThread keeps review continuity across rebases and metadata repairs", () => {
  const result = select({
    identity: { patchId: "new-patch", prBaseSha: "new-pr-base", diffBaseSha: "new-diff-base" },
    promptFingerprint: "new-prompt",
  });
  assert.equal(result.kind, "selected");
  if (result.kind !== "selected") return;
  assert.equal(result.candidate.priorDiffBaseSha, "base-1");
  assert.equal(result.candidate.promptFingerprint, "new-prompt");
});

test("worker policy changes invalidate prior threads while metadata changes preserve continuity", () => {
  const profiledAttempt = { ...attempt, promptFingerprint: "ofs-v1:worker-a:old-prompt" };
  const current = "ofs-v1:worker-a:new-prompt";
  assert.equal(select({ attempt: profiledAttempt, promptFingerprint: current }).kind, "selected");
  for (const [previous, next] of [
    [profiledAttempt, "ofs-v1:worker-b:new-prompt"],
    [profiledAttempt, "new-prompt"],
    [attempt, current],
  ] as const) {
    assert.deepEqual(select({ attempt: previous, promptFingerprint: next }), {
      kind: "miss", reason: "worker_profile_changed",
    });
  }
});

test("latest different-head lookup returns the newest row for live transcript lookup", () => {
  const store = new SqliteStore(":memory:");
  const older = store.createAttempt({
    repoFullName: "owner/repo", prNumber: 7, headSha: "head-1", status: "completed", conclusion: "approved",
  });
  store.updateAttempt(older.id, { threadId: "thread-old", turnId: "turn-old" });
  const newest = store.createAttempt({
    repoFullName: "owner/repo", prNumber: 7, headSha: "head-2", status: "failed",
  });

  const result = store.getLatestDifferentHeadAttempt("owner/repo", 7, "head-3");
  assert.equal(result?.id, newest.id);
  store.close();
});

test("candidate lookup prefers an eligible approval and skips carry-forward rows", () => {
  const store = new SqliteStore(":memory:");
  const approved = store.createAttempt({
    repoFullName: "owner/repo", prNumber: 7, headSha: "head-1", status: "completed", conclusion: "approved",
  });
  store.updateAttempt(approved.id, { threadId: "thread-approved", turnId: "turn-approved" });
  const declined = store.createAttempt({
    repoFullName: "owner/repo", prNumber: 7, headSha: "head-2", status: "completed", conclusion: "declined",
  });
  store.updateAttempt(declined.id, { threadId: "thread-declined", turnId: "turn-declined" });
  store.createAttempt({
    repoFullName: "owner/repo", prNumber: 7, headSha: "head-copy", status: "completed", conclusion: "approved",
    priorAttemptId: approved.id,
  });

  const result = store.getPriorThreadCandidateAttempts("owner/repo", 7, "head-3");
  assert.deepEqual(result.map(({ id }) => id), [approved.id, declined.id]);
  store.close();
});
