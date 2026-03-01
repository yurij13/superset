#!/usr/bin/env bun
import { execSync } from "node:child_process";
import {
	copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync, rmSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, basename, dirname, resolve } from "node:path";
import {
	error, success, warn, stepFailed, stepSkipped,
	failedSteps, skippedSteps, commandExists, writeEnvVar,
	acquirePortAllocLock, releasePortAllocLock, validateJson, printSummary,
} from "./lib/common";

// Parse arguments
let forceOverwrite = false;
let setupLocalMcp = false;
for (const arg of process.argv.slice(2)) {
	if (arg === "-f" || arg === "--force") forceOverwrite = true;
	else if (arg === "-m" || arg === "--mcp") setupLocalMcp = true;
	else if (arg === "-h" || arg === "--help") {
		console.log(`Usage: bun run .superset/setup.ts [options]

Options:
  -f, --force    Reset superset-dev-data/ before seeding local DB
  -m, --mcp      Add superset-local MCP entry to .mcp.json
  -h, --help     Show this help message`);
		process.exit(0);
	} else {
		error(`Unknown argument: ${arg}`);
		process.exit(1);
	}
}

// State
let branchId = "";
let directUrl = "";
let pooledUrl = "";
let workspaceName = "";
let electricContainer = "";
let electricPort = 0;
let electricUrl = "";
let electricSecret = "";
let supersetPortBase = 0;

const rootPath = process.env.SUPERSET_ROOT_PATH || "";

function stepLoadEnv(): boolean {
	console.log("📂 Loading environment variables...");
	if (!rootPath) { error("SUPERSET_ROOT_PATH not set"); return false; }
	const envPath = join(rootPath, ".env");
	if (!existsSync(envPath)) { error(`Root .env file not found at ${envPath}`); return false; }
	// Load .env manually
	const envContent = readFileSync(envPath, "utf-8");
	for (const line of envContent.split("\n")) {
		const trimmed = line.trim();
		if (!trimmed || trimmed.startsWith("#")) continue;
		const eqIdx = trimmed.indexOf("=");
		if (eqIdx === -1) continue;
		const key = trimmed.slice(0, eqIdx).trim();
		let value = trimmed.slice(eqIdx + 1).trim();
		// Remove surrounding quotes
		if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
			value = value.slice(1, -1);
		}
		process.env[key] = value;
	}
	success("Environment variables loaded");
	return true;
}

function stepCheckDependencies(): boolean {
	console.log("🔍 Checking dependencies...");
	const missing: string[] = [];
	if (!commandExists("bun")) missing.push("bun (Install from https://bun.sh)");
	if (!commandExists("neonctl")) missing.push("neonctl (Run: npm install -g neonctl)");
	if (!commandExists("docker")) missing.push("docker (Install from https://docker.com)");
	if (!commandExists("caddy")) {
		const installHint = process.platform === "darwin" ? "brew install caddy && caddy trust" : "https://caddyserver.com/docs/install";
		warn(`caddy not found — HTTP/2 proxy for Electric won't work (Install: ${installHint})`);
	}
	if (missing.length > 0) {
		error("Missing dependencies:");
		for (const dep of missing) console.log(`  - ${dep}`);
		return false;
	}
	success("All dependencies found");
	return true;
}

function stepInstallDependencies(): boolean {
	console.log("📥 Installing dependencies...");
	if (!commandExists("bun")) { error("Bun not available"); return false; }
	try {
		execSync("bun install", { stdio: "inherit" });
		success("Dependencies installed");
		return true;
	} catch {
		error("Failed to install dependencies");
		return false;
	}
}

