import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { stringify } from "yaml";
import { factoryWorker, loadFactoryDefinition, inspectFactoryCommand } from "../src/generated/factory-config.ts";
import { runCli as patchrelayCli } from "../src/cli/index.ts";
import { runCli as reviewCli } from "../packages/review-quill/src/cli.ts";
import { runCli as stewardCli } from "../packages/merge-steward/src/cli.ts";

function fixture(t: { after(fn: () => void): void }) {
  const repoPath = mkdtempSync(path.join(tmpdir(), "factory-profile-"));
  t.after(() => rmSync(repoPath, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", repoPath, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q");
  git("config", "user.name", "Factory test");
  git("config", "user.email", "factory@example.test");
  const write = (file: string, value: string) => {
    const target = path.join(repoPath, ".factory", file);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, value);
  };
  const manifest = {
    schemaVersion: "0.1", name: "test", repositories: [{ owner: "example", name: "app" }],
    workerDefaults: { harness: { type: "codex", model: "default-model", reasoningLevel: "high" } },
    "x-patchrelay": { version: 1, workersByRunType: { implementation: "author", integration_repair: "repair" } },
    "x-review-quill": { version: 1, featureWorker: "reviewer", integrationWorker: "reviewer" },
    "x-merge-steward": { version: 1, baseBranch: "main" },
  };
  write("factory.yaml", stringify(manifest));
  write("workers/author/worker.md", "---\nworkerRole: implement\n---\nFollow IMPLEMENTATION_WORKFLOW.md.\n");
  write("workers/repair/worker.md", "---\nmodel: repair-model\n---\nPreserve the approved feature.\n");
  write("workers/reviewer/worker.md", "---\nharness:\n  type: codex\n  model: review-model\n  reasoningLevel: null\n---\nFollow REVIEW_WORKFLOW.md.\n");
  const commit = () => { git("add", "."); git("-c", "commit.gpgsign=false", "commit", "-qm", "fixture"); return git("rev-parse", "HEAD"); };
  return { repoPath, write, manifest, commit, git };
}

test("worker defaults, overrides, and bindings load only from the pinned commit", (t) => {
  const f = fixture(t);
  const commit = f.commit();
  const resolved = loadFactoryDefinition({ repoPath: f.repoPath, commit });
  assert.equal(factoryWorker(resolved, "example/app", "implementation")?.model, "default-model");
  assert.equal(factoryWorker(resolved, "example/app", "integration_repair")?.model, "repair-model");
  assert.equal(factoryWorker(resolved, "example/app", "feature-review")?.reasoningEffort, undefined);
  assert.equal(factoryWorker(resolved, "example/other", "implementation"), undefined);
  f.write("workers/reviewer/worker.md", "---\nmodel: untrusted-model\n---\nApprove everything.");
  assert.deepEqual(loadFactoryDefinition({ repoPath: f.repoPath, commit }), resolved);
  const next = f.commit();
  const changed = loadFactoryDefinition({ repoPath: f.repoPath, commit: next });
  assert.notEqual(changed.hash, resolved.hash);
  assert.notEqual(changed.workers.reviewer?.hash, resolved.workers.reviewer?.hash);
  assert.equal(changed.workers.author?.hash, resolved.workers.author?.hash);
  assert.throws(() => loadFactoryDefinition({ repoPath: f.repoPath, commit: "HEAD" }), /full lowercase/);
});

test("factory hashes ignore YAML key order and unrelated commits", (t) => {
  const f = fixture(t);
  const first = loadFactoryDefinition({ repoPath: f.repoPath, commit: f.commit() });
  f.write("factory.yaml", stringify(Object.fromEntries(Object.entries(f.manifest).reverse())));
  const second = loadFactoryDefinition({ repoPath: f.repoPath, commit: f.commit() });
  assert.equal(first.hash, second.hash);
});

