import { spawnSync } from "node:child_process";

// Wrapper for biome check that fails on ANY diagnostic (info, warn, or error)
const args = process.argv.slice(2);
const result = spawnSync("bunx", ["biome", "check", ...args], {
	stdio: ["inherit", "pipe", "pipe"],
	shell: true,
});

const output =
	(result.stdout?.toString() || "") + (result.stderr?.toString() || "");
process.stdout.write(output);

// Check if there are any diagnostics (errors, warnings, or infos)
if (/Found \d+ (error|info|warning)/.test(output)) {
	process.exit(1);
}

process.exit(result.status ?? 0);