function stepSetupNeonBranch(): boolean {
	console.log("🗄️  Setting up Neon branch...");
	const neonProjectId = process.env.NEON_PROJECT_ID || "";
	if (!neonProjectId) { error("NEON_PROJECT_ID environment variable is required"); return false; }
	if (!commandExists("neonctl")) { error("neonctl not available"); return false; }

	workspaceName = process.env.SUPERSET_WORKSPACE_NAME || basename(process.cwd());

	// Check if branch already exists
	let branchesOutput: string;
	try {
		branchesOutput = execSync(`neonctl branches list --project-id "${neonProjectId}" --output json`, { encoding: "utf-8" });
	} catch {
		error("Failed to list Neon branches");
		return false;
	}

	if (!validateJson(branchesOutput, "Neon branches list")) return false;

	const branches = JSON.parse(branchesOutput);
	const existing = (branches as Array<{ name: string; id: string }>).find((b) => b.name === workspaceName);

	if (existing) {
		console.log("  Using existing Neon branch...");
		branchId = existing.id;
	} else {
		console.log("  Creating new Neon branch...");
		let neonOutput: string;
		try {
			neonOutput = execSync(
				`neonctl branches create --project-id "${neonProjectId}" --name "${workspaceName}" --output json`,
				{ encoding: "utf-8" },
			);
		} catch {
			error("Failed to create Neon branch");
			return false;
		}
		if (!validateJson(neonOutput, "Neon branch creation")) return false;
		const result = JSON.parse(neonOutput);
		branchId = result.branch?.id || result.id || "";
		if (!branchId) {
			error("Branch ID not found in neonctl response");
			return false;
		}
	}

	// Get connection strings
	try {
		directUrl = execSync(
			`neonctl connection-string "${branchId}" --project-id "${neonProjectId}" --role-name neondb_owner`,
			{ encoding: "utf-8" },
		).trim();
	} catch {
		error("Failed to get direct connection string");
		return false;
	}

	try {
		pooledUrl = execSync(
			`neonctl connection-string "${branchId}" --project-id "${neonProjectId}" --role-name neondb_owner --pooled`,
			{ encoding: "utf-8" },
		).trim();
	} catch {
		error("Failed to get pooled connection string");
		return false;
	}

	success(`Neon branch ready: ${workspaceName}`);
	return true;
}

function allocatePortBase(): boolean {
	const supersetDir = join(homedir(), ".superset");
	const allocFile = join(supersetDir, "port-allocations.json");
	const lockDir = join(supersetDir, "port-allocations.lock");
	const start = 3000;
	const range = 20;

	mkdirSync(supersetDir, { recursive: true });
	if (!existsSync(allocFile)) writeFileSync(allocFile, "{}");

	if (!acquirePortAllocLock(lockDir)) return false;

	try {
		const alloc = JSON.parse(readFileSync(allocFile, "utf-8")) as Record<string, number>;
		const key = process.cwd();
		if (alloc[key] !== undefined) {
			supersetPortBase = alloc[key];
			return true;
		}

		const used = new Set(Object.values(alloc));
		let candidate = start;
		while (used.has(candidate)) candidate += range;

		alloc[key] = candidate;
		writeFileSync(allocFile, JSON.stringify(alloc, null, 2));
		supersetPortBase = candidate;
		return true;
	} finally {
		releasePortAllocLock(lockDir);
	}
}

function stepSeedLocalDb(): boolean {
	console.log("💾 Seeding local DB into superset-dev-data/...");
	const sourceDb = join(homedir(), ".superset", "local.db");
	const devDataDir = "superset-dev-data";
	const destDb = join(devDataDir, "local.db");

	if (forceOverwrite && existsSync(devDataDir)) {
		warn(`Force overwrite enabled — removing existing ${devDataDir}/`);
		rmSync(devDataDir, { recursive: true, force: true });
	}

	if (!existsSync(sourceDb)) {
		warn(`No source local.db found at ${sourceDb} — skipping`);
		stepSkipped("Seed local DB (no source DB)");
		return true;
	}

	if (existsSync(destDb) && !forceOverwrite) {
		warn(`Destination DB already exists at ${destDb} — skipping (use -f/--force)`);
		stepSkipped("Seed local DB (already exists)");
		return true;
	}

	mkdirSync(devDataDir, { recursive: true });
	for (const ext of ["", "-shm", "-wal"]) {
		const src = `${sourceDb}${ext}`;
		const dst = `${destDb}${ext}`;
		if (existsSync(src)) copyFileSync(src, dst);
	}

	if (commandExists("sqlite3")) {
		try { execSync(`sqlite3 "${destDb}" "PRAGMA wal_checkpoint(TRUNCATE);"`, { stdio: "ignore" }); } catch { /* ignore */ }
	}

	success(`Local DB seeded from ${sourceDb}`);
	return true;
}

