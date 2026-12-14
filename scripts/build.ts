import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
const executable =
  process.platform === "win32" ? "dist/tracks.exe" : "dist/tracks";
mkdirSync("dist", { recursive: true });
const build = spawnSync(
  process.execPath,
  [
    "build",
    "--compile",
    "--no-compile-autoload-dotenv",
    "--no-compile-autoload-bunfig",
    "src/cli.ts",
    "--outfile",
    executable,
  ],
  { stdio: "inherit" },
);
if (build.status !== 0) process.exit(build.status ?? 1);
if (process.platform === "darwin") {
  const sign = spawnSync("codesign", ["--force", "--sign", "-", executable], {
    stdio: "inherit",
  });
  if (sign.status !== 0) process.exit(sign.status ?? 1);
}
