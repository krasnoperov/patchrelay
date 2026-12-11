/** OFS 0.1 worker-profile subset. Shared source copied into each standalone package at build time. */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import path from "node:path";
import { parseDocument } from "yaml";
import { z } from "zod";

const name = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/);
const text = z.string().trim().min(1);
const reasoning = z.enum(["low", "medium", "high"]);
const harness = z.strictObject({ type: z.literal("codex"), model: text.optional(), reasoningLevel: reasoning.nullable().optional() });
const execution = z.strictObject({ model: text.nullable().optional(), harness: harness.nullable().optional() });
const workerSchema = execution.extend({
  description: z.string().optional(),
  workerRole: z.enum(["foreman", "triage", "spec", "implement", "review", "verify", "custom"]).nullable().optional(),
});
const runTypes = ["implementation", "review_fix", "ci_repair", "branch_upkeep", "queue_repair", "integration_repair"] as const;
const manifestSchema = z.strictObject({
  schemaVersion: z.literal("0.1"),
  name: text,
  codeForges: z.array(z.literal("github")).max(1).optional(),
  repositories: z.array(z.strictObject({ owner: text, name: text, codeForge: z.literal("github").optional() })).min(1),
  workerDefaults: execution,
  "x-patchrelay": z.strictObject({ version: z.literal(1), workersByRunType: z.partialRecord(z.enum(runTypes), name) }).optional(),
  "x-review-quill": z.strictObject({ version: z.literal(1), featureWorker: name, integrationWorker: name }).optional(),
  "x-merge-steward": z.strictObject({ version: z.literal(1), baseBranch: text }).optional(),
});

export const factorySourceSchema = z.strictObject({
  repoPath: text,
  commit: z.string().regex(/^[0-9a-f]{40}$/, "factory.commit must be a full lowercase Git commit SHA"),
  directory: text.default(".factory"),
});
export type FactorySource = z.input<typeof factorySourceSchema>;
export interface FactoryWorker {
  name: string;
  model: string;
  reasoningEffort?: "low" | "medium" | "high";
  instructions: string;
  /** Hash of resolved profile, independent of unrelated workers or source commits. */
  hash: string;
}
export interface FactoryDefinition {
  name: string;
  commit: string;
  directory: string;
  hash: string;
  repositories: string[];
  workers: Record<string, FactoryWorker>;
  patchrelay: Partial<Record<typeof runTypes[number], string>>;
  reviewQuill?: { featureWorker: string; integrationWorker: string };
  mergeSteward?: { baseBranch: string };
}

function hash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function parseYaml(raw: string, label: string): unknown {
  const document = parseDocument(raw, { uniqueKeys: true });
  if (document.errors.length || document.warnings.length) throw new Error(`Invalid factory YAML: ${label}`);
  return document.toJS({ maxAliasCount: 0 });
}

function assertExclusive(value: z.infer<typeof execution>, label: string): void {
  if (value.model != null && value.harness != null) throw new Error(`${label}: model and harness are mutually exclusive`);
}

