import { execSync } from "node:child_process";

// Prevent infinite recursion during postinstall
// electron-builder install-app-deps can trigger nested bun installs
// which would re-run postinstall, spawning hundreds of processes
if (process.env.SUPERSET_POSTINSTALL_RUNNING) {
	process.exit(0);
}
process.env.SUPERSET_POSTINSTALL_RUNNING = "1";

// Run sherif for workspace validation
try {
	execSync("sherif", { stdio: "inherit" });
} catch {
	// sherif may not be installed; non-fatal
}

// Install native dependencies for desktop app
execSync("bun run --filter=@superset/desktop install:deps", {
	stdio: "inherit",
});
