---
workerRole: implement
description: Repair an integration candidate while preserving the approved feature.
---
Use the candidate worktree and immutable Git references supplied by PatchRelay.
Preserve the approved feature's behavior and contracts while composing it with
the prospective base. Publish repairs only to the candidate ref; never rewrite
the approved feature branch. Escalate when the feature itself needs to change.