function stepSeedAuthToken(): boolean {
	console.log("🔑 Seeding auth token into superset-dev-data/...");
	const sourceToken = join(homedir(), ".superset", "auth-token.enc");
	const devDataDir = "superset-dev-data";
	const destToken = join(devDataDir, "auth-token.enc");

	if (!existsSync(sourceToken)) {
		warn(`No auth token found at ${sourceToken} — skipping`);
		stepSkipped("Seed auth token (no source token)");
		return true;
	}

	mkdirSync(devDataDir, { recursive: true });

	if (existsSync(destToken) && !forceOverwrite) {
		warn(`Auth token already exists at ${destToken} — skipping (use -f/--force)`);
		stepSkipped("Seed auth token (already exists)");
		return true;
	}

	copyFileSync(sourceToken, destToken);
	success(`Auth token seeded from ${sourceToken}`);
	return true;
}

function stepStartElectric(): boolean {
	console.log("⚡ Starting Electric SQL container...");
	if (!commandExists("docker")) { error("Docker not available"); return false; }
	if (!directUrl) { error("Database URL not available"); return false; }

	workspaceName = workspaceName || basename(process.cwd());
	const containerSuffix = workspaceName.toLowerCase().replace(/[^a-z0-9._-]/g, "-").replace(/-+/g, "-").replace(/^-/, "").replace(/-$/, "");
	electricContainer = `superset-electric-${containerSuffix}`.slice(0, 64);
	electricSecret = process.env.ELECTRIC_SECRET || "local_electric_dev_secret";

	if (!supersetPortBase) { error("SUPERSET_PORT_BASE not set before starting Electric"); return false; }
	electricPort = supersetPortBase + 9;

	// Stop existing container
	try {
		const containers = execSync("docker ps -a --format '{{.Names}}'", { encoding: "utf-8" });
		if (containers.split("\n").some((n) => n.trim() === electricContainer)) {
			console.log("  Stopping existing container...");
			try { execSync(`docker stop "${electricContainer}"`, { stdio: "ignore" }); } catch { /* ignore */ }
			try { execSync(`docker rm "${electricContainer}"`, { stdio: "ignore" }); } catch { /* ignore */ }
		}
	} catch { /* ignore */ }

	try {
		execSync(
			`docker run -d --name "${electricContainer}" -p ${electricPort}:3000 -e DATABASE_URL="${directUrl}" -e ELECTRIC_SECRET="${electricSecret}" electricsql/electric:latest`,
			{ stdio: "ignore" },
		);
	} catch {
		error("Failed to start Electric container");
		return false;
	}

	// Wait for Electric to be ready
	console.log(`  Waiting for Electric to be ready on port ${electricPort}...`);
	let ready = false;
	for (let i = 1; i <= 60; i++) {
		try {
			const curlCmd = process.platform === "win32" ? "curl.exe" : "curl";
			const resp = execSync(`${curlCmd} -fsS "http://localhost:${electricPort}/v1/health"`, { encoding: "utf-8", timeout: 3000 });
			const status = JSON.parse(resp)?.status;
			if (status === "active") { ready = true; break; }
		} catch { /* not ready yet */ }
		if (i % 10 === 0) console.log(`  Electric not yet active (attempt ${i}/60)`);
		execSync(process.platform === "win32" ? "timeout /t 1 /nobreak >nul 2>&1" : "sleep 1", { stdio: "ignore" });
	}

	if (!ready) {
		error(`Electric failed to become active within 60s. Check logs: docker logs ${electricContainer}`);
		return false;
	}

	electricUrl = `http://localhost:${electricPort}/v1/shape`;
	success(`Electric SQL running at ${electricUrl}`);
	return true;
}

