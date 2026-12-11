# review-quill

Self-hosted review gate for agent-written and human-written PRs. Review Quill
runs substantive feature review on PR heads and narrow preservation review when
an agent repairs an approved feature inside a Merge Steward candidate.

Independent of PatchRelay. Pairs with `merge-steward`; neither requires the other.

For the background story and design trade-offs, read [review-quill: a strict reviewer for your coding agent](https://blog.krasnoperov.me/posts/review-quill). For the broader "gates over autonomy" framing, read [The gates, not the autonomy](https://blog.krasnoperov.me/posts/gates-not-autonomy).

## What it does

The point is invariant protection before merge. Feature review stays scoped to
what the PR changed while reading surrounding contracts. After approval, moving
`main` does not trigger the same feature review again. If PatchRelay resolves a
merge conflict or candidate-test failure, Review Quill checks only whether that
integration repair preserved the approved feature and publishes a SHA-bound
`review-quill/integration` result.

For each eligible PR head:

1. Detects that a new reviewable PR head exists.
2. Materializes an ephemeral local checkout at that exact SHA.
3. Builds a curated diff against GitHub's structured PR base. For a stacked
   PR, that is the parent PR branch rather than the repository default.
4. Relies on Codex's automatically loaded `AGENTS.md` chain and points it to configured review guidance (`REVIEW_WORKFLOW.md` by default) plus local Markdown docs explicitly referenced by the PR title/body.
5. Carries forward a prior approved verdict when the patch identity is unchanged.
6. Runs a review pass through `codex app-server` when a fresh review is needed.
7. Publishes an ordinary GitHub `APPROVE` or `REQUEST_CHANGES` review.
8. Supersedes stale attempts and interrupts running review turns when the PR
   head or captured base changes first.

For repaired integration candidates it instead materializes
`merge-steward/<base>/pr-<number>`, compares it with the frozen approved head and
prospective base, and publishes `review-quill/integration`. Clean mechanical
candidates do not receive another feature review. Any effective approval on
the exact current PR head, including a human approval, may establish the frozen
baseline; approval on an older head may not.

The review runs against the real working tree at that SHA, not the GitHub files API.

Review Quill treats the current PR title and description as the authoritative statement of intended behavior, requested scope, and acceptance criteria. It reviews only the PR's pushed head, checked-out code, diff, repository guidance, and GitHub review history; it does not load external tracker context. Prior review claims are revalidated instead of overriding the current PR description. A PR description cannot waive a concrete regression introduced by the diff. The existing push/check review trigger lifecycle is unchanged.

Repository guidance applies to reviewable properties of that head: code, tests, committed artifacts, documented contracts, and runtime behavior. Pre-PR workflow provenance stays with the implementation agent and operator, so Review Quill does not request changes or add a nit merely because a ticket link, assignment, or other external process artifact is absent.

The default Codex sandbox mode is `danger-full-access` because many systemd hosts cannot run Codex's bubblewrap networking inside `read-only` / `workspace-write` modes. The reviewer still works in a throwaway checkout and review-quill publishes only through the GitHub App; it does not commit or push.

Review Quill requires native structured verdict output from the current Codex app-server. The default `codex.reviewMode: "structured-turn"` keeps the established single-turn path. Set `codex.reviewMode: "native-two-pass"` to run Codex's dedicated `review/start` first, then use a schema-constrained `turn/start` to complete coverage beyond the native finding set and normalize the full review. The native reviewer receives stable developer instructions separately from PR metadata and prior-review evidence. Review Quill validates and publishes the normalized verdict; Codex never posts it directly.

Review threads start fresh by default. Set `codex.forkPriorReviewThread` to `true` to let a newer PR head fork the immediately preceding completed review thread when its live terminal Codex thread matches. The current metadata snapshot is still frozen against concurrent edits. Follow-up prompts receive both patch-series bases and use `git range-diff` to distinguish rebases and repair-only commits from already-reviewed patch-equivalent code; they preserve prior dispositions unless the newer patch or base materially changes that code or its contract. Fresh and follow-up prompts contain the changed-file inventory and immutable diff commands; Codex inspects patches and surrounding code in the checkout instead of receiving duplicated patch bodies. Set the option back to `false` for an immediate rollback to always-fresh review threads.

By default, a PR becomes eligible for review as soon as its branch head updates. Set `waitForGreenChecks: true` per-repo to gate on configured checks first.

Review Quill waits 20 seconds before starting expensive work so rapid successive pushes coalesce into one review of the latest head. The wait happens outside the review concurrency limit, and a newer head cancels the older pending worker. Set `reconciliation.headStabilizationMs` to `0` for explicit immediate-review behavior.

Review execution concurrency defaults to 4 because reviews share one Codex app-server and one git cache per repo. Tune `reconciliation.maxConcurrentReviews` after watching local load.

## Use with your own agent

For an agent that iterates on review feedback in real time without running PatchRelay's full harness, install the [`ship-pr`](https://github.com/krasnoperov/patchrelay-agents) skill from the companion Claude Code marketplace:

```
/plugin marketplace add krasnoperov/patchrelay-agents
/plugin install ship-pr@patchrelay
```

The skill wraps `review-quill pr status --wait` and `merge-steward pr status --wait` into a blocking-gate workflow with stable exit codes, so the agent only wakes on terminal outcomes (approved / requested-changes / merged / failing-checks).

## Quick start

```bash
pnpm add -g review-quill
review-quill init https://patchrelay.example.com/review
# Fill service.env and install the webhook secret + GitHub App private key.
review-quill repo attach owner/repo
review-quill doctor --repo repo
review-quill service status
review-quill dashboard
```

`init` writes config files and a systemd unit, then prints the webhook URL to configure in GitHub. You still need to install `review-quill-webhook-secret` and `review-quill-github-app-pem` via systemd credentials, or provide the documented environment/file fallbacks. `repo attach` is idempotent: it auto-discovers the default branch and required checks, stores repo-local review doc paths, and reloads the service.

If you want machine review to count toward merge admission, include `review-quill/verdict` in the repository's required checks.

## Everyday commands

```bash
review-quill dashboard                          # live operator UI
review-quill pr status                          # one-PR verdict (inside a git checkout)
review-quill attempts --pr <num>                # review history
review-quill transcript --pr <num>              # visible Codex thread for the latest attempt
review-quill diff --repo <id>                   # debug: what the reviewer would see
review-quill service logs --lines 100
```

Codex owns the full review transcript. Review Quill stores only thread/turn identifiers and bounded attempt outcomes in SQLite; `review-quill transcript` asks the local Review Quill daemon to read its Codex thread. Interrupted webhook receipts are abandoned for reconciliation after 15 minutes, and processed receipts are retained for seven days.

`pr status`, `attempts`, `transcript`, and `transcript-source` auto-resolve `--repo` and `--pr` from the current git checkout. `pr status` supports `--wait --timeout <s> --poll <s>` for blocking until a review attempt terminates. `--wait` continues through failed attempts that the service will retry automatically; plain status reports those attempts as retryable and points to service logs if recovery does not advance. Exit codes:

| Code | Meaning |
|-|-|
| 0 | approved / skipped |
| 2 | declined (changes requested) / errored / cancelled |
| 3 | queued / running / no attempt yet |
| 4 | `--wait` timed out |
| 1 | usage or configuration error |

## Relationship to PatchRelay and Merge Steward

Three services, distinct ownership, GitHub as the shared bus:

- `patchrelay` — feature implementation plus candidate-only integration repair
- `review-quill` — feature review plus integration-preservation checks
- `merge-steward` — queue admission, candidate refs, speculative validation, landing

## Reference

- [review-quill: a strict reviewer for your coding agent](https://blog.krasnoperov.me/posts/review-quill) — background essay and design trade-offs
- [The gates, not the autonomy](https://blog.krasnoperov.me/posts/gates-not-autonomy) — why the reviewer and queue matter no matter who wrote the PR
- [docs/review-quill.md](https://github.com/krasnoperov/patchrelay/blob/main/docs/review-quill.md) — operator reference: GitHub App permissions, public ingress, review context pipeline, full CLI surface, troubleshooting
- [docs/prompting.md](https://github.com/krasnoperov/patchrelay/blob/main/docs/prompting.md) — how the review prompt is composed
- [docs/design-docs/review-quill.md](https://github.com/krasnoperov/patchrelay/blob/main/docs/design-docs/review-quill.md) — design rationale
- [README.md](https://github.com/krasnoperov/patchrelay/blob/main/README.md) — the three-service stack overview

Optional [factory worker profiles](../../docs/factory-profiles.md) use a pinned Git definition. Run `review-quill factory inspect --repo-path <checkout> --commit <sha>` to inspect it before activation.
