import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";

test("production executable runs Git, policy and state outside the source tree", () => {
  const binary = resolve(
    "dist",
    process.platform === "win32" ? "tracks.exe" : "tracks",
  );
  const dir = mkdtempSync(join(tmpdir(), "tracks-binary-"));
  const path =
    process.platform === "win32"
      ? dirname(
          spawnSync("where", ["git"], { encoding: "utf8" })
            .stdout.trim()
            .split(/\r?\n/)[0]!,
        )
      : "/usr/bin:/bin";
  const env: NodeJS.ProcessEnv = { ...process.env, PATH: path };
  delete env.LANES_ACTOR;
  const invoke = (
    command: string,
    args: string[],
    extraEnv: Record<string, string> = {},
  ) => {
    const result = spawnSync(command, args, {
      cwd: dir,
      encoding: "utf8",
      env: { ...env, ...extraEnv },
    });
    expect(result.status).toBe(0);
    return result.stdout;
  };
  const git = (...args: string[]) => invoke("git", args);
  const tracks = (...args: string[]) =>
    JSON.parse(invoke(binary, ["--json", ...args]));
  try {
    expect(invoke(binary, ["--help"])).toContain("Usage: tracks ");
    git("init", "-b", "main");
    git("config", "user.name", "Smoke");
    git("config", "user.email", "smoke@example.com");
    writeFileSync(join(dir, "file"), "base\n");
    git("add", "file");
    git("commit", "-m", "base");
    expect(tracks("init", "--skip-skill").ok).toBe(true);
    expect(
      existsSync(join(dir, ".agents", "skills", "tracks", "SKILL.md")),
    ).toBe(false);
    git("add", "lanes.toml");
    git("commit", "-m", "policy");
    expect(tracks("doctor").result.ok).toBe(true);
    expect(tracks("status").result.lanes).toEqual([]);
    writeFileSync(join(dir, ".env"), "LANES_ACTOR=from-untrusted-env-file\n");
    expect(tracks("open", "preview", "--dry-run").result.owner).toBe(
      "smoke@example.com",
    );
    expect(
      tracks("open", "preview", "--dry-run", "--actor", "explicit").result
        .owner,
    ).toBe("explicit");
    expect(
      JSON.parse(
        invoke(binary, ["--json", "open", "preview", "--dry-run"], {
          LANES_ACTOR: "environment",
        }),
      ).result.owner,
    ).toBe("environment");
    expect(tracks("open", "smoke").result.id).toBe("smoke");
    expect(tracks("status").result.lanes[0].id).toBe("smoke");
    expect(tracks("readiness", "smoke").result).toMatchObject({
      ready: false,
      requiredApprovals: 1,
      identity: "local-label",
    });
    const { signature } = tracks("review", "smoke").result.evidence;
    tracks(
      "review",
      "smoke",
      "--actor",
      "reviewer",
      "--verdict",
      "approve",
      "--signature",
      signature,
      "--summary",
      JSON.stringify({ scope: "Smoke", checks: "Git" }),
    );
    rmSync(join(dir, ".env"));
    writeFileSync(join(dir, "file"), "uncommitted change");
    expect(tracks("readiness", "smoke").result.blockers).toContain(
      "Base worktree is dirty or advanced",
    );
    writeFileSync(join(dir, "file"), "base\n");
    expect(tracks("readiness", "smoke").result).toMatchObject({
      ready: true,
      blockers: [],
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(dir + "-lanes", { recursive: true, force: true });
  }
}, 30000);
