#!/usr/bin/env bun
import { execSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, basename } from "node:path";
import {
	error, success, warn, stepFailed, stepSkipped,
	failedSteps, skippedSteps, commandExists, writeEnvVar,
	acquirePortAllocLock, releasePortAllocLock, validateJson, printSummary,
} from "./lib/common";

// Parse arguments
let removeDevData = false;
for (const arg of process.argv.slice(2)) {
	if (arg === "-f" || arg === "--force") removeDevData = true;
	else if (arg === "-h" || arg === "--help") {
		console.log(`Usage: bun run .superset/teardown.ts [options]

Options:
  -f, --force    Remove superset-dev-data/ in current workspace
  -h, --help     Show this help message`);
		process.exit(0);
	} else {
		error(`Unknown argument: ${arg}`);
		process.exit(1);
	}
}

let workspaceEnvLoaded = false;
const rootPath = process.env.SUPERSET_ROOT_PATH || "";

function loadEnvFile(filePath: string): void {
	const content = readFileSync(filePath, "utf-8");
	for (const line of content.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eqIdx = trimmed.indexOf("=");
		if (eqIdx === -1) continue;
		const key = trimmed.slice(0, eqIdx).trim();
		let value = trimmed.slice(eqIdx + 1).trim();
		if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
			value = value.slice(1, -1);
		}
		process.env[key] = value;
	}
}

function stepLoadEnv(): boolean {
	console.log("📂 Loading environment variables...");
	let sourcedAny = false;
	if (rootPath && existsSync(join(rootPath, ".env"))) {
		loadEnvFile(join(rootPath, ".env"));
		sourcedAny = true;
	}
	if (existsSync(".env")) {
		loadEnvFile(".env");
		sourcedAny = true;
		workspaceEnvLoaded = true;
	}
	if (!sourcedAny) {
		warn("No .env file found; using existing environment");
		stepSkipped("env sourcing (no .env files found)");
		return true;
	}
	success("Environment variables loaded");
	if (!workspaceEnvLoaded) {
		warn("Workspace .env not found in current directory; teardown will skip workspace-specific cleanup");
	}
	return true;
}

function stepCheckDependencies(): boolean {
	console.log("🔍 Checking dependencies...");
	const missing: string[] = [];
	if (!commandExists("neonctl")) missing.push("neonctl");
	if (!commandExists("docker")) missing.push("docker");
	if (missing.length > 0) {
		warn(`Missing optional dependencies (some steps may be skipped): ${missing.join(", ")}`);
	}
	success("Dependency check complete");
	return true;
}

function stepStopElectric(): boolean {
	console.log("⚡ Stopping Electric SQL container...");
	if (!commandExists("docker")) {
		warn("Docker not available, skipping");
		stepSkipped("electric (docker missing)");
		return true;
	}

	const wsName = process.env.SUPERSET_WORKSPACE_NAME || basename(process.cwd());
	const containerSuffix = wsName.toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/-+/g, "-").replace(/^-/, "").replace(/-$/, "");
	const defaultContainer = `superset-electric-${containerSuffix}`.slice(0, 64);
	const electricContainer = process.env.ELECTRIC_CONTAINER || defaultContainer;

	try {
		const containers = execSync("docker ps -a --format '{{.Names}}'", { encoding: "utf-8" });
		if (containers.split("\n").some((n) => n.trim() === electricContainer)) {
			try { execSync(`docker stop "${electricContainer}"`, { stdio: "ignore" }); } catch { /* ignore */ }
			try { execSync(`docker rm "${electricContainer}"`, { stdio: "ignore" }); } catch { /* ignore */ }
			success(`Electric container stopped: ${electricContainer}`);
		} else {
			warn(`Electric container '${electricContainer}' not found or already removed`);
		}
	} catch {
		warn("Failed to check Docker containers");
	}
	return true;
}

