import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, basename } from "node:path";

// Colors (ANSI escape codes - supported by modern terminals on all platforms)
const RED = "\x1b[0;31m";
const GREEN = "\x1b[0;32m";
const YELLOW = "\x1b[0;33m";
const NC = "\x1b[0m";

export const failedSteps: string[] = [];
export const skippedSteps: string[] = [];

export function error(msg: string): void {
	console.error(`${RED}✗${NC} ${msg}`);
}

export function success(msg: string): void {
	console.log(`${GREEN}✓${NC} ${msg}`);
}

export function warn(msg: string): void {
	console.log(`${YELLOW}!${NC} ${msg}`);
}

export function stepFailed(name: string): void {
	failedSteps.push(name);
}

export function stepSkipped(name: string): void {
	skippedSteps.push(name);
}

export function escapeEnvValue(value: string): string {
	return value
		.replace(/\\/g, "\\\\")
		.replace(/"/g, '\\"')
		.replace(/\$/g, "\\$")
		.replace(/`/g, "\\`")
		.replace(/\n/g, "\\n");
}

export function writeEnvVar(key: string, value: string): string {
	return `${key}="${escapeEnvValue(value)}"`;
}

export function commandExists(name: string): boolean {
	try {
		const cmd = process.platform === "win32" ? `where ${name}` : `command -v ${name}`;
		execSync(cmd, { stdio: "ignore" });
		return true;
	} catch {
		return false;
	}
}

export function acquirePortAllocLock(lockDir: string, timeoutSeconds = 30, staleSeconds = 300): boolean {
	let waited = 0;
	while (true) {
		try {
			mkdirSync(lockDir, { recursive: false });
			// Write PID file
			try {
				writeFileSync(join(lockDir, "pid"), String(process.pid));
			} catch { /* best effort */ }
			return true;
		} catch {
			// Lock exists - check for staleness
			const pidFile = join(lockDir, "pid");
			if (existsSync(pidFile)) {
				try {
					const lockPid = readFileSync(pidFile, "utf-8").trim();
					// Check if PID is still alive
					try {
						process.kill(Number(lockPid), 0);
					} catch {
						// Process is dead, remove stale lock
						warn(`Removing stale port allocation lock held by dead PID ${lockPid}`);
						try { unlinkSync(pidFile); } catch { /* ignore */ }
						try { rmdirSafe(lockDir); } catch { /* ignore */ }
						continue;
					}
				} catch { /* ignore read errors */ }
			}

			// Check age-based staleness
			try {
				const lockStat = statSync(lockDir);
				const ageMs = Date.now() - lockStat.mtimeMs;
				if (ageMs >= staleSeconds * 1000) {
					warn(`Removing stale port allocation lock older than ${staleSeconds}s`);
					try { unlinkSync(join(lockDir, "pid")); } catch { /* ignore */ }
					try { rmdirSafe(lockDir); } catch { /* ignore */ }
					continue;
				}
			} catch { /* ignore stat errors */ }

			if (waited >= timeoutSeconds) {
				error(`Timed out waiting for port allocation lock: ${lockDir}`);
				return false;
			}

			// Sleep 1 second
			execSync(process.platform === "win32" ? "timeout /t 1 /nobreak >nul 2>&1" : "sleep 1", { stdio: "ignore" });
			waited++;
		}
	}
}

function rmdirSafe(dir: string): void {
	try {
		const { rmSync } = require("node:fs");
		rmSync(dir, { recursive: true, force: true });
	} catch {
		/* ignore */
	}
}

export function releasePortAllocLock(lockDir: string): void {
	rmdirSafe(lockDir);
}

export function validateJson(output: string, context: string): boolean {
	if (!output) {
		error(`${context}: Empty output`);
		return false;
	}
	try {
		JSON.parse(output);
		return true;
	} catch {
		error(`${context}: Invalid JSON output`);
		console.error("Raw output:", output);
		return false;
	}
}

export function printSummary(title: string): boolean {
	console.log("");
	console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
	console.log(`📊 ${title} Summary`);
	console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");

	if (failedSteps.length === 0 && skippedSteps.length === 0) {
		console.log(`${GREEN}All steps completed successfully!${NC}`);
	} else {
		if (skippedSteps.length > 0) {
			console.log(`${YELLOW}Skipped steps:${NC}`);
			for (const step of skippedSteps) {
				console.log(`  - ${step}`);
			}
		}
		if (failedSteps.length > 0) {
			console.log(`${RED}Failed steps:${NC}`);
			for (const step of failedSteps) {
				console.log(`  - ${step}`);
			}
		}
	}
	console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");

	return failedSteps.length === 0;
}
