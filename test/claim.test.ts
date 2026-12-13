import { expect, test } from "bun:test";
import {
  mkdtempSync,
  mkdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
  readFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { run } from "../src/core";

test("claim adopts only the exact clean reserved worktree and preserves unrelated work", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lanes-claim-")));
  const repo = join(root, "repo"),
    path = join(root, "repo-lanes", "feature");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) => {
    const p = spawnSync("git", args, {
      cwd,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_TERMINAL_PROMPT: "0",
      },
    });
    if (p.status !== 0) throw new Error(p.stderr);
    return p.stdout.trim();
  };
  try {
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.name", "Tester");
    git(repo, "config", "user.email", "test@example.test");
    writeFileSync(join(repo, "lanes.toml"), 'version=1\nbase="main"\n');
    git(repo, "add", "lanes.toml");
    git(repo, "commit", "-m", "policy");
    git(repo, "config", "lanes.policyRef", "refs/heads/main");
    git(repo, "worktree", "add", "-b", "lanes/feature", path, "main");
    const head = git(path, "rev-parse", "HEAD");
    writeFileSync(join(repo, "unrelated"), "keep");
    const dry = await run(
      { kind: "claim", id: "feature" },
      { cwd: repo, actor: "alice", dryRun: true },
    );
    expect("dryRun" in dry && dry.dryRun).toBe(true);
    expect((await run({ kind: "status" }, { cwd: repo })).lanes).toEqual([]);
    expect(git(path, "rev-parse", "HEAD")).toBe(head);
    const claimed = await run(
      { kind: "claim", id: "feature" },
      { cwd: repo, actor: "alice" },
    );
    expect(claimed.owner).toBe("alice");
    await expect(
      run({ kind: "claim", id: "feature" }, { cwd: repo, actor: "bob" }),
    ).rejects.toThrow();
    await expect(
      run({ kind: "claim", id: "missing" }, { cwd: repo, actor: "alice" }),
    ).rejects.toThrow();
    expect(readFileSync(join(repo, "unrelated"), "utf8")).toBe("keep");
    expect(git(path, "rev-parse", "HEAD")).toBe(head);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("local required publication rejects a changed remote branch", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "lanes-published-")));
  const repo = join(root, "repo");
  const bare = join(root, "remote.git");
  mkdirSync(repo);
  const git = (cwd: string, ...args: string[]) => {
    const result = spawnSync("git", args, { cwd, encoding: "utf8" });
    if (result.status !== 0) throw new Error(result.stderr);
    return result.stdout.trim();
  };
  try {
    git(root, "init", "--bare", bare);
    git(repo, "init", "-b", "main");
    git(repo, "config", "user.name", "Tester");
    git(repo, "config", "user.email", "test@example.test");
    writeFileSync(
      join(repo, "lanes.toml"),
      'version=1\nbase="main"\nremote="origin"\nrequirePublication=true\napprovals=0\n',
    );
    git(repo, "add", "lanes.toml");
    git(repo, "commit", "-m", "policy");
    git(repo, "config", "lanes.policyRef", "refs/heads/main");
    git(repo, "remote", "add", "origin", bare);
    const options = { cwd: repo, actor: "owner" };
    const opened = await run({ kind: "open", id: "feature" }, options);
    writeFileSync(join(opened.path, "file"), "change\n");
    git(opened.path, "add", "file");
    git(opened.path, "commit", "-m", "change");
    await run({ kind: "publish", id: "feature" }, options);
    git(
      root,
      "--git-dir",
      bare,
      "update-ref",
      "refs/heads/lanes/feature",
      git(repo, "rev-parse", "main"),
    );
    await expect(
      run({ kind: "merge", id: "feature" }, options),
    ).rejects.toThrow("Published branch has changed");
    expect(git(repo, "rev-parse", "main")).not.toBe(
      git(opened.path, "rev-parse", "HEAD"),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30000);
