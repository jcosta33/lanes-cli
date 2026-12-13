import { test, expect } from "bun:test";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { discoverGit } from "../src/git";
import { initialize } from "../src/bootstrap";
import { loadConfig } from "../src/config";
import { Store } from "../src/state";
async function repo() {
  const dir = await mkdtemp(join(tmpdir(), "lanes-test-"));
  const git = (...args: string[]) => {
    const p = spawnSync("git", args, {
      cwd: dir,
      env: {
        ...process.env,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
      },
      encoding: "utf8",
    });
    if (p.status !== 0) throw Error(p.stderr);
  };
  git("init", "-b", "main");
  git("config", "user.email", "test@example.test");
  git("config", "user.name", "Test");
  return { dir, git };
}
test("init dry run, repeat, and committed trusted policy", async () => {
  const { dir, git } = await repo();
  try {
    const g = await discoverGit(dir);
    await initialize(g, { dryRun: true });
    expect(await Bun.file(join(dir, "lanes.toml")).exists()).toBe(false);
    expect(
      await Bun.file(join(g.commonDir, "lanes", "state.sqlite")).exists(),
    ).toBe(false);
    await initialize(g, {});
    await initialize(g, {});
    git("add", "lanes.toml");
    git("commit", "-m", "policy");
    await writeFile(join(dir, "lanes.toml"), "version = 99\n");
    expect((await loadConfig(g)).config.base).toBe("main");
    await expect(initialize(g, {})).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("init refuses symlink ancestors", async () => {
  const { dir } = await repo();
  const other = await mkdtemp(join(tmpdir(), "lanes-out-"));
  try {
    await symlink(other, join(dir, ".agents"));
    const g = await discoverGit(dir);
    await expect(initialize(g, {})).rejects.toThrow("Symlink");
    expect(
      await Bun.file(join(other, "skills", "lanes", "SKILL.md")).exists(),
    ).toBe(false);
  } finally {
    await rm(dir, { recursive: true, force: true });
    await rm(other, { recursive: true, force: true });
  }
});
test("store serializes and persists across instances", async () => {
  const { dir } = await repo();
  try {
    const g = await discoverGit(dir);
    const a = new Store(g.commonDir);
    const b = new Store(g.commonDir);
    const sequence: string[] = [];
    await Promise.all([
      a.locked(async (s, save) => {
        sequence.push("a");
        await new Promise((r) => setTimeout(r, 75));
        s.lanes.one = {
          id: "one",
          branch: "one",
          path: "/tmp/one",
          owner: "a",
          target: { ref: "main", sha: "abc" },
          phase: "active",
          reviews: [],
        };
        save();
        sequence.push("a done");
      }),
      b.locked(async (s) => {
        sequence.push("b");
        expect(s.lanes.one?.id).toBe("one");
      }),
    ]);
    expect(sequence).toEqual(["a", "a done", "b"]);
    expect(a.read().lanes.one?.owner).toBe("a");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("config accepts check names with spaces and rejects invalid strategy", async () => {
  const { parseConfig } = await import("../src/config");
  expect(
    parseConfig(
      'version=1\nbase="main"\nrequiredChecks=["Build and test"]\nreviewers=["reviewer@example.test"]',
      "/tmp/project",
    ).requiredChecks,
  ).toEqual(["Build and test"]);
  expect(() =>
    parseConfig('version=1\nbase="main"\nstrategy="rebase"', "/tmp/project"),
  ).toThrow();
});
test("clean fails closed when Git cannot inspect a worktree", async () => {
  const { dir } = await repo();
  try {
    const g = await discoverGit(dir);
    await expect(g.clean(join(dir, "missing"))).rejects.toThrow();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
