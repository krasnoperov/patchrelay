import assert from "node:assert/strict";
import test from "node:test";
import { revalidatePriorThreadForPrompt, resolvePromptPullRequest } from "../src/review-context.ts";
import { buildPromptFingerprint } from "../src/prompt-fingerprint.ts";
import type { PullRequestSummary } from "../src/types.ts";

function basePr(overrides: Partial<PullRequestSummary> = {}): PullRequestSummary {
  return {
    number: 42,
    title: "Original title",
    body: "Original body",
    url: "https://example.invalid/pr/42",
    state: "OPEN",
    isDraft: false,
    headSha: "abc123",
    headRefName: "feature/review",
    baseRefName: "main",
    baseSha: "main-sha",
    labels: [],
    ...overrides,
  };
}

test("prior-thread preparation preserves only the selected worker profile", () => {
  const pr = basePr();
  const candidate = {
    sourceAttemptId: 17,
    threadId: "source-thread",
    lastTurnId: "source-turn",
    priorHeadSha: "prior-head",
    promptFingerprint: buildPromptFingerprint(pr, [], "worker-a"),
  };
  assert.equal(revalidatePriorThreadForPrompt(candidate, pr, [], "worker-a"), candidate);
  assert.equal(revalidatePriorThreadForPrompt(candidate, pr, [], "worker-b"), undefined);
  assert.equal(revalidatePriorThreadForPrompt(candidate, pr), undefined);
});

test("resolvePromptPullRequest refreshes title and body when the head is unchanged", async () => {
  const resolved = await resolvePromptPullRequest({
    github: {
      getPullRequest: async () => basePr({
        title: "Updated title",
        body: "Updated body",
      }),
    } as never,
    repoFullName: "example/fixture",
    pr: basePr(),
  });

  assert.equal(resolved.headSha, "abc123");
  assert.equal(resolved.title, "Updated title");
  assert.equal(resolved.body, "Updated body");
});

test("resolvePromptPullRequest keeps the original snapshot when the head changed", async () => {
  const original = basePr();
  const resolved = await resolvePromptPullRequest({
    github: {
      getPullRequest: async () => basePr({
        headSha: "def456",
        title: "Updated title",
        body: "Updated body",
      }),
    } as never,
    repoFullName: "example/fixture",
    pr: original,
  });

  assert.equal(resolved, original);
});

test("metadata refresh invalidates a prior-thread candidate selected from the dispatch snapshot", async () => {
  const dispatched = basePr();
  const candidate = {
    sourceAttemptId: 17,
    threadId: "source-thread",
    lastTurnId: "source-turn",
    priorHeadSha: "prior-head",
    promptFingerprint: buildPromptFingerprint(dispatched),
  };
  const promptPr = await resolvePromptPullRequest({
    github: {
      getPullRequest: async () => basePr({
        title: "Edited while workspace was prepared",
        body: "The exact prompt metadata snapshot changed.",
      }),
    } as never,
    repoFullName: "example/fixture",
    pr: dispatched,
  });

  assert.equal(revalidatePriorThreadForPrompt(candidate, promptPr), undefined);
  assert.equal(revalidatePriorThreadForPrompt({
    ...candidate,
    promptFingerprint: buildPromptFingerprint(promptPr),
  }, promptPr)?.threadId, "source-thread");
});

test("new trusted conversation context invalidates a prior review thread", () => {
  const pr = basePr();
  const candidate = {
    sourceAttemptId: 17,
    threadId: "source-thread",
    lastTurnId: "source-turn",
    priorHeadSha: "prior-head",
    promptFingerprint: buildPromptFingerprint(pr),
  };
  const claims = [{
    authorLogin: "author",
    createdAt: "2026-07-18T10:02:00Z",
    excerpt: "Updated scope",
  }];

  assert.equal(revalidatePriorThreadForPrompt(candidate, pr, claims), undefined);
  assert.equal(revalidatePriorThreadForPrompt({
    ...candidate,
    promptFingerprint: buildPromptFingerprint(pr, claims),
  }, pr, claims)?.threadId, "source-thread");
});