function stepDeleteNeonBranch(): boolean {
	console.log("🗄️  Deleting Neon branch...");
	if (!commandExists("neonctl")) {
		warn("neonctl not available, skipping");
		stepSkipped("neon (neonctl missing)");
		return true;
	}

	const neonProjectId = process.env.NEON_PROJECT_ID || "";
	if (!neonProjectId) {
		warn("NEON_PROJECT_ID not set, skipping");
		stepSkipped("neon (NEON_PROJECT_ID not set)");
		return true;
	}

	if (!workspaceEnvLoaded) {
		warn("Workspace .env not loaded, skipping branch deletion");
		stepSkipped("neon (workspace .env missing)");
		return true;
	}

	const branchId = process.env.NEON_BRANCH_ID || "";
	if (!branchId) {
		warn("No NEON_BRANCH_ID found in workspace .env");
		stepSkipped("neon (NEON_BRANCH_ID not set)");
		return true;
	}

	const wsName = process.env.SUPERSET_WORKSPACE_NAME || basename(process.cwd());

	try {
		execSync(`neonctl branches get "${branchId}" --project-id "${neonProjectId}"`, { stdio: "ignore" });
	} catch {
		warn(`Neon branch not found or already deleted: ${wsName} (${branchId})`);
		return true;
	}

	try {
		execSync(`neonctl branches delete "${branchId}" --project-id "${neonProjectId}" --force`, { stdio: "ignore" });
		success(`Neon branch deleted: ${wsName} (${branchId})`);
	} catch {
		error(`Failed to delete Neon branch: ${wsName} (${branchId})`);
		return false;
	}
	return true;
}

function stepDeallocatePort(): boolean {
	console.log("🔌 Deallocating port base...");
	const allocFile = join(homedir(), ".superset", "port-allocations.json");
	const lockDir = join(homedir(), ".superset", "port-allocations.lock");

	if (!existsSync(allocFile)) {
		warn("No port allocations file found, skipping");
		stepSkipped("Deallocate port (no allocations file)");
		return true;
	}

	if (!acquirePortAllocLock(lockDir)) return false;

	try {
		const alloc = JSON.parse(readFileSync(allocFile, "utf-8")) as Record<string, number>;
		const key = process.cwd();
		if (alloc[key] === undefined) {
			warn(`No port allocation found for ${key}`);
			stepSkipped("Deallocate port (no allocation for this workspace)");
			return true;
		}

		const portBase = alloc[key];
		delete alloc[key];
		writeFileSync(allocFile, JSON.stringify(alloc, null, 2));
		success(`Deallocated port base ${portBase} for ${key}`);
		return true;
	} finally {
		releasePortAllocLock(lockDir);
	}
}

function stepRemoveDevData(): boolean {
	const devDataDir = "superset-dev-data";
	if (!removeDevData) {
		stepSkipped("Remove superset-dev-data (flag not set)");
		return true;
	}
	console.log(`🗑️  Removing ${devDataDir}/...`);
	if (!existsSync(devDataDir)) {
		warn(`${devDataDir}/ not found, skipping`);
		stepSkipped("Remove superset-dev-data (not found)");
		return true;
	}
	try {
		rmSync(devDataDir, { recursive: true, force: true });
		success(`Removed ${devDataDir}/`);
		return true;
	} catch {
		error(`Failed to remove ${devDataDir}/`);
		return false;
	}
}

// Main
console.log("🧹 Tearing down Superset workspace...");
console.log("");

if (!stepLoadEnv()) stepFailed("Load environment variables");
stepCheckDependencies();
if (!stepStopElectric()) stepFailed("Stop Electric SQL");
if (!stepDeleteNeonBranch()) stepFailed("Delete Neon branch");
if (!stepDeallocatePort()) stepFailed("Deallocate port base");
if (!stepRemoveDevData()) stepFailed("Remove superset-dev-data");

const allPassed = printSummary("Teardown");
process.exit(allPassed ? 0 : 1);
