import fs from "node:fs";
import path from "node:path";
import { BIN_DIR } from "./paths";

export const WRAPPER_MARKER = "# Superset agent-wrapper v1";

const SUPERSET_MANAGED_HOOK_PATH_PATTERN = /\/\.superset(?:-[^/'"\s\\]+)?\//;

export function writeFileIfChanged(
	filePath: string,
	content: string,
	mode: number,
): boolean {
	const existing = fs.existsSync(filePath)
		? fs.readFileSync(filePath, "utf-8")
		: null;
	if (existing === content) {
		try {
			fs.chmodSync(filePath, mode);
		} catch {
			// Best effort.
		}
		return false;
	}

	fs.writeFileSync(filePath, content, { mode });
	return true;
}

export function isSupersetManagedHookCommand(
	command: string | undefined,
	scriptName: string,
): boolean {
	if (!command) return false;
	const normalized = command.replaceAll("\\", "/");
	if (!normalized.includes(`/hooks/${scriptName}`)) return false;
	return SUPERSET_MANAGED_HOOK_PATH_PATTERN.test(normalized);
}

function buildRealBinaryResolver(): string {
	return `find_real_binary() {
  local name="$1"
  local IFS=:
  for dir in $PATH; do
    [ -z "$dir" ] && continue
    dir="\${dir%/}"
    case "$dir" in
      "${BIN_DIR}"|"$HOME"/.superset/bin|"$HOME"/.superset-*/bin) continue ;;
    esac
    if [ -x "$dir/$name" ] && [ ! -d "$dir/$name" ]; then
      printf "%s\\n" "$dir/$name"
      return 0
    fi
  done
  return 1
}
`;
}

function getMissingBinaryMessage(name: string): string {
	return `Superset: ${name} not found in PATH. Install it and ensure it is on PATH, then retry.`;
}

export function getWrapperPath(binaryName: string): string {
	const ext = process.platform === "win32" ? ".cmd" : "";
	return path.join(BIN_DIR, binaryName + ext);
}

function buildWindowsWrapperScript(
	binaryName: string,
	execLine: string,
): string {
	return `@echo off\r\nREM ${WRAPPER_MARKER}\r\nREM Superset wrapper for ${binaryName}\r\nsetlocal enabledelayedexpansion\r\n\r\nREM Find the real binary, skipping Superset wrapper directory\r\nset "REAL_BIN="\r\nfor /f "delims=" %%i in ('where ${binaryName} 2^>nul') do (\r\n    if "!REAL_BIN!"=="" (\r\n        echo %%i | findstr /i /c:"${BIN_DIR.replaceAll("/", "\\\\").replaceAll("\\", "\\\\")}" >nul 2>&1\r\n        if errorlevel 1 set "REAL_BIN=%%i"\r\n    )\r\n)\r\n\r\nif "!REAL_BIN!"=="" (\r\n    echo ${getMissingBinaryMessage(binaryName)} >&2\r\n    exit /b 127\r\n)\r\n\r\n${execLine}\r\n`;
}

export function buildWrapperScript(
	binaryName: string,
	execLine: string,
): string {
	if (process.platform === "win32") {
		return buildWindowsWrapperScript(binaryName, execLine);
	}
	return `#!/bin/bash
${WRAPPER_MARKER}
# Superset wrapper for ${binaryName}

${buildRealBinaryResolver()}
REAL_BIN="$(find_real_binary "${binaryName}")"
if [ -z "$REAL_BIN" ]; then
  echo "${getMissingBinaryMessage(binaryName)}" >&2
  exit 127
fi

${execLine}
`;
}

export function createWrapper(binaryName: string, script: string): void {
	const changed = writeFileIfChanged(getWrapperPath(binaryName), script, 0o755);
	console.log(
		`[agent-setup] ${changed ? "Updated" : "Verified"} ${binaryName} wrapper`,
	);
}