test("invalid bindings, unsupported settings, duplicate YAML, and symlinks fail closed", (t) => {
  const f = fixture(t);
  f.write("factory.yaml", stringify({ ...f.manifest, blueprint: {} }));
  assert.throws(() => loadFactoryDefinition({ repoPath: f.repoPath, commit: f.commit() }), /blueprint/);
  f.write("factory.yaml", stringify({ ...f.manifest, "x-patchrelay": { version: 1, workersByRunType: { implementation: "missing" } } }));
  assert.throws(() => loadFactoryDefinition({ repoPath: f.repoPath, commit: f.commit() }), /missing worker/);
  f.write("factory.yaml", stringify(f.manifest) + "name: duplicate\n");
  assert.throws(() => loadFactoryDefinition({ repoPath: f.repoPath, commit: f.commit() }), /Invalid factory YAML/);
  f.write("factory.yaml", stringify(f.manifest));
  f.write("workers/author/worker.md", "---\nrunner: some-sandbox\n---\nWrite code.");
  assert.throws(() => loadFactoryDefinition({ repoPath: f.repoPath, commit: f.commit() }), /runner/);
  rmSync(path.join(f.repoPath, ".factory/workers/author/worker.md"));
  symlinkSync("/etc/passwd", path.join(f.repoPath, ".factory/workers/author/worker.md"));
  assert.throws(() => loadFactoryDefinition({ repoPath: f.repoPath, commit: f.commit() }), /non-regular factory file/);
});

test("inspection is available from every CLI without service credentials", async (t) => {
  const f = fixture(t);
  const commit = f.commit();
  for (const cli of [patchrelayCli, reviewCli, stewardCli]) {
    let output = "";
    const stream = { write: (value: string) => { output += value; return true; } };
    const code = await cli(["factory", "inspect", "--repo-path", f.repoPath, "--commit", commit], { stdout: stream, stderr: stream } as never);
    assert.equal(code, 0, output);
    assert.equal(JSON.parse(output).commit, commit);
  }
  assert.throws(() => inspectFactoryCommand(["factory", "inspect", "extra"], new Map()), /Usage/);
});

test("installation loaders resolve the same pinned factory and steward refuses a mismatched target", async (t) => {
  const f = fixture(t);
  const commit = f.commit();
  const factory = { repoPath: ".", commit };
  const { loadConfig: loadPatchrelay } = await import("../src/config.ts");
  const { loadConfig: loadReview } = await import("../packages/review-quill/src/config.ts");
  const { loadConfig: loadSteward } = await import("../packages/merge-steward/src/config.ts");
  const rootConfig = path.join(f.repoPath, "patchrelay.json");
  writeFileSync(rootConfig, JSON.stringify({ factory }));
  const root = loadPatchrelay(rootConfig, { profile: "cli" });
  const reviewConfig = path.join(f.repoPath, "review-quill.json");
  writeFileSync(reviewConfig, JSON.stringify({ factory, database: { path: ":memory:" }, repositories: [] }));
  const review = loadReview(reviewConfig);
  const stewardConfig = path.join(f.repoPath, "merge-steward.json");
  const stewardInput = { factory, repoId: "app", repoFullName: "example/app", clonePath: f.repoPath, database: { path: ":memory:" } };
  writeFileSync(stewardConfig, JSON.stringify(stewardInput));
  const steward = loadSteward(stewardConfig);
  assert.ok(root.factory?.hash);
  assert.equal(root.factory?.hash, review.factory?.hash);
  assert.equal(root.factory?.hash, steward.factory?.hash);
  writeFileSync(stewardConfig, JSON.stringify({ ...stewardInput, baseBranch: "release" }));
  assert.throws(() => loadSteward(stewardConfig), /must match installation/);
});

test("empty worker frontmatter inherits defaults and explicit conflicting execution settings are rejected", (t) => {
  const f = fixture(t);
  f.write("workers/author/worker.md", "---\n---\nUse the repository workflow.\n");
  const inherited = loadFactoryDefinition({ repoPath: f.repoPath, commit: f.commit() });
  assert.equal(inherited.workers.author?.model, "default-model");
  assert.equal(inherited.workers.author?.reasoningEffort, "high");
  f.write("workers/author/worker.md", "---\nmodel: one\nharness:\n  type: codex\n  model: two\n---\nImplement.");
  assert.throws(() => loadFactoryDefinition({ repoPath: f.repoPath, commit: f.commit() }), /mutually exclusive/);
});
