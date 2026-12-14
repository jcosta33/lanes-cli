import { createHash } from "node:crypto";
import { basename, resolve } from "node:path";
import { Git } from "./git";
import { LanesError } from "./runtime";
export type Config = {
  base: string;
  provider: "local" | "github";
  repository?: string;
  remote?: string;
  branchPrefix: string;
  worktreeRoot: string;
  owners: string[];
  maxActive: number;
  allowStacking: boolean;
  requiredChecks: string[];
  reviewers: string[];
  approvals: number;
  allowGitHubApprovals: boolean;
  requireResolvedThreads: boolean;
  requirePublication: boolean;
  strategy: "ff-only" | "merge" | "squash" | "rebase";
  cleanup: boolean;
};
const keys = new Set([
  "version",
  "base",
  "provider",
  "repository",
  "remote",
  "branchPrefix",
  "worktreeRoot",
  "owners",
  "maxActive",
  "allowStacking",
  "requiredChecks",
  "reviewers",
  "approvals",
  "allowGitHubApprovals",
  "requireResolvedThreads",
  "requirePublication",
  "strategy",
  "cleanup",
]);
function bad(message: string): never {
  throw new LanesError("INVALID_CONFIG", message);
}
function branch(s: string): boolean {
  return (
    !!s &&
    !s.startsWith("-") &&
    !s.startsWith("/") &&
    !s.endsWith("/") &&
    !s.endsWith(".") &&
    !s.includes("..") &&
    !s.includes("@{") &&
    !/[\x00-\x20\x7f~^:?*\\\[]/.test(s) &&
    !s.split("/").some((p) => !p || p.startsWith(".") || p.endsWith(".lock"))
  );
}
export function parseConfig(text: string, root: string): Config {
  let data: Record<string, unknown>;
  try {
    data = Bun.TOML.parse(text) as Record<string, unknown>;
  } catch {
    return bad("Invalid TOML");
  }
  if (Object.keys(data).some((k) => !keys.has(k)))
    bad("Unknown configuration key");
  if (data.version !== 1) bad("Unsupported configuration version");
  const string = (k: string, def?: string): string => {
    const v = data[k] ?? def;
    if (
      typeof v !== "string" ||
      !v.trim() ||
      v !== v.trim() ||
      /[\x00-\x1f\x7f]/.test(v)
    )
      return bad(`Invalid ${k}`);
    return v;
  };
  const bool = (k: string, def: boolean): boolean => {
    const v = data[k] ?? def;
    if (typeof v !== "boolean") return bad(`Invalid ${k}`);
    return v;
  };
  const num = (k: string, def: number, min: number): number => {
    const v = data[k] ?? def;
    if (typeof v !== "number" || !Number.isSafeInteger(v) || v < min)
      return bad(`Invalid ${k}`);
    return v;
  };
  const list = (k: string, spaces = false): string[] => {
    const v = data[k] ?? [];
    if (
      !Array.isArray(v) ||
      v.some(
        (x) =>
          typeof x !== "string" ||
          !x ||
          x !== x.trim() ||
          /[\x00-\x1f\x7f]/.test(x) ||
          (!spaces && /\s/.test(x)),
      ) ||
      new Set(v).size !== v.length
    )
      return bad(`Invalid ${k}`);
    return v as string[];
  };
  const base = string("base");
  if (!branch(base)) bad("Invalid base branch");
  const provider = string("provider", "local");
  if (provider !== "local" && provider !== "github")
    return bad("Invalid provider");
  const prefix = string("branchPrefix", "lanes/");
  if (!prefix.endsWith("/") || !branch(prefix + "test"))
    bad("Invalid branchPrefix");
  const repository =
    data.repository === undefined ? undefined : string("repository");
  if (
    provider === "github" &&
    (!repository || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
  )
    bad("Invalid GitHub repository");
  if (repository && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository))
    bad("Invalid repository");
  const remote =
    data.remote === undefined
      ? provider === "github"
        ? "origin"
        : undefined
      : string("remote");
  if (remote && !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote))
    bad("Invalid remote");
  const strategy = string(
    "strategy",
    provider === "local" ? "ff-only" : "merge",
  );
  if (
    !["ff-only", "merge", "squash", "rebase"].includes(strategy) ||
    (provider === "local" && strategy !== "ff-only")
  )
    return bad("Invalid strategy for provider");
  const allowGitHubApprovals = bool("allowGitHubApprovals", false);
  const requireResolvedThreads = bool("requireResolvedThreads", false);
  if (provider !== "github" && (allowGitHubApprovals || requireResolvedThreads))
    bad("GitHub review options require the github provider");
  const reviewers = list("reviewers");
  if (
    reviewers.some((x) =>
      provider === "github"
        ? !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(x)
        : x !== x.toLowerCase(),
    )
  )
    bad("Invalid reviewers");
  return {
    base,
    provider,
    repository,
    remote,
    branchPrefix: prefix,
    worktreeRoot: resolve(
      root,
      string("worktreeRoot", `../${basename(root)}-lanes`),
    ),
    owners: list("owners"),
    maxActive: num("maxActive", 20, 1),
    allowStacking: bool("allowStacking", true),
    requiredChecks: list("requiredChecks", true),
    reviewers,
    allowGitHubApprovals,
    requireResolvedThreads,
    approvals: num("approvals", 1, 0),
    requirePublication: bool("requirePublication", provider === "github"),
    strategy: strategy as Config["strategy"],
    cleanup: bool("cleanup", true),
  };
}
export function configTemplate(base: string): string {
  return `version = 1\nbase = ${JSON.stringify(base)}\nprovider = "local"\n`;
}
export async function loadConfig(
  git: Git,
): Promise<{ config: Config; policyDigest: string; policyRef: string }> {
  const result = await git.run([
    "config",
    "--local",
    "--get",
    "lanes.policyRef",
  ]);
  if (result.code === 1)
    throw new LanesError("NO_POLICY", "Set lanes.policyRef with tracks init");
  if (result.code !== 0)
    throw new LanesError("GIT_FAILED", "Cannot read policy ref");
  const ref = result.out.toString("utf8").trim();
  if (!ref.startsWith("refs/heads/") || !branch(ref.slice(11)))
    throw new LanesError("INVALID_POLICY", "Policy ref must be a branch");
  const sha = await git.resolve(ref);
  const tree = await git.exec(["ls-tree", sha, "--", "lanes.toml"]);
  if (!/^100644 blob [0-9a-f]+\tlanes\.toml$/.test(tree))
    throw new LanesError(
      "INVALID_POLICY",
      "Committed lanes.toml must be a regular file",
    );
  const r = await git.run(["show", `${sha}:lanes.toml`]);
  if (r.code)
    throw new LanesError("INVALID_POLICY", "Cannot read committed lanes.toml");
  return {
    config: parseConfig(r.out.toString("utf8"), git.root),
    policyDigest: createHash("sha256").update(r.out).digest("hex"),
    policyRef: ref,
  };
}
export async function actorFor(git: Git, override?: string): Promise<string> {
  const result =
    override === undefined && process.env.LANES_ACTOR === undefined
      ? await git.run(["config", "--get", "user.email"])
      : undefined;
  if (result && result.code !== 0 && result.code !== 1)
    throw new LanesError("GIT_FAILED", "Cannot read actor");
  const actor = (
    override ??
    process.env.LANES_ACTOR ??
    result?.out.toString("utf8") ??
    ""
  )
    .trim()
    .toLowerCase();
  if (!actor || /[\s\x00-\x1f\x7f]/.test(actor))
    throw new LanesError("NO_ACTOR", "Configure a valid actor");
  return actor;
}
