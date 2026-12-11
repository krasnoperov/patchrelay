import assert from "node:assert/strict";
import test from "node:test";
import { buildPromptFingerprint } from "../src/prompt-fingerprint.ts";
import { SqliteStore } from "../src/db/sqlite-store.ts";

test("review approval cache cannot cross factory worker revisions", () => {
  const store = new SqliteStore(":memory:");
  try {
    const pr = { title: "Change", body: "Scope", labels: [] };
    const first = buildPromptFingerprint(pr, [], "a".repeat(64));
    const next = buildPromptFingerprint(pr, [], "b".repeat(64));
    assert.match(first, /^ofs-v1:a{64}:/);
    assert.match(buildPromptFingerprint(pr), /^[a-f0-9]{64}$/);
    store.createAttempt({ repoFullName: "example/app", prNumber: 1, headSha: "head", status: "completed", conclusion: "approved", patchId: "same-patch", diffBaseSha: "base", promptFingerprint: first, reviewBody: "Approved", reviewEvent: "APPROVE" });
    assert.ok(store.findApprovedAttemptByPatchId("example/app", 1, "same-patch", "base", first));
    assert.equal(store.findApprovedAttemptByPatchId("example/app", 1, "same-patch", "base", next), undefined);
    assert.equal(store.findApprovedAttemptByPatchId("example/app", 1, "same-patch", "base", buildPromptFingerprint(pr)), undefined);
  } finally { store.close(); }
});
