import { lstat, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { Git } from "./git";
import { actorFor, configTemplate, loadConfig, parseConfig } from "./config";
import { LanesError } from "./runtime";
import { Store } from "./state";
import { skill } from "./skill";
async function safePath(root: string, path: string): Promise<void> {
  const rel = relative(root, path);
  if (rel.startsWith("..") || rel.startsWith(sep))
    throw new LanesError("UNSAFE_PATH", "Path outside repository");
  let cur = root;
  for (const part of rel.split(sep)) {
    cur = join(cur, part);
    try {
      if ((await lstat(cur)).isSymbolicLink())
        throw new LanesError("UNSAFE_PATH", "Symlink in initialization path");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return;
      throw e;
    }
  }
}
async function existing(path: string): Promise<string | undefined> {
  try {
    return await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw e;
  }
}
export async function initialize(
  git: Git,
  options: { base?: string; skipSkill?: boolean; dryRun?: boolean },
): Promise<Record<string, unknown>> {
  const base =
    options.base ??
    ((await git.run(["symbolic-ref", "--quiet", "--short", "HEAD"])).out
      .toString("utf8")
      .trim() ||
      "main");
  parseConfig(configTemplate(base), git.root);
  const ref = `refs/heads/${base}`;
  const configPath = join(git.root, "lanes.toml");
  const skillPath = join(git.root, ".agents", "skills", "lanes", "SKILL.md");
  const perform = async () => {
    await safePath(git.root, configPath);
    if (!options.skipSkill) await safePath(git.root, skillPath);
    const current = await existing(configPath);
    if (current !== undefined) parseConfig(current, git.root);
    const currentSkill = options.skipSkill
      ? undefined
      : await existing(skillPath);
    if (
      currentSkill !== undefined &&
      /^lanes-skill-version:\s*(?!1\s*$)/m.test(currentSkill)
    )
      throw new LanesError("INCOMPATIBLE_SKILL", "Incompatible skill version");
    const policy = (
      await git.run(["config", "--local", "--get", "lanes.policyRef"])
    ).out
      .toString("utf8")
      .trim();
    if (policy && policy !== ref)
      throw new LanesError("POLICY_CONFLICT", "Existing policy ref differs");
    if (!options.dryRun) {
      if (current === undefined)
        await writeFile(configPath, configTemplate(base), { flag: "wx" });
      if (!options.skipSkill && currentSkill === undefined) {
        await mkdir(dirname(skillPath), { recursive: true });
        await safePath(git.root, skillPath);
        await writeFile(skillPath, skill, { flag: "wx" });
      }
      if (!policy)
        await git.exec(["config", "--local", "lanes.policyRef", ref]);
    }
    return {
      base,
      policyRef: ref,
      configCreated: current === undefined,
      skillCreated: !options.skipSkill && currentSkill === undefined,
      dryRun: !!options.dryRun,
    };
  };
  if (options.dryRun) return perform();
  return new Store(git.commonDir, git.signal).locked(async () => perform());
}
export async function doctor(git: Git): Promise<Record<string, unknown>> {
  const issues: string[] = [];
  const version = await git.exec(["--version"]);
  let config;
  try {
    config = await loadConfig(git);
  } catch (e) {
    issues.push(e instanceof Error ? e.message : "Policy unavailable");
  }
  let actor;
  try {
    actor = await actorFor(git);
  } catch (e) {
    issues.push(e instanceof Error ? e.message : "Actor unavailable");
  }
  if (config?.config.provider === "github" && !config.config.repository)
    issues.push("GitHub repository missing");
  return {
    ok: issues.length === 0,
    issues,
    gitVersion: version,
    root: git.root,
    commonDir: git.commonDir,
    actor,
    provider: config?.config.provider,
    policyRef: config?.policyRef,
  };
}
