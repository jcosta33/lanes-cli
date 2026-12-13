import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
mkdirSync("dist", { recursive: true });
for (const [source, target] of [
  ["experiments/standalone.ts", "dist/standalone-probe"],
  ["experiments/ink.tsx", "dist/ink-probe"],
]) {
  const result = spawnSync(
    process.execPath,
    ["build", "--compile", source!, "--outfile", target!],
    { stdio: "inherit" },
  );
  if (result.status !== 0) process.exit(result.status ?? 1);
  if (process.platform === "darwin") {
    const sign = spawnSync("codesign", ["--force", "--sign", "-", target!], {
      stdio: "inherit",
    });
    if (sign.status !== 0) process.exit(sign.status ?? 1);
  }
}
for (const script of [
  "experiments/standalone_probe.py",
  "experiments/pty_probe.py",
]) {
  const result = spawnSync("python3", [script], { stdio: "inherit" });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
