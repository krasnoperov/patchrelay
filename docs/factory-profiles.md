# Factory worker profiles

PatchRelay and Review Quill can load opt-in worker profiles using a subset of
[Open Factory Spec 0.1](https://github.com/warpdotdev/open-factory-spec).
Merge Steward validates the factory's repository and target branch against its
installation settings. All three services can inspect the resolved definition.

This is **OFS worker-format support, not a conformant OFS runtime**. OFS requires
an agent foreman. These services continue to reconcile GitHub state independently;
no foreman, Blueprint interpreter, or new service-to-service API is introduced.

## Define a factory

Copy `config/factory-example/` into `.factory/` in a configuration repository or
the application repository. Replace the example repository and model names.
Commit the definition and worker files. Each worker inherits execution defaults
from `factory.yaml`; its Markdown body supplies additional agent instructions.
Keep repository conventions in `AGENTS.md`, `IMPLEMENTATION_WORKFLOW.md`, and
`REVIEW_WORKFLOW.md` instead of duplicating them in worker files.

Bindings are versioned PatchRelay extensions, not standard OFS fields:

- `x-patchrelay.workersByRunType` maps implementation and repair runs to workers.
  Unbound run types use installation defaults. Collaboration runs keep their
  existing instructions and cannot be bound.
- `x-review-quill.featureWorker` and `integrationWorker` select review profiles.
- `x-merge-steward.baseBranch` must match the installed queue's target branch.
  It does not retarget an existing queue or change admission rules.

Supported worker settings are `description`, `workerRole` (descriptive only),
`model`, and `harness` with `type: codex`, `model`, and `reasoningLevel`.
Supported reasoning levels are `low`, `medium`, `high`, or `null` to clear an
inherited level. Every worker must resolve to an explicit model. A worker-level
model or harness overrides the factory default; specifying both is an error.
Omitted or null model/harness fields inherit. A profile without a reasoning level
uses the agent's default reasoning, not the installation's explicit override.

The root supports `schemaVersion: "0.1"`, `name`, GitHub `repositories`, optional
`codeForges: [github]`, `workerDefaults`, and the three extensions above. Unknown
fields are rejected. Blueprints, automations, runners, skills, credentials,
network policy, scorers, and benchmark execution are not implemented by this
adapter. Other files in the tree are not executed or loaded. YAML aliases and
symlinked definition/worker files are rejected.

## Inspect and activate

All three executables support the same offline command:

```sh
patchrelay factory inspect --repo-path /srv/factory-config --commit <40-character-sha>
review-quill factory inspect --repo-path /srv/factory-config --commit <40-character-sha>
merge-steward factory inspect --repo-path /srv/factory-config --commit <40-character-sha>
```

Output is JSON containing resolved profiles, bindings, the pinned commit, and
hashes. Use `--directory config/factory-example` to inspect the supplied example.
The command requires neither service credentials nor a running daemon. It reads
local Git objects; it does not fetch.

After reviewing that output, add the same optional object to each installation's
JSON configuration (`patchrelay.json`, `review-quill.json`, or a Merge Steward
repository configuration):

```json
{
  "factory": {
    "repoPath": "/srv/factory-config",
    "commit": "<reviewed 40-character commit SHA>",
    "directory": ".factory"
  }
}
```

`repoPath` can be relative to the installation configuration file. `directory`
defaults to `.factory`. The commit must exist locally and identify a commit,
not a branch, tag, or tree. The loader reads blobs from that immutable commit,
never the working tree. Restart each service to activate a new pin using its
normal shutdown/restart procedure. Invalid configured definitions fail loading;
they do not silently fall back to installation settings.

PatchRelay and Quill apply profiles only to repositories listed in the factory.
Other repositories and unbound jobs retain existing behavior. Merge Steward
requires its repository and `baseBranch` to match when a factory is configured.
Omitting `factory` restores installation defaults. There is no automatic pin
update and no cross-service activation transaction; inspect each service's pin
when coordinating a rollout.

The pin protects **factory configuration** from edits in the PR being reviewed.
It does not change how agents load ordinary application guidance or provide a
new sandbox or credential boundary. Existing permission and GitHub gates still
apply.

## Run provenance and review reuse

- PatchRelay saves the factory hash, source commit, worker name, and worker hash
  in the persisted run prompt. Starting/resuming a Codex thread applies the
  profile without mutating the shared client's defaults. A different worker
  hash starts a fresh thread in the same durable worktree; unchanged profiles
  retain normal thread reuse.
- Quill stores the worker hash in the attempt's `promptFingerprint`, formatted
  `ofs-v1:<worker-hash>:<prompt-hash>`. This prevents cached approvals or prior
  review threads from being reused across worker-profile changes. An existing
  completed approval on the same feature head remains frozen; changing the pin
  does not retroactively revoke approvals.
- Integration reviews include factory/worker provenance in their GitHub check
  output. Existing completed integration checks remain bound to their candidate
  SHA and are not rerun merely because a profile changed.

Hashes describe the resolved factory/profile, not every input to the agent.
They do not hash installation instructions, application guidance, Codex binaries,
or model weights. Equivalent YAML ordering does not change a hash; changing a
model, instructions, or binding changes the relevant hash. Worker hashes exclude
unrelated profiles, avoiding unnecessary review invalidation.

No database migration is required. Review and merge rules still come from the
[GitHub queue contract](github-queue-contract.md), including exact-SHA checks,
candidate-only repairs, and fast-forward landing.

## Development

`shared/factory-config.ts` is the canonical parser and resolver. The small build
script copies it into each service's ignored `src/generated/` directory before
development, type checking, tests, and builds. Each published package therefore
contains its own compiled implementation and stays independently installable.
Release attribution includes the shared source for all three packages. Do not
edit the generated copies.