function stepWriteEnv(): boolean {
	console.log("📝 Writing .env file...");
	if (!rootPath || !existsSync(join(rootPath, ".env"))) { error("Root .env file not available"); return false; }

	// Copy root .env
	copyFileSync(join(rootPath, ".env"), ".env");

	const BASE = supersetPortBase;
	const ports = {
		WEB_PORT: BASE, API_PORT: BASE + 1, MARKETING_PORT: BASE + 2, ADMIN_PORT: BASE + 3,
		DOCS_PORT: BASE + 4, DESKTOP_VITE_PORT: BASE + 5, DESKTOP_NOTIFICATIONS_PORT: BASE + 6,
		STREAMS_PORT: BASE + 7, STREAMS_INTERNAL_PORT: BASE + 8, ELECTRIC_PORT: BASE + 9,
		CADDY_ELECTRIC_PORT: BASE + 10, CODE_INSPECTOR_PORT: BASE + 11, DESKTOP_AUTOMATION_PORT: BASE + 12,
	};

	const wsName = workspaceName || basename(process.cwd());
	const lines = [
		"",
		"# Workspace Identity",
		writeEnvVar("SUPERSET_WORKSPACE_NAME", wsName),
		writeEnvVar("SUPERSET_HOME_DIR", join(process.cwd(), "superset-dev-data")),
		"",
		"# Workspace Database (Neon Branch)",
		...(branchId ? [writeEnvVar("NEON_BRANCH_ID", branchId)] : []),
		...(pooledUrl ? [writeEnvVar("DATABASE_URL", pooledUrl)] : []),
		...(directUrl ? [writeEnvVar("DATABASE_URL_UNPOOLED", directUrl)] : []),
		"",
		"# Workspace Electric SQL (Docker)",
		...(electricContainer ? [writeEnvVar("ELECTRIC_CONTAINER", electricContainer)] : []),
		...(electricPort ? [writeEnvVar("ELECTRIC_PORT", String(electricPort))] : []),
		...(electricUrl ? [writeEnvVar("ELECTRIC_URL", electricUrl)] : []),
		...(electricSecret ? [writeEnvVar("ELECTRIC_SECRET", electricSecret)] : []),
		"",
		`# Workspace Ports (allocated from SUPERSET_PORT_BASE=${BASE}, range=20)`,
		...Object.entries(ports).map(([k, v]) => writeEnvVar(k, String(v))),
		"",
		"# Cross-app URLs (overrides from root .env)",
		writeEnvVar("NEXT_PUBLIC_API_URL", `http://localhost:${ports.API_PORT}`),
		writeEnvVar("NEXT_PUBLIC_WEB_URL", `http://localhost:${ports.WEB_PORT}`),
		writeEnvVar("NEXT_PUBLIC_MARKETING_URL", `http://localhost:${ports.MARKETING_PORT}`),
		writeEnvVar("NEXT_PUBLIC_ADMIN_URL", `http://localhost:${ports.ADMIN_PORT}`),
		writeEnvVar("NEXT_PUBLIC_DOCS_URL", `http://localhost:${ports.DOCS_PORT}`),
		writeEnvVar("NEXT_PUBLIC_DESKTOP_URL", `http://localhost:${ports.DESKTOP_VITE_PORT}`),
		writeEnvVar("EXPO_PUBLIC_WEB_URL", `http://localhost:${ports.WEB_PORT}`),
		writeEnvVar("EXPO_PUBLIC_API_URL", `http://localhost:${ports.API_PORT}`),
		"",
		"# Streams URLs (overrides from root .env)",
		writeEnvVar("PORT", String(ports.STREAMS_PORT)),
		writeEnvVar("STREAMS_URL", `http://localhost:${ports.STREAMS_PORT}`),
		writeEnvVar("NEXT_PUBLIC_STREAMS_URL", `http://localhost:${ports.STREAMS_PORT}`),
		writeEnvVar("EXPO_PUBLIC_STREAMS_URL", `http://localhost:${ports.STREAMS_PORT}`),
		writeEnvVar("STREAMS_INTERNAL_URL", `http://127.0.0.1:${ports.STREAMS_INTERNAL_PORT}`),
		"",
		"# Electric URLs (overrides from root .env)",
		writeEnvVar("ELECTRIC_URL", `http://localhost:${ports.ELECTRIC_PORT}/v1/shape`),
		"# Caddy HTTPS proxy for HTTP/2",
		writeEnvVar("NEXT_PUBLIC_ELECTRIC_URL", `https://localhost:${ports.CADDY_ELECTRIC_PORT}/api/electric`),
	];

	const appendContent = lines.join("\n") + "\n";
	const existing = readFileSync(".env", "utf-8");
	writeFileSync(".env", existing + appendContent);
	success("Workspace .env written");

	// Generate Caddyfile
	writeFileSync("Caddyfile", `https://localhost:\${CADDY_ELECTRIC_PORT} {\n\treverse_proxy localhost:\${API_PORT} {\n\t\tflush_interval -1\n\t}\n}\n`);
	success("Caddyfile written");

	// Generate .superset/ports.json
	const portsJson = {
		ports: [
			{ port: ports.WEB_PORT, label: "Web" },
			{ port: ports.API_PORT, label: "API" },
			{ port: ports.MARKETING_PORT, label: "Marketing" },
			{ port: ports.ADMIN_PORT, label: "Admin" },
			{ port: ports.DOCS_PORT, label: "Docs" },
			{ port: ports.DESKTOP_VITE_PORT, label: "Desktop Vite" },
			{ port: ports.DESKTOP_NOTIFICATIONS_PORT, label: "Notifications" },
			{ port: ports.STREAMS_PORT, label: "Streams" },
			{ port: ports.STREAMS_INTERNAL_PORT, label: "Streams Internal" },
			{ port: ports.ELECTRIC_PORT, label: "Electric" },
			{ port: ports.CADDY_ELECTRIC_PORT, label: "Caddy Electric" },
			{ port: ports.CODE_INSPECTOR_PORT, label: "Code Inspector" },
		],
	};
	const supersetDir = dirname(import.meta.dirname || __dirname);
	writeFileSync(join(".superset", "ports.json"), JSON.stringify(portsJson, null, 2));
	success("Port name mapping written to .superset/ports.json");

	return true;
}

