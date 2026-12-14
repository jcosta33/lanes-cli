import { test, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, dirname } from "node:path";

test("production executable runs Git, policy and state outside the source tree", () => {
  const binary = resolve(
    "dist",
    process.platform === "win32" ? "lanes.exe" : "lanes",
  );
  const dir = mkdtempSync(join(tmpdir(), "lanes-binary-"));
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
  const lanes = (...args: string[]) =>
    JSON.parse(invoke(binary, ["--json", ...args]));
  try {
    git("init", "-b", "main");
    git("config", "user.name", "Smoke");
    git("config", "user.email", "smoke@example.com");
    writeFileSync(join(dir, "file"), "base\n");
    git("add", "file");
    git("commit", "-m", "base");
    expect(lanes("init", "--skip-skill").ok).toBe(true);
    expect(
      existsSync(join(dir, ".agents", "skills", "lanes", "SKILL.md")),
    ).toBe(false);
    git("add", "lanes.toml");
    git("commit", "-m", "policy");
    expect(lanes("doctor").result.ok).toBe(true);
    expect(lanes("status").result.lanes).toEqual([]);
    writeFileSync(join(dir, ".env"), "LANES_ACTOR=from-untrusted-env-file\n");
    expect(lanes("open", "preview", "--dry-run").result.owner).toBe(
      "smoke@example.com",
    );
    expect(
      lanes("open", "preview", "--dry-run", "--actor", "explicit").result.owner,
    ).toBe("explicit");
    expect(
      JSON.parse(
        invoke(binary, ["--json", "open", "preview", "--dry-run"], {
          LANES_ACTOR: "environment",
        }),
      ).result.owner,
    ).toBe("environment");
    expect(lanes("open", "smoke").result.id).toBe("smoke");
    expect(lanes("status").result.lanes[0].id).toBe("smoke");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(dir + "-lanes", { recursive: true, force: true });
  }
}, 30000);
