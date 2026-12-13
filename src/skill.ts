export const skill = `---
name: lanes
description: Use when operating the lanes delivery tool in a repository.
---
<!-- lanes-skill-version: 1 -->

# Lanes

Use the standalone \`lanes\` executable and Git. Start with \`lanes --help\`, \`lanes doctor\`, and \`lanes status --json\`. Report the observed result, revision, and any blocker; do not claim an operation succeeded from a preview.

## Policy and identity

Run \`lanes init [--base BRANCH] [--skip-skill]\` to create missing configuration and, unless skipped, install this skill. Review and commit \`lanes.toml\` on the policy branch before using the lifecycle commands. Rules come from the committed file on the local Git setting \`lanes.policyRef\`, not the worktree copy. Protect that branch as trusted policy. Repeat init preserves existing files. Credentials belong in the environment, not the configuration.

The actor is \`--actor ACTOR\`, then \`LANES_ACTOR\`, then Git user.email. The owner opens and manages a lane; an independent eligible reviewer reviews it. GitHub review uses the authenticated GitHub account, which must differ from the PR author. Follow the configured owners, reviewers, approval count, checks, and provider requirements.

## Work and review

1. Inspect status and use \`lanes open ID [--parent ID]\` to reserve a lowercase slug, branch, and worktree. Use \`lanes claim ID\` to verify ownership and checkout, or safely adopt an eligible existing clean checkout at the configured branch and path. Work and commit in that worktree.
2. For a stacked lane, track the parent shown in status. Run \`lanes sync ID\` when its target moves; sync integrates the current parent or base and invalidates stale reviews. Resolve or abort a conflicted sync and use recovery before continuing. A parent must merge before its child.
3. For publication, use \`lanes publish ID [--title TITLE] [--body BODY]\`. GitHub PRs are drafts; inspect the PR and mark it ready in GitHub when appropriate. Local publication requires a configured remote. Check the reported publication and current PR identity and revisions.
4. Prepare review with \`lanes review ID --json\`. Its success envelope is \`{"ok":true,"result":{"evidence":{"head":"…","base":"…","mergeBase":"…","patchDigest":"…","signature":"…"},"patch":"…"}}\`. An independent reviewer inspects the patch and exact revisions, then submits \`lanes review ID --verdict approve|request-changes --signature SHA [--body BODY]\`, using \`result.evidence.signature\`. A changed head, target, patch, or policy requires fresh evidence and review.
5. Run \`lanes checks ID\` and inspect every required check, then preview \`lanes merge ID --dry-run\`. Merge only with current required approvals, passing checks, integrated target, and any required publication. GitHub also checks PR readiness and branch protection. Use \`lanes merge ID\` and verify the reported result.
6. Preview \`lanes cleanup ID --dry-run\`. Cleanup requires a recorded merge, the owner, a clean checkout at the merged source, no pending operation, no active descendants, and enabled cleanup. Run \`lanes cleanup ID\` only when eligible; preserve unfinished and unrelated work.

All commands accept \`--repo PATH\`, \`--actor ACTOR\`, \`--json\`, \`--dry-run\`, and \`--non-interactive\`; commands do not prompt. Preview before changes and check its limitations: a GitHub sync preview uses the cached target and does not fetch. JSON success uses \`ok\` and \`result\`; errors use \`ok: false\` and \`error\` and exit nonzero.

## Recovery

If interrupted or refused because an operation is pending, inspect \`lanes status --json\` and run \`lanes recover --dry-run\`, then \`lanes recover\` when its reconciliation is safe. A refusal or unknown outcome is a blocker, not permission to retry blindly or delete state. Inspect the worktree, Git and hosting result; preserve evidence and report what remains uncertain. The lane owner can reconcile pending operations; an eligible reviewer can reconcile their own pending review.
`;