function stepSetupLocalMcp(): boolean {
	console.log("🔌 Setting up local MCP server in .mcp.json...");
	const mcpFile = ".mcp.json";
	if (!existsSync(mcpFile)) {
		warn("No .mcp.json found — skipping local MCP setup");
		stepSkipped("Setup local MCP (no .mcp.json)");
		return true;
	}

	const apiPort = supersetPortBase + 1;
	const localUrl = `http://localhost:${apiPort}/api/agent/mcp`;

	try {
		const existing = JSON.parse(readFileSync(mcpFile, "utf-8"));
		if (!existing.mcpServers) existing.mcpServers = {};
		existing.mcpServers["superset-local"] = { type: "http", url: localUrl };
		writeFileSync(mcpFile, JSON.stringify(existing, null, 2));
		success(`Local MCP set to ${localUrl}`);
		return true;
	} catch (e) {
		error(`Failed to update ${mcpFile}`);
		return false;
	}
}

// Main
console.log("🚀 Setting up Superset workspace...");
console.log("");

if (!stepLoadEnv()) stepFailed("Load environment variables");
if (!stepCheckDependencies()) stepFailed("Check dependencies");
if (!stepInstallDependencies()) stepFailed("Install dependencies");
if (!stepSeedLocalDb()) stepFailed("Seed local DB");
if (!stepSeedAuthToken()) stepFailed("Seed auth token");
if (!stepSetupNeonBranch()) stepFailed("Setup Neon branch");
if (!allocatePortBase()) stepFailed("Allocate port base");
if (!stepStartElectric()) stepFailed("Start Electric SQL");
if (!stepWriteEnv()) stepFailed("Write .env file");
if (setupLocalMcp) {
	if (!stepSetupLocalMcp()) stepFailed("Setup local MCP");
}

const allPassed = printSummary("Setup");
process.exit(allPassed ? 0 : 1);
