import assert from "node:assert/strict";
import test from "node:test";
import { CodexAppServerClient, CodexJsonRpcError } from "../src/codex-app-server.ts";
import { REVIEW_VERDICT_JSON_SCHEMA } from "../src/review-verdict-schema.ts";

test("CodexAppServerClient wires outputSchema into turn/start", async () => {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client = new CodexAppServerClient({
    bin: "codex",
    args: ["app-server"],
    approvalPolicy: "never",
    sandboxMode: "danger-full-access",
  }, {} as never);
  (client as unknown as {
    sendRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  }).sendRequest = async (method, params) => {
    requests.push({ method, params });
    return { turn: { id: "turn-1", status: "running" } };
  };

  await client.startTurn({
    threadId: "thread-1",
    cwd: "/tmp/worktree",
    input: "review",
    outputSchema: REVIEW_VERDICT_JSON_SCHEMA as unknown as Record<string, unknown>,
  });

  assert.equal(requests[0]?.method, "turn/start");
  assert.deepEqual(requests[0]?.params.outputSchema, REVIEW_VERDICT_JSON_SCHEMA);
});

test("CodexAppServerClient starts a custom inline native review", async () => {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client = new CodexAppServerClient({
    bin: "codex",
    args: ["app-server"],
    approvalPolicy: "never",
    sandboxMode: "danger-full-access",
  }, {} as never);
  (client as unknown as {
    sendRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  }).sendRequest = async (method, params) => {
    requests.push({ method, params });
    return { turn: { id: "review-turn", status: "running" }, reviewThreadId: "thread-1" };
  };

  const result = await client.startReview({ threadId: "thread-1", instructions: "Review exact base..HEAD" });

  assert.deepEqual(requests, [{
    method: "review/start",
    params: {
      threadId: "thread-1",
      delivery: "inline",
      target: { type: "custom", instructions: "Review exact base..HEAD" },
    },
  }]);
  assert.deepEqual(result, { turnId: "review-turn", status: "running", reviewThreadId: "thread-1" });
});

test("CodexAppServerClient sends developer instructions when starting a thread", async () => {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client = new CodexAppServerClient({
    bin: "codex",
    args: ["app-server"],
    approvalPolicy: "never",
    sandboxMode: "read-only",
  }, {} as never);
  (client as unknown as {
    sendRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  }).sendRequest = async (method, params) => {
    requests.push({ method, params });
    return { thread: { id: "thread-1", turns: [] } };
  };

  await client.startThread({ cwd: "/tmp/worktree", developerInstructions: "Review policy" });

  assert.equal(requests[0]?.method, "thread/start");
  assert.equal(requests[0]?.params.developerInstructions, "Review policy");
});

test("CodexAppServerClient sends the exact source boundary and current runtime policy to thread/fork", async () => {
  const requests: Array<{ method: string; params: Record<string, unknown> }> = [];
  const client = new CodexAppServerClient({
    bin: "codex",
    args: ["app-server"],
    forkPriorReviewThread: true,
    model: "gpt-review",
    modelProvider: "openai",
    serviceName: "review-quill",
    approvalPolicy: "never",
    sandboxMode: "read-only",
  }, {} as never);
  (client as unknown as {
    sendRequest: (method: string, params: Record<string, unknown>) => Promise<unknown>;
  }).sendRequest = async (method, params) => {
    requests.push({ method, params });
    return { thread: { id: "forked-thread", turns: [] } };
  };

  const result = await client.forkThread({
    threadId: "source-thread",
    lastTurnId: "source-turn",
    cwd: "/tmp/current-head",
  });

  assert.equal(requests[0]?.method, "thread/fork");
  assert.deepEqual(requests[0]?.params, {
    threadId: "source-thread",
    lastTurnId: "source-turn",
    cwd: "/tmp/current-head",
    approvalPolicy: "never",
    sandbox: "read-only",
    model: "gpt-review",
    modelProvider: "openai",
  });
  assert.equal(result.id, "forked-thread");
});

test("CodexJsonRpcError preserves error code, message, and data", () => {
  const error = CodexJsonRpcError.fromPayload({
    code: -32602,
    message: "Unknown parameter outputSchema",
    data: { parameter: "outputSchema" },
  });

  assert.equal(error.code, -32602);
  assert.equal(error.message, "Unknown parameter outputSchema");
  assert.deepEqual(error.data, { parameter: "outputSchema" });
});

test("CodexAppServerClient routes notifications and unsubscribe stops delivery", () => {
  const client = new CodexAppServerClient({
    bin: "codex",
    args: ["app-server"],
    approvalPolicy: "never",
    sandboxMode: "danger-full-access",
  }, {} as never);
  const received: unknown[] = [];
  const unsubscribe = client.subscribeNotifications((notification) => received.push(notification));
  const internals = client as unknown as { stdoutBuffer: string; drainMessages(): void };

  internals.stdoutBuffer = `${JSON.stringify({
    method: "turn/completed",
    params: { threadId: "thread-1", turn: { id: "turn-1" } },
  })}\n`;
  internals.drainMessages();
  unsubscribe();
  internals.stdoutBuffer = `${JSON.stringify({ method: "turn/started", params: { threadId: "thread-1" } })}\n`;
  internals.drainMessages();

  assert.deepEqual(received, [{
    method: "turn/completed",
    params: { threadId: "thread-1", turn: { id: "turn-1" } },
  }]);
});

test("factory models are isolated across concurrent review start and fork requests", async () => {
  const requests: Array<Record<string, unknown>> = [];
  const client = new CodexAppServerClient({
    bin: "codex", args: ["app-server"], model: "installation-model", approvalPolicy: "never", sandboxMode: "read-only",
  }, {} as never);
  (client as unknown as { sendRequest: (method: string, params: Record<string, unknown>) => Promise<unknown> }).sendRequest = async (_method, params) => {
    requests.push(params);
    return { thread: { id: "profile-thread", turns: [] } };
  };
  const worker = { name: "reviewer", hash: "profile-hash", model: "review-model", reasoningEffort: "low" as const, instructions: "Review contracts" };
  await Promise.all([
    client.startThread({ cwd: "/tmp/a", worker }),
    client.forkThread({ threadId: "previous", lastTurnId: "turn", cwd: "/tmp/b", worker }),
    client.startThread({ cwd: "/tmp/c" }),
  ]);
  assert.deepEqual(requests.map((request) => request.model), ["review-model", "review-model", "installation-model"]);
  assert.equal(requests[0]?.reasoningEffort, "low");
  assert.equal(requests[1]?.reasoningEffort, "low");
  assert.equal(requests[2]?.reasoningEffort, undefined);
});