/** Read blobs from one operator-pinned commit. Never read a PR checkout or follow symlinks. */
export function loadFactoryDefinition(input: FactorySource, configDir = process.cwd()): FactoryDefinition {
  const source = factorySourceSchema.parse(input);
  if (source.directory.split("/").some((part) => !part || part === "." || part === "..")
    || source.directory.includes("\\") || source.directory.startsWith("-")) {
    throw new Error("factory.directory must be a relative Git directory without traversal");
  }
  const repoPath = path.resolve(configDir, source.repoPath);
  const git = (args: string[]) => execFileSync("git", ["-C", repoPath, ...args], {
    encoding: "utf8", maxBuffer: 2 * 1024 * 1024, timeout: 10_000,
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (git(["cat-file", "-t", source.commit]).trim() !== "commit") throw new Error("factory.commit must identify a commit");
  const entries = git(["ls-tree", "-rz", "--full-tree", source.commit, "--", `${source.directory}/`]);
  const files = new Map<string, { mode: string; type: string; oid: string }>();
  for (const entry of entries.split("\0").filter(Boolean)) {
    const tab = entry.indexOf("\t");
    const [mode, type, oid] = entry.slice(0, tab).split(" ");
    files.set(entry.slice(tab + 1), { mode: mode!, type: type!, oid: oid! });
  }
  const read = (relative: string): string => {
    const entry = files.get(`${source.directory}/${relative}`);
    if (!entry || entry.type !== "blob" || !["100644", "100755"].includes(entry.mode)) {
      throw new Error(`Missing or non-regular factory file: ${relative}`);
    }
    return git(["cat-file", "blob", entry.oid]).replace(/\r\n?/g, "\n");
  };
  const manifest = manifestSchema.parse(parseYaml(read("factory.yaml"), "factory.yaml"));
  assertExclusive(manifest.workerDefaults, "workerDefaults");
  if (manifest.workerDefaults.model == null && manifest.workerDefaults.harness == null) {
    throw new Error("workerDefaults requires model or harness");
  }
  const workers: Record<string, FactoryWorker> = Object.create(null);
  const prefix = `${source.directory}/workers/`;
  for (const file of [...files.keys()].sort()) {
    if (!file.startsWith(prefix) || !file.endsWith("/worker.md")) continue;
    const workerName = name.parse(file.slice(prefix.length, -"/worker.md".length));
    const raw = read(`workers/${workerName}/worker.md`);
    const match = raw.startsWith("---\n") ? /^---\n([\s\S]*?)^---(?:\n|$)([\s\S]*)$/m.exec(raw) : null;
    if (!match) throw new Error(`Worker ${workerName} requires YAML frontmatter`);
    const worker = workerSchema.parse(parseYaml(match[1]!, file) ?? {});
    assertExclusive(worker, workerName);
    const selected = worker.model != null ? { model: worker.model }
      : worker.harness != null ? { harness: worker.harness } : manifest.workerDefaults;
    const selectedHarness = selected.harness;
    const model = selected.model ?? selectedHarness?.model ?? manifest.workerDefaults.harness?.model ?? manifest.workerDefaults.model;
    if (!model) throw new Error(`Worker ${workerName} must resolve to an explicit model`);
    const reasoningEffort = selectedHarness && "reasoningLevel" in selectedHarness
      ? selectedHarness.reasoningLevel : manifest.workerDefaults.harness?.reasoningLevel;
    const resolved = {
      name: workerName, model,
      ...(reasoningEffort ? { reasoningEffort } : {}),
      instructions: match[2]!.trim(),
    };
    workers[workerName] = { ...resolved, hash: hash(resolved) };
  }
  const patchrelay = manifest["x-patchrelay"]?.workersByRunType ?? {};
  const review = manifest["x-review-quill"];
  for (const binding of [...Object.values(patchrelay), ...(review ? [review.featureWorker, review.integrationWorker] : [])]) {
    if (!workers[binding]) throw new Error(`Factory binding refers to missing worker: ${binding}`);
  }
  const repositories = manifest.repositories.map((repo) => `${repo.owner}/${repo.name}`).sort();
  if (new Set(repositories).size !== repositories.length) throw new Error("Duplicate factory repository");
  const resolved = {
    name: manifest.name, repositories, workers,
    patchrelay: Object.fromEntries(Object.entries(patchrelay).sort(([a], [b]) => a.localeCompare(b))),
    ...(review ? { reviewQuill: { featureWorker: review.featureWorker, integrationWorker: review.integrationWorker } } : {}),
    ...(manifest["x-merge-steward"] ? { mergeSteward: { baseBranch: manifest["x-merge-steward"].baseBranch } } : {}),
  };
  return { ...resolved, hash: hash(resolved), commit: source.commit, directory: source.directory };
}

export function factoryWorker(factory: FactoryDefinition | undefined, repo: string | undefined, kind: string): FactoryWorker | undefined {
  if (!factory || !repo || !factory.repositories.includes(repo)) return undefined;
  const binding = kind === "feature-review" ? factory.reviewQuill?.featureWorker
    : kind === "integration-review" ? factory.reviewQuill?.integrationWorker
    : factory.patchrelay[kind as keyof FactoryDefinition["patchrelay"]];
  return binding ? factory.workers[binding] : undefined;
}

export function factoryProvenance(factory: FactoryDefinition, worker: FactoryWorker): string {
  return `Factory configuration: ${factory.hash}\nFactory commit: ${factory.commit}\nWorker: ${worker.name}\nWorker profile: ${worker.hash}`;
}

/** Shared offline inspection command; no service credentials, DB, or network needed. */
export function inspectFactoryCommand(positionals: string[], flags: Map<string, string | boolean>): string {
  if (positionals.length !== 2 || positionals[1] !== "inspect") throw new Error("Usage: factory inspect --repo-path <checkout> --commit <sha> [--directory .factory]");
  const source = factorySourceSchema.parse({ repoPath: flags.get("repo-path"), commit: flags.get("commit"), ...(flags.has("directory") ? { directory: flags.get("directory") } : {}) });
  return `${JSON.stringify(loadFactoryDefinition(source), null, 2)}\n`;
}
