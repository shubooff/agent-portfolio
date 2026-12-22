// Installs the git hooks after `pnpm install`. Skipped outside a git checkout, such as a downloaded
// ZIP, where lefthook would fail the whole install.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";

if (existsSync(".git")) {
  const { status } = spawnSync("lefthook", ["install"], { stdio: "inherit", shell: true });
  process.exit(status ?? 1);
}
