# lanes

`lanes` manages isolated Git worktrees and delivery evidence. Users need Git and the standalone executable. Builds require Bun and the local development dependencies. Run `npm ci`, `npm run check`, `npm test`, and `npm run build`; the executable is `dist/lanes` (`dist/lanes.exe` on Windows). Native CI is configured for macOS, Linux and Windows; see the actual workflow runs for platform results. Local verification is limited to the host on which it ran.

## Local example

This POSIX example creates a disposable repository, commits a lane change, prepares review evidence, records a separate review, and merges it. Replace `LANES` with the absolute executable path.

```sh
LANES=/absolute/path/to/lanes
DEMO=$(mktemp -d)
cd "$DEMO"
git init -b main
git config user.name 'Example Owner'
git config user.email owner@example.com
printf 'base\n' > file.txt
git add file.txt && git commit -m base
"$LANES" init --base main
git add lanes.toml .agents/skills/lanes/SKILL.md
git commit -m 'Configure lanes'
"$LANES" open example
"$LANES" claim example
WORKTREE="$(dirname "$DEMO")/$(basename "$DEMO")-lanes/example"
printf 'change\n' >> "$WORKTREE/file.txt"
git -C "$WORKTREE" add file.txt
git -C "$WORKTREE" commit -m 'Example change'
"$LANES" review example
# An independent reviewer inspects the complete patch before approving.
SIGNATURE=$("$LANES" review example --json | python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["evidence"]["signature"])')
"$LANES" review example --actor reviewer@example.com --verdict approve --signature "$SIGNATURE"
"$LANES" checks example
"$LANES" merge example
"$LANES" cleanup example
"$LANES" status --json
```

Use `lanes --help` for the complete command list. All commands accept `--repo PATH`, `--actor ACTOR`, `--json`, `--dry-run`, and `--non-interactive`. No command prompts. JSON results have `{ "ok": true, "result": ... }`; errors have `{ "ok": false, "error": { "code", "message", "details" } }` and a nonzero exit. Review output contains the patch and signature; supply that signature with `lanes review ID --verdict approve --signature SHA` after independent review. Operations bind evidence to revisions and policy; repeat review after changes.

## Policy and state

`init` writes a minimal version 1 TOML file and installs the skill unless `--skip-skill` is supplied. It preserves existing files. Commit the configuration on the policy branch before other commands. The local Git setting `lanes.policyRef` identifies that branch; rules are loaded from its committed `lanes.toml`, not uncommitted changes. Protect that branch according to your project's trust requirements.

The following is an explicit local configuration example:

```toml
version = 1
base = "main"
provider = "local"
branchPrefix = "lanes/"
worktreeRoot = "../my-project-lanes"
owners = []
maxActive = 20
allowStacking = true
requiredChecks = ["clean-worktree", "target-current"]
reviewers = []
approvals = 1
requirePublication = false
strategy = "ff-only"
cleanup = true
```

For GitHub set `provider = "github"`, `repository = "owner/repo"`, `remote = "origin"`, `requirePublication = true`, and a GitHub merge `strategy` (`merge`, `squash`, or `rebase`). Supply `GH_TOKEN` or `GITHUB_TOKEN` in the environment with repository permissions for pull requests, checks and branch protection. Git transport authentication is configured separately with Git. GitHub is authoritative for hosted status and merge eligibility. New pull requests are drafts; mark them ready in GitHub. GitHub merge requires classic branch protection with strict up-to-date checks and administrator enforcement, and at least one required context. `LANES_GITHUB_API_URL` accepts an explicit loopback HTTP service for tests; production uses GitHub. Loopback tests can use `LANES_GITHUB_TEST_TOKEN`; real GitHub tokens are not sent to loopback. The local provider merges fast-forward only. Local built-in checks are `clean-worktree` and `target-current`.

Configuration is committed project policy. Git identity or `--actor` identifies the operator; credentials stay in the environment. Mutable state is stored under the Git common directory, separate from policy and worktrees. `lanes recover` reconciles a pending operation; inspect its result before continuing. `claim` can adopt an existing clean checkout at the configured managed path and branch when its base is integrated; the first safe claim reserves ownership. `cleanup` refuses work that is not eligible. Preserve unfinished work, dependent lanes, and dirty worktrees. For rollback, stop operations, preserve the Git common directory and worktrees, and remove the executable only after confirming no pending work needs recovery. Other providers, a production TUI and background services are not included.

Local actors are cooperative labels, not authentication. Direct Git changes outside lanes can race its checks; GitHub merge uses the expected head and strict base protection, but depends on the hosting service enforcing that protection.

GitHub conditions merge on the head only; a concurrent base change can take effect before it is detected. Lanes verifies the immutable result against the reviewed base, head, strategy and live base ancestry before recording completion. Rebase requires a nonempty linear series without empty commits. If a destination changes or a merge result does not match, recovery retains the journal; inspect the original destination and evidence before resolving it.

Review evidence uses UTF-8 patch text when lossless; otherwise `patchEncoding: "base64"` identifies exact patch bytes encoded in `patch`.
